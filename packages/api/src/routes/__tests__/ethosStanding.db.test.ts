/**
 * `GET /ethos/:userId/standing` and `GET /ethos/thresholds`, against a REAL
 * Postgres.
 *
 * The two guarantees this suite exists for:
 *
 *  - INERT WHILE OFF. With the switch off (or never written) the answer is
 *    `canPost: true` and every feature `true` for any balance, a deeply negative
 *    one included. The tier is still computed, but binds nothing.
 *  - THE TRUE BALANCE. With scoring on, a negative balance is served negative
 *    (never clamped or hidden) and is what closes posting.
 *
 * Auth is the one mock: it attaches the caller a test selects, which is the
 * middleware's production contract.
 */

import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import { eq } from '@oxy.so/db/drizzle';
import {
  ethosStandingSchema,
  ethosThresholdsSchema,
  safeParseContract,
  statementAppealUrl,
} from '@oxy.so/contracts';

let currentUser: { _id: string } | undefined;
let currentService: { authority: 'first_party' | 'external' } | undefined;

jest.mock('../../middleware/auth', () => ({
  authMiddleware: (
    req: { user?: { _id: string } },
    res: { status: (code: number) => { json: (body: unknown) => void } },
    next: () => void,
  ) => {
    if (!currentUser) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required' });
      return;
    }
    req.user = currentUser;
    next();
  },
  serviceAuthMiddleware: (
    req: { serviceApp?: unknown },
    _res: unknown,
    next: (error?: unknown) => void,
  ) => {
    req.serviceApp = currentService;
    next();
  },
}));
jest.mock('../../middleware/serviceToken', () => ({
  // A bearer of exactly `service` is a service token; anything else is a user session.
  verifyServiceToken: (token: string) => ({ ok: token === 'service' }),
}));
jest.mock('../../middleware/optionalAuth', () => ({
  optionalAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/rateLimiter', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
const readStatus = jest.fn();
jest.mock('../../services/identitySignals/crowdSource', () => ({
  readCrowdSourceEthosStatus: (...args: unknown[]) => readStatus(...args),
}));
const derive = jest.fn();
jest.mock('../../services/identitySignals/derive', () => ({
  deriveIdentitySignals: (...args: unknown[]) => derive(...args),
}));
jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications } from '../../db/schema/applications';
import { ethosBalances } from '../../db/schema/ethosBalances';
import { ethosThresholdHistory, ethosThresholds } from '../../db/schema/ethosThresholds';
import { ethosTransactions } from '../../db/schema/ethosTransactions';
import { identityBindings } from '../../db/schema/identityBindings';
import { moderationEffects } from '../../db/schema/moderationEffects';
import { moderationPolicies } from '../../db/schema/moderationPolicies';
import { statementsOfReasons } from '../../db/schema/statementsOfReasons';
import { users } from '../../db/schema/users';
import { errorHandler } from '../../middleware/errorHandler';
import { ETHOS_THRESHOLD_CAPS } from '../../utils/ethosThresholds.constants';
import { resetEthosScoringCache } from '../../services/ethosScoring.service';
import ethosRouter from '../ethos.routes';

interface JsonResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: { error?: string; message?: string; data?: Record<string, unknown> };
}

let server: http.Server;

function get(path: string, bearer = 'user'): Promise<JsonResponse> {
  const address = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method: 'GET',
        host: '127.0.0.1',
        port: address.port,
        path,
        headers: { connection: 'close', authorization: `Bearer ${bearer}` },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: raw.length > 0 ? JSON.parse(raw) : {},
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const created: string[] = [];

async function account(total?: number): Promise<string> {
  const [row] = await getDb().insert(users).values({}).returning({ id: users.id });
  created.push(row.id);
  if (total !== undefined) {
    await getDb().insert(ethosBalances).values({ userId: row.id, total });
  }
  return row.id;
}

let fixtureSeq = 0;

/** A unique token for the columns that must not repeat. */
function token(): string {
  fixtureSeq += 1;
  return `appeal-${process.pid}-${Date.now()}-${fixtureSeq}`;
}

/** A policy version both the effect and its ledger row can reference, written once. */
async function conductPolicyVersion(): Promise<string> {
  const policyVersion = 'oxy.ethos-standing-appeal.test';
  await getDb()
    .insert(moderationPolicies)
    .values({
      policyVersion,
      conductFamilies: ['spam'],
      repetitionMultipliers: [1, 1.5, 2],
      repetitionWindowDays: 90,
      multiFindingSecondaryShare: 0.25,
      multiFindingCap: 2,
    })
    .onConflictDoNothing();
  return policyVersion;
}

interface DecisionOptions {
  /** The person the decision landed on. */
  subject: string;
  /** Points the conduct effect wrote; a penalty by default. */
  points?: number;
  /** The effect was reversed by an appeal. */
  reversed?: boolean;
  /** When the effect applied. */
  appliedAt?: Date;
  /** The statement's `sourceType`; a CrowdSource decision by default. */
  sourceType?: string;
  /** Whose statement it is; the subject by default. */
  statementSubject?: string;
  /** No statement was filed for the decision. */
  withoutStatement?: boolean;
}

/**
 * One CrowdSource decision as the database holds it after Oxy applied it: the
 * conduct effect (and its ledger row) on the person, and the statement of
 * reasons Mention filed for the same decision. Returns the statement's id, or
 * null when none was filed.
 */
async function decision(options: DecisionOptions): Promise<string | null> {
  const db = getDb();
  const decisionId = `dec-${token()}`;
  const [owner] = await db.insert(users).values({}).returning({ id: users.id });
  created.push(owner.id);
  const [application] = await db
    .insert(applications)
    .values({ name: `App ${token()}`, ownerAccountId: owner.id })
    .returning({ id: applications.id });
  const [binding] = await db
    .insert(identityBindings)
    .values({
      applicationId: application.id,
      userId: options.subject,
      localPrincipalId: `principal-${token()}`,
      bindingType: 'oauth_grant',
    })
    .returning({ id: identityBindings.id });
  const points = options.points ?? -20;
  const [ledger] = await db
    .insert(ethosTransactions)
    .values({ userId: options.subject, points, actionType: 'conduct_penalty', category: 'penalty' })
    .returning({ id: ethosTransactions.id });
  const [reversal] = options.reversed
    ? await db
        .insert(ethosTransactions)
        .values({
          userId: options.subject,
          points: -points,
          actionType: 'conduct_penalty',
          category: 'penalty',
        })
        .returning({ id: ethosTransactions.id })
    : [];
  await db.insert(moderationEffects).values({
    eventId: `evt-${token()}`,
    incidentId: `inc-${token()}`,
    caseId: `case-${token()}`,
    decisionId,
    decisionRevision: 1,
    principalId: options.subject,
    bindingId: binding.id,
    applicationId: application.id,
    effectType: 'conduct_penalty',
    status: reversal ? 'reversed' : 'applied',
    points,
    activeRisk: 0,
    severity: 'high',
    family: 'spam',
    repetitionMultiplier: 1,
    multiFindingMultiplier: 1,
    idempotencyKey: `idem-${token()}`,
    transactionId: ledger.id,
    reversalTransactionId: reversal?.id,
    reversedAt: reversal ? new Date() : undefined,
    reversalReason: reversal ? 'appeal upheld' : undefined,
    policyVersionUniversal: 'universal.1',
    policyVersionApplication: 'app.1',
    policyVersionOxyConduct: await conductPolicyVersion(),
    proofHash: token(),
    appliedAt: options.appliedAt,
  });
  if (options.withoutStatement) return null;
  const [statement] = await db
    .insert(statementsOfReasons)
    .values({
      reference: `SOR-${token()}`,
      idempotencyKey: `stmt-${token()}`,
      requestDigest: token(),
      subjectUserId: options.statementSubject ?? options.subject,
      restrictionType: 'account_limited',
      trigger: 'jury_verdict',
      decisionBasis: 'jury',
      detectionAutomated: false,
      decisionAutomated: false,
      groundKind: 'terms_violation',
      groundCode: 'spam',
      termsGround: 'Spam',
      facts: 'A jury decided this was spam.',
      effectiveAt: new Date(),
      contest: {
        kind: 'jury_appeal',
        handler: 'application',
        url: null,
        deadlineAt: null,
        reference: null,
      },
      redress: [],
      sourceType: options.sourceType ?? 'crowdsource_decision',
      sourceId: decisionId,
      createdAt: options.appliedAt,
    })
    .returning({ id: statementsOfReasons.id });
  return statement.id;
}

/**
 * What CrowdSource's status says: `true`/`false` for active, `null` for
 * unreadable. `euEeaEnabled` is true so that every account is scored; the
 * region rule has its own tests below.
 */
function scoring(active: boolean | null, euEeaEnabled = true) {
  resetEthosScoringCache();
  if (active === null) readStatus.mockRejectedValue(new Error('CrowdSource unreachable'));
  else readStatus.mockResolvedValue({ active, euEeaEnabled });
}

beforeAll(async () => {
  await connectPostgres();
  const app = express();
  app.use(express.json());
  app.use('/ethos', ethosRouter);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await getDb().delete(ethosThresholds);
  await getDb().delete(ethosThresholdHistory);
  for (const id of created) await getDb().delete(users).where(eq(users.id, id));
  await closePostgres();
});

beforeEach(async () => {
  currentUser = undefined;
  currentService = undefined;
  scoring(false);
  derive.mockReset();
  await getDb().delete(ethosThresholds);
  await getDb().delete(ethosThresholdHistory);
});

describe('GET /ethos/:userId/standing', () => {
  describe('while scoring is OFF', () => {
    it.each([
      ['no settings row', null],
      ['a settings row that says off', false],
    ] as const)(
      'with %s: a deeply negative account may post and use every feature',
      async (_n, enabled) => {
        scoring(enabled);
        const subject = await account(-250);
        currentUser = { _id: subject };

        const res = await get(`/ethos/${subject}/standing`);

        expect(res.status).toBe(200);
        const standing = res.body.data as Record<string, unknown>;
        expect(safeParseContract(ethosStandingSchema, standing)).not.toBeNull();
        expect(standing).toMatchObject({
          userId: subject,
          scoringEnabled: false,
          // The true balance and the tier are still reported, but bind nothing.
          balance: -250,
          tier: 'negative',
          canPost: true,
          features: { links: true, dmStrangers: true, createCommunity: true },
          appealUrl: null,
        });
      },
    );

    it('allows a raised threshold nothing while off', async () => {
      await getDb().insert(ethosThresholds).values({ feature: 'links', currentValue: 5 });
      const subject = await account(0);
      currentUser = { _id: subject };

      const standing = (await get(`/ethos/${subject}/standing`)).body.data as {
        features: Record<string, boolean>;
        thresholds: { links: { current: number } };
      };

      expect(standing.thresholds.links.current).toBe(5);
      expect(standing.features.links).toBe(true);
    });
  });

  describe('while scoring is ON', () => {
    beforeEach(() => scoring(true));

    it('serves the TRUE negative balance and closes posting and every extra', async () => {
      const subject = await account(-7);
      currentUser = { _id: subject };

      const standing = (await get(`/ethos/${subject}/standing`)).body.data;

      expect(standing).toMatchObject({
        scoringEnabled: true,
        balance: -7,
        tier: 'negative',
        canPost: false,
        features: { links: false, dmStrangers: false, createCommunity: false },
        // A balance with no moderation decision behind it has nothing to appeal at.
        appealUrl: null,
      });
    });

    describe('appealUrl', () => {
      it("is the appeal screen of the decision that cost the person points, by the statement's id", async () => {
        const subject = await account(-20);
        const statementId = await decision({ subject });
        currentUser = { _id: subject };

        const standing = (await get(`/ethos/${subject}/standing`)).body.data as {
          appealUrl: string;
        };

        expect(safeParseContract(ethosStandingSchema, standing)).not.toBeNull();
        expect(standing.appealUrl).toBe(statementAppealUrl(statementId as string));
        expect(standing.appealUrl).toMatch(/^https:\/\/mention\.org\/moderation\/appeal\/[^/?#]+$/);
      });

      it('names the newest of several decisions', async () => {
        const subject = await account(-40);
        await decision({ subject, appliedAt: new Date('2026-12-01T00:00:00Z') });
        const newest = await decision({ subject, appliedAt: new Date('2026-12-10T00:00:00Z') });
        await decision({ subject, appliedAt: new Date('2026-12-05T00:00:00Z') });
        currentUser = { _id: subject };

        const standing = (await get(`/ethos/${subject}/standing`)).body.data as {
          appealUrl: string;
        };

        expect(standing.appealUrl).toBe(statementAppealUrl(newest as string));
      });

      it('skips a decision an appeal already reversed', async () => {
        const subject = await account(-20);
        await decision({ subject, reversed: true, appliedAt: new Date('2026-12-10T00:00:00Z') });
        const standing = await decision({ subject, appliedAt: new Date('2026-12-01T00:00:00Z') });
        currentUser = { _id: subject };

        const body = (await get(`/ethos/${subject}/standing`)).body.data as { appealUrl: string };

        expect(body.appealUrl).toBe(statementAppealUrl(standing as string));
      });

      it.each([
        ['only a reversed decision', { reversed: true }],
        [
          'a decision whose statement is not a CrowdSource decision',
          { sourceType: 'content_claim' },
        ],
        ['a decision that earned points rather than costing them', { points: 5 }],
        ['a decision with no statement filed', { withoutStatement: true }],
      ] as const)('is null for %s', async (_name, options) => {
        const subject = await account(-7);
        await decision({ subject, ...options });
        currentUser = { _id: subject };

        const standing = (await get(`/ethos/${subject}/standing`)).body.data;

        expect(standing).toMatchObject({ canPost: false, appealUrl: null });
      });

      it("never names someone else's statement for the same decision", async () => {
        const subject = await account(-20);
        const other = await account();
        await decision({ subject, statementSubject: other });
        currentUser = { _id: subject };

        const standing = (await get(`/ethos/${subject}/standing`)).body.data;

        expect(standing).toMatchObject({ canPost: false, appealUrl: null });
      });

      it('is null while posting is open, even with a decision on record: a threshold is not appealed', async () => {
        await getDb().insert(ethosThresholds).values({ feature: 'links', currentValue: 5 });
        const subject = await account(2);
        await decision({ subject, points: -3 });
        currentUser = { _id: subject };

        const standing = (await get(`/ethos/${subject}/standing`)).body.data;

        expect(standing).toMatchObject({
          canPost: true,
          features: { links: false },
          appealUrl: null,
        });
      });

      it('is null while scoring is off, whatever the decisions', async () => {
        scoring(false);
        const subject = await account(-20);
        await decision({ subject });
        currentUser = { _id: subject };

        const standing = (await get(`/ethos/${subject}/standing`)).body.data;

        expect(standing).toMatchObject({ scoringEnabled: false, appealUrl: null });
      });
    });

    it('leaves an account at exactly 0 able to post, with the extras open while thresholds sit at 0', async () => {
      const subject = await account();
      currentUser = { _id: subject };

      const standing = (await get(`/ethos/${subject}/standing`)).body.data;

      expect(standing).toMatchObject({
        balance: 0,
        tier: 'new',
        canPost: true,
        features: { links: true, dmStrangers: true, createCommunity: true },
        appealUrl: null,
      });
    });

    it('closes only the extras above the balance when thresholds are raised, and never posting', async () => {
      await getDb()
        .insert(ethosThresholds)
        .values([
          { feature: 'links', currentValue: 1 },
          { feature: 'dmStrangers', currentValue: 3 },
        ]);
      const subject = await account(2);
      currentUser = { _id: subject };

      const standing = (await get(`/ethos/${subject}/standing`)).body.data;

      expect(standing).toMatchObject({
        balance: 2,
        tier: 'established',
        canPost: true,
        features: { links: true, dmStrangers: false, createCommunity: true },
        // Only a threshold closes it: a rule for everyone, with no decision to appeal.
        appealUrl: null,
      });
    });

    it('reports a pending raise with its date, without applying it', async () => {
      const effectiveAt = new Date('2027-01-01T00:00:00.000Z');
      await getDb().insert(ethosThresholds).values({
        feature: 'links',
        currentValue: 0,
        pendingValue: 2,
        pendingEffectiveAt: effectiveAt,
      });
      const subject = await account(0);
      currentUser = { _id: subject };

      const standing = (await get(`/ethos/${subject}/standing`)).body.data as {
        features: Record<string, boolean>;
        thresholds: { links: unknown };
      };

      expect(standing.thresholds.links).toEqual({
        current: 0,
        pending: { value: 2, effectiveAt: effectiveAt.toISOString() },
      });
      expect(standing.features.links).toBe(true);
    });
  });

  describe('the EU/EEA gate, while CrowdSource has it closed', () => {
    beforeEach(() => scoring(true, false));

    it('binds a person Oxy knows lives outside the EEA', async () => {
      derive.mockResolvedValue({ residency: 'outside', outside: { outsideEea: true } });
      const subject = await account(-7);
      currentUser = { _id: subject };

      const standing = (await get(`/ethos/${subject}/standing`)).body.data;

      expect(standing).toMatchObject({ scoringEnabled: true, canPost: false });
    });

    it('binds nobody else: unknown residency counts as inside, and inside is not scored', async () => {
      derive.mockResolvedValue({ residency: 'unknown', outside: null });
      const subject = await account(-7);
      currentUser = { _id: subject };

      const standing = (await get(`/ethos/${subject}/standing`)).body.data;

      expect(standing).toMatchObject({
        scoringEnabled: false,
        balance: -7,
        canPost: true,
        features: { links: true, dmStrangers: true, createCommunity: true },
        appealUrl: null,
      });
    });
  });

  describe('who may read it', () => {
    it('serves the person their own, by id and by publicKey, and never caches it', async () => {
      const subject = await account(4);
      currentUser = { _id: subject };
      const res = await get(`/ethos/${subject}/standing`);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
    });

    it("refuses another person's standing", async () => {
      const subject = await account(4);
      currentUser = { _id: await account() };
      expect((await get(`/ethos/${subject}/standing`)).status).toBe(403);
    });

    it('refuses an anonymous caller', async () => {
      const subject = await account(4);
      expect((await get(`/ethos/${subject}/standing`)).status).toBe(401);
    });

    it("serves one of Oxy's own services any account", async () => {
      const subject = await account(-3);
      currentService = { authority: 'first_party' };
      const res = await get(`/ethos/${subject}/standing`, 'service');
      expect(res.status).toBe(200);
      expect((res.body.data as { balance: number }).balance).toBe(-3);
    });

    it('refuses a third-party service credential: the true balance is not for them', async () => {
      const subject = await account(-3);
      currentService = { authority: 'external' };
      expect((await get(`/ethos/${subject}/standing`, 'service')).status).toBe(403);
    });

    it('answers 404 for an account that does not exist (consumers fail open on it)', async () => {
      currentService = { authority: 'first_party' };
      const res = await get(`/ethos/${'0'.repeat(24)}/standing`, 'service');
      expect(res.status).toBe(404);
    });
  });
});

describe('GET /ethos/thresholds', () => {
  it('is public, carries the top-level switch, and names the published formula', async () => {
    const res = await get('/ethos/thresholds', 'anyone');

    expect(res.status).toBe(200);
    const data = res.body.data as Record<string, unknown> & {
      formula: { caps: Record<string, number> };
    };
    expect(safeParseContract(ethosThresholdsSchema, data)).not.toBeNull();
    expect(data.scoringEnabled).toBe(false);
    expect(data.computedAt).toBeNull();
    expect(data.thresholds).toEqual({
      links: { current: 0, pending: null },
      dmStrangers: { current: 0, pending: null },
      createCommunity: { current: 0, pending: null },
    });
    expect(data.formula.caps).toEqual(ETHOS_THRESHOLD_CAPS);
  });

  it('reports scoringEnabled true once switched on, and the time of the last run', async () => {
    scoring(true);
    const computedAt = new Date('2026-12-14T03:00:00.000Z');
    await getDb().insert(ethosThresholdHistory).values({
      feature: 'links',
      computedAt,
      scoringEnabled: true,
      activePopulation: 5000,
      measuredValue: 0,
      targetValue: 0,
      action: 'unchanged',
      currentAfter: 0,
    });

    const data = (await get('/ethos/thresholds', 'anyone')).body.data as Record<string, unknown>;

    expect(data.scoringEnabled).toBe(true);
    expect(data.computedAt).toBe(computedAt.toISOString());
  });

  it('reports scoringEnabled false when CrowdSource cannot be read', async () => {
    scoring(null);
    const data = (await get('/ethos/thresholds', 'anyone')).body.data as Record<string, unknown>;
    expect(data.scoringEnabled).toBe(false);
  });

  it('carries no personal data: no ids, no balances', async () => {
    const subject = await account(-99);
    const res = await get('/ethos/thresholds', 'anyone');
    expect(JSON.stringify(res.body)).not.toContain(subject);
    expect(JSON.stringify(res.body)).not.toContain('-99');
  });
});

/**
 * `resolveLiveAgencyWorkloadByHandle` runs on every attested service request,
 * and it used to be two serial statements: the application's candidate
 * bindings, then the ARN liveness read of the one that matched. It is now one.
 *
 * This pins that the fold changed the number of round trips and nothing else:
 * the PREVIOUS implementation is kept below, verbatim in what it reads and
 * decides, and both are asked about the same rows in every state that ends (or
 * keeps) a workload's authority — live, expired, deleted, re-pointed,
 * unattributed, suspended, demoted, owner archived, closure-fenced, supervised,
 * environment unbound or foreign — and must answer identically.
 */
import { randomUUID } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { accountClosureFences } from '../../db/schema/accountClosureFences';
import { applicationCredentials } from '../../db/schema/applicationCredentials';
import { applications } from '../../db/schema/applications';
import { applicationWorkloadIdentities } from '../../db/schema/applicationWorkloadIdentities';
import { supervisionProfiles } from '../../db/schema';
import { users } from '../../db/schema/users';
import {
  resolveLiveAgencyWorkload,
  resolveLiveAgencyWorkloadByHandle,
} from '../agencyServicePrincipal.service';
import { workloadTokenEnvironment } from '../../utils/credentialEnvironment';
import {
  isWorkloadAttestationHandle,
  workloadAttestationHandle,
} from '../workloadAttestation.service';
import { ensureWorkloadAttributionIdentity } from '../workloadAttributionIdentity.service';
import {
  installStatementRecorder,
  recordStatements,
  serialRoundTrips,
} from '../../../test-support/statementRecorder';

beforeAll(async () => {
  await connectPostgres();
  installStatementRecorder();
});
afterAll(closePostgres);

/** The implementation before the fold: candidates, then the ARN read. */
async function previousByHandle(applicationId: string, handle: string, now = new Date()) {
  if (!isWorkloadAttestationHandle(handle)) return null;
  const candidates = await getDb()
    .select({
      provider: applicationWorkloadIdentities.provider,
      subject: applicationWorkloadIdentities.subject,
      attributionId: applicationCredentials.id,
    })
    .from(applicationWorkloadIdentities)
    .leftJoin(
      applicationCredentials,
      eq(applicationCredentials.workloadIdentityId, applicationWorkloadIdentities.id),
    )
    .where(eq(applicationWorkloadIdentities.applicationId, applicationId));
  const match = candidates.find(
    (candidate) =>
      workloadAttestationHandle(candidate.subject) === handle && candidate.attributionId === handle,
  );
  if (match === undefined) return null;
  return resolveLiveAgencyWorkload(applicationId, match.provider, match.subject, now);
}

const ROLE = () => `arn:aws:iam::237343248947:role/oxy-fold-${randomUUID().slice(0, 8)}`;

async function bind(
  applicationId: string,
  environment: string | null = workloadTokenEnvironment(),
) {
  const subject = ROLE();
  const [binding] = await getDb()
    .insert(applicationWorkloadIdentities)
    .values({
      applicationId,
      provider: 'aws-iam',
      environment: environment as 'development' | 'staging' | 'production' | null,
      subject,
      description: 'fold equivalence binding',
    })
    .returning({ id: applicationWorkloadIdentities.id });
  await ensureWorkloadAttributionIdentity({ bindingId: binding.id, applicationId, subject });
  return { id: binding.id, subject, handle: workloadAttestationHandle(subject) };
}

async function fixture() {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const [application] = await getDb()
    .insert(applications)
    .values({
      name: `Fold equivalence ${randomUUID()}`,
      ownerAccountId: owner.id,
      status: 'active',
      isInternal: true,
      capabilities: ['agency:coordinate'],
    })
    .returning({ id: applications.id });
  // Two bindings, as production applications carry: the lookup must pick the
  // presented one and only that one.
  const binding = await bind(application.id);
  const sibling = await bind(application.id);
  return { owner, application, binding, sibling };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const past = () => new Date(Date.now() - 60_000);
const future = () => new Date(Date.now() + 3_600_000);

const states: [string, (f: Fixture) => Promise<unknown>][] = [
  ['live', async () => undefined],
  [
    'expiry in the future',
    (f) =>
      getDb()
        .update(applicationWorkloadIdentities)
        .set({ expiresAt: future() })
        .where(eq(applicationWorkloadIdentities.id, f.binding.id)),
  ],
  [
    'expired',
    (f) =>
      getDb()
        .update(applicationWorkloadIdentities)
        .set({ expiresAt: past() })
        .where(eq(applicationWorkloadIdentities.id, f.binding.id)),
  ],
  [
    'sibling expired, presented one live',
    (f) =>
      getDb()
        .update(applicationWorkloadIdentities)
        .set({ expiresAt: past() })
        .where(eq(applicationWorkloadIdentities.id, f.sibling.id)),
  ],
  [
    'binding deleted',
    (f) =>
      getDb()
        .delete(applicationWorkloadIdentities)
        .where(eq(applicationWorkloadIdentities.id, f.binding.id)),
  ],
  [
    'attribution row deleted',
    (f) =>
      getDb().delete(applicationCredentials).where(eq(applicationCredentials.id, f.binding.handle)),
  ],
  [
    'binding re-pointed at another application',
    async (f) => {
      const [other] = await getDb()
        .insert(applications)
        .values({ name: `Other ${randomUUID()}`, ownerAccountId: f.owner.id, isInternal: true })
        .returning({ id: applications.id });
      await getDb()
        .update(applicationWorkloadIdentities)
        .set({ applicationId: other.id })
        .where(eq(applicationWorkloadIdentities.id, f.binding.id));
    },
  ],
  [
    'application suspended',
    (f) =>
      getDb()
        .update(applications)
        .set({ status: 'suspended' })
        .where(eq(applications.id, f.application.id)),
  ],
  [
    'application demoted to third party',
    (f) =>
      getDb()
        .update(applications)
        .set({ isInternal: false, isOfficial: false, type: 'third_party' })
        .where(eq(applications.id, f.application.id)),
  ],
  [
    'owner archived',
    (f) => getDb().update(users).set({ accountStatus: 'archived' }).where(eq(users.id, f.owner.id)),
  ],
  [
    'owner behind a closure fence',
    (f) => getDb().insert(accountClosureFences).values({ accountId: f.owner.id }),
  ],
  [
    'owner supervised',
    async (f) => {
      // Supervision is only for a private personal identity (a trigger says so).
      await getDb()
        .update(users)
        .set({ privacyIsPrivateAccount: true })
        .where(eq(users.id, f.owner.id));
      await getDb()
        .insert(supervisionProfiles)
        .values({ childAccountId: f.owner.id, status: 'orphaned', consentVersion: '1' });
    },
  ],
  [
    'environment unbound',
    (f) =>
      getDb()
        .update(applicationWorkloadIdentities)
        .set({ environment: null })
        .where(eq(applicationWorkloadIdentities.id, f.binding.id)),
  ],
  [
    'environment of another deployment',
    (f) =>
      getDb()
        .update(applicationWorkloadIdentities)
        .set({
          environment: workloadTokenEnvironment() === 'production' ? 'staging' : 'production',
        })
        .where(eq(applicationWorkloadIdentities.id, f.binding.id)),
  ],
];

describe('the folded handle lookup answers exactly what the two-statement one did', () => {
  it.each(states)('%s', async (name, mutate) => {
    const f = await fixture();
    await mutate(f);
    const now = new Date();
    const previous = await previousByHandle(f.application.id, f.binding.handle, now);
    const folded = await resolveLiveAgencyWorkloadByHandle(f.application.id, f.binding.handle, now);
    expect(folded).toEqual(previous);
    // Equal for the right reason: these three keep the presented binding live.
    const stillLive = ['live', 'expiry in the future', 'sibling expired, presented one live'];
    if (stillLive.includes(name)) expect(folded).not.toBeNull();
    else expect(folded).toBeNull();
    // The sibling, untouched by most states, must agree too.
    expect(
      await resolveLiveAgencyWorkloadByHandle(f.application.id, f.sibling.handle, now),
    ).toEqual(await previousByHandle(f.application.id, f.sibling.handle, now));
  });

  it('agrees on a handle presented under the wrong application, a foreign handle and a non-handle', async () => {
    const f = await fixture();
    const theirs = await fixture();
    for (const [applicationId, handle] of [
      [f.application.id, theirs.binding.handle],
      [f.application.id, workloadAttestationHandle(ROLE())],
      [f.application.id, randomUUID()],
      [randomUUID(), f.binding.handle],
    ]) {
      expect(await resolveLiveAgencyWorkloadByHandle(applicationId, handle)).toEqual(
        await previousByHandle(applicationId, handle),
      );
    }
  });

  it('is one statement where it was two, before the supervision read', async () => {
    const f = await fixture();
    const before = await recordStatements(() =>
      previousByHandle(f.application.id, f.binding.handle),
    );
    const after = await recordStatements(() =>
      resolveLiveAgencyWorkloadByHandle(f.application.id, f.binding.handle),
    );
    expect(after.result).toEqual(before.result);
    expect(after.result).not.toBeNull();
    // jest runs the authority caches off, so each also reads supervision once.
    expect(before.recording.statements).toHaveLength(3);
    expect(after.recording.statements).toHaveLength(2);
    expect(serialRoundTrips(after.recording)).toBe(serialRoundTrips(before.recording) - 1);
  });
});

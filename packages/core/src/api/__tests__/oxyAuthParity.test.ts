/**
 * OxyAuth (`bloom/Sources/OxyCore/Auth.bloom`), as the TypeScript build ships it (`src/bloom`),
 * against what it ports: `oxy.auth`'s email, password, second-factor, username and sign-up calls
 * on a real `OxyServices`, over a scripted `fetch`, read the way services' screens read them
 * (`describeApiError`: the code, the status and `retryAfterSecondsOf`; `describeUsernameRefusal`:
 * `details.field` and the message).
 *
 * Both print one line per case: the request sent (keys sorted, secrets as their length) and what
 * came back. Both must print `bloom/conformance/auth.txt`, which `bloom/conformance/run.sh` also
 * holds the Kotlin build to (`AuthChecks.bloom` is the same table).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OxyServices } from '../../OxyServices';
import { retryAfterSecondsOf } from '../../OxyServices.errors';
import { laneClaimsOf } from '../../utils/tokenClaims';
import {
  type AuthReply,
  type AuthTransport,
  type CredentialStore,
  type DeviceTokenMinter,
  EmailRequest$$init$identifier$requestId$requestSecret,
  OxyAuth,
  OxySession,
  type PersistedAuthState,
  type SignInFailure,
  type SignInStep,
  SignUpRequest$$init$username$email$emailTicket$dateOfBirth$languages,
} from '../../bloom';

/** 2026-12-02T00:00:00Z. */
const NOW_MS = 1796169600000;
const TICKET = 'T'.repeat(43);
const CHALLENGE = 'C'.repeat(43);
const SECRET = 'S'.repeat(43);
const HELD_DEVICE = { deviceId: 'd1', deviceSecret: 'k1' };

type Call =
  | { kind: 'start'; identifier: string }
  | { kind: 'confirm'; code: string }
  | { kind: 'collect' }
  | { kind: 'choose'; userId: string }
  | { kind: 'password'; identifier: string; password: string }
  | { kind: 'secondFactor'; code: string }
  | { kind: 'username'; name: string }
  | { kind: 'verifyStart'; email: string }
  | { kind: 'verifyConfirm'; code: string }
  | { kind: 'signUp'; dateOfBirth: string };

interface Case {
  name: string;
  call: Call;
  /** The server's answer: a status, its JSON text ('' for none) and Retry-After; or none at all. */
  answer: { status: number; json: string; wait?: number } | 'unreachable';
  web?: boolean;
}

const SESSION_JSON = JSON.stringify({
  sessionId: 's9',
  deviceId: 'd9',
  expiresAt: '2026-12-02T01:00:00.000Z',
  accessToken: 't9',
  deviceSecret: 'k9',
  user: { id: 'u9', username: 'nine' },
});
const FACTOR_JSON = JSON.stringify({
  secondFactorRequired: true,
  challengeId: CHALLENGE,
  expiresAt: 1796169900000,
});
const CHOICE_JSON = JSON.stringify({
  chooseAccount: true,
  expiresAt: 1796169900000,
  accounts: [
    { id: 'a1', username: 'ana', displayName: 'Ana', avatar: 'f 1' },
    { id: 'a2', username: 'ana.work' },
  ],
});
const START_JSON = JSON.stringify({
  requestId: 'r1',
  requestSecret: SECRET,
  expiresAt: 1796170500000,
});
const ok = (json: string, status = 200) => ({ status, json });
const apiError = (status: number, code: string, message: string, wait?: number) => ({
  status,
  json: JSON.stringify({ error: { code, message } }),
  wait,
});

/** The cases of `AuthChecks.bloom`'s `oxyAuthLines`, in its order. */
const CASES: Case[] = [
  { name: 'start', call: { kind: 'start', identifier: 'ana@example.com' }, answer: ok(START_JSON) },
  {
    name: 'start on the web',
    call: { kind: 'start', identifier: 'ana' },
    answer: ok(START_JSON),
    web: true,
  },
  {
    name: 'start over budget',
    call: { kind: 'start', identifier: 'ana' },
    answer: ok(
      JSON.stringify({
        requestId: 'r2',
        requestSecret: SECRET,
        expiresAt: 1796170500000,
        retryLater: true,
      }),
    ),
  },
  {
    name: 'start enveloped',
    call: { kind: 'start', identifier: 'ana' },
    answer: ok(`{"data":${START_JSON}}`),
  },
  {
    name: 'start malformed',
    call: { kind: 'start', identifier: 'ana' },
    answer: ok(
      JSON.stringify({ requestId: 'r1', requestSecret: 'short', expiresAt: 1796170500000 }),
    ),
  },
  {
    name: 'start rate limited by header',
    call: { kind: 'start', identifier: 'ana' },
    answer: apiError(429, 'RATE_LIMITED', 'Too many requests', 30),
  },
  {
    name: 'start rate limited by body',
    call: { kind: 'start', identifier: 'ana' },
    answer: {
      status: 429,
      json: JSON.stringify({
        error: 'RATE_LIMITED',
        message: 'Too many requests',
        details: { retryAfterSeconds: 12 },
      }),
      wait: 30,
    },
  },
  {
    name: 'start rate limited, no body',
    call: { kind: 'start', identifier: 'ana' },
    answer: { status: 429, json: '', wait: 5 },
  },
  { name: 'start unreachable', call: { kind: 'start', identifier: 'ana' }, answer: 'unreachable' },
  {
    name: 'confirm to a session',
    call: { kind: 'confirm', code: '123456' },
    answer: ok(SESSION_JSON),
  },
  {
    name: 'confirm on the web',
    call: { kind: 'confirm', code: 'ABCDE-FGHJK' },
    answer: ok(SESSION_JSON),
    web: true,
  },
  {
    name: 'confirm to a choice',
    call: { kind: 'confirm', code: '123456' },
    answer: ok(CHOICE_JSON),
  },
  {
    name: 'confirm to a second factor',
    call: { kind: 'confirm', code: '123456' },
    answer: ok(FACTOR_JSON),
  },
  {
    name: 'confirm a spent request',
    call: { kind: 'confirm', code: '123456' },
    answer: apiError(400, 'SIGNIN_REQUEST_INVALID', 'This sign-in request is no longer valid'),
  },
  {
    name: 'confirm a choice of one',
    call: { kind: 'confirm', code: '123456' },
    answer: ok(
      JSON.stringify({ chooseAccount: true, expiresAt: 1796169900000, accounts: [{ id: 'a1' }] }),
    ),
  },
  {
    name: 'confirm a session without its device',
    call: { kind: 'confirm', code: '123456' },
    answer: ok(JSON.stringify({ sessionId: 's9', expiresAt: 'x', user: { id: 'u9' } })),
  },
  {
    name: 'collect pending',
    call: { kind: 'collect' },
    answer: ok(JSON.stringify({ status: 'pending', expiresAt: 1796169900000 })),
  },
  { name: 'collect on the web', call: { kind: 'collect' }, answer: ok(SESSION_JSON), web: true },
  { name: 'choose', call: { kind: 'choose', userId: 'a2' }, answer: ok(SESSION_JSON) },
  {
    name: 'choose to a second factor',
    call: { kind: 'choose', userId: 'a2' },
    answer: ok(FACTOR_JSON),
  },
  {
    name: 'password',
    call: { kind: 'password', identifier: 'ana', password: 'correct horse' },
    answer: ok(SESSION_JSON),
  },
  {
    name: 'password to a second factor',
    call: { kind: 'password', identifier: 'ana', password: 'correct horse' },
    answer: ok(FACTOR_JSON),
    web: true,
  },
  {
    name: 'password refused',
    call: { kind: 'password', identifier: 'nobody', password: 'wrong' },
    answer: apiError(401, 'SIGNIN_INVALID_CREDENTIALS', 'Invalid credentials'),
  },
  {
    name: 'password server error',
    call: { kind: 'password', identifier: 'ana', password: 'pw' },
    answer: { status: 500, json: '' },
  },
  {
    name: 'second factor',
    call: { kind: 'secondFactor', code: '654321' },
    answer: ok(SESSION_JSON),
  },
  {
    name: 'second factor answering another step',
    call: { kind: 'secondFactor', code: '654321' },
    answer: ok(FACTOR_JSON),
  },
  {
    name: 'second factor refused',
    call: { kind: 'secondFactor', code: '000000' },
    answer: apiError(400, 'SECOND_FACTOR_INVALID', 'Invalid code'),
  },
  {
    name: 'username free',
    call: { kind: 'username', name: 'ana b' },
    answer: ok(JSON.stringify({ available: true, message: 'Username is available' })),
  },
  {
    name: 'username taken',
    call: { kind: 'username', name: 'ana' },
    answer: ok(JSON.stringify({ available: false, message: 'Username is already taken' })),
  },
  {
    name: 'username refused',
    call: { kind: 'username', name: '1234' },
    answer: {
      status: 400,
      json: JSON.stringify({
        error: 'BAD_REQUEST',
        message: ' Username cannot be only numbers ',
        details: { field: 'username' },
      }),
    },
  },
  {
    name: 'verify start',
    call: { kind: 'verifyStart', email: 'ana@example.com' },
    answer: ok(JSON.stringify({ verificationId: 'v1', expiresAt: 1796170500000 })),
  },
  {
    name: 'verify confirm',
    call: { kind: 'verifyConfirm', code: '123456' },
    answer: ok(JSON.stringify({ ticket: TICKET, expiresAt: 1796170500000 })),
  },
  {
    name: 'verify confirm wrong code',
    call: { kind: 'verifyConfirm', code: '000000' },
    answer: apiError(400, 'EMAIL_CODE_INVALID', 'Invalid code'),
  },
  {
    name: 'sign up',
    call: { kind: 'signUp', dateOfBirth: '2000-01-31' },
    answer: ok(SESSION_JSON, 201),
  },
  {
    name: 'sign up on the web, no date',
    call: { kind: 'signUp', dateOfBirth: '' },
    answer: ok(SESSION_JSON, 201),
    web: true,
  },
  {
    name: 'sign up taken',
    call: { kind: 'signUp', dateOfBirth: '2000-01-31' },
    answer: apiError(409, 'USERNAME_TAKEN', 'Username taken'),
  },
  {
    name: 'sign up not found',
    call: { kind: 'signUp', dateOfBirth: '2000-01-31' },
    answer: { status: 404, json: '' },
  },
];

const SECRET_KEYS = new Set(['requestSecret', 'password', 'deviceSecret', 'emailTicket']);

/** `value` as `AuthChecks.bloom`'s `shownJSON` prints it: keys sorted, secrets as their length. */
function shownJSON(value: unknown, key = ''): string {
  if (Array.isArray(value)) return `[${value.map((item) => shownJSON(item)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined && record[k] !== null)
      .sort();
    return `{${keys.map((k) => `${k}:${shownJSON(record[k], k)}`).join(',')}}`;
  }
  if (typeof value === 'string') return SECRET_KEYS.has(key) ? `<${value.length}>` : `"${value}"`;
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return '?';
}

const shownSeconds = (s: number | undefined): string => (s === undefined ? '-' : String(s));

function failureLine(
  code: string | undefined,
  status: number,
  wait: number | undefined,
  field: unknown,
  detail: string | undefined,
): string {
  const line = `fail ${code ?? '-'} ${status} wait ${shownSeconds(wait)}`;
  return typeof field === 'string' ? `${line} field ${field} detail ${detail ?? '-'}` : line;
}

// ── core's TypeScript `oxy.auth`, over a scripted fetch ─────────────────────

/** What services' screens read from a rejected `oxy.auth` call. */
function oxyFailure(error: unknown): string {
  const e = error as {
    code?: unknown;
    status?: unknown;
    message?: unknown;
    details?: { field?: unknown };
  };
  if (typeof e?.status !== 'number')
    return failureLine(undefined, -1, undefined, undefined, undefined);
  return failureLine(
    typeof e.code === 'string' ? e.code : undefined,
    e.status,
    retryAfterSecondsOf(error),
    e.details?.field,
    typeof e.message === 'string' ? e.message : undefined,
  );
}

function oxyStep(oxy: OxyServices, result: Record<string, unknown>): string {
  if (result.status === 'pending') return 'pending';
  if (result.chooseAccount === true) {
    const accounts = result.accounts as Array<Record<string, string | undefined>>;
    return `choose ${accounts
      .map(
        (a) =>
          `${a.id} @${a.username ?? '-'} ${a.displayName ?? '-'} ${a.avatar ? oxy.assets.publicUrl(a.avatar, 'thumb') : '-'}`,
      )
      .join('; ')}`;
  }
  if (result.secondFactorRequired === true)
    return `second factor <${String(result.challengeId).length}>`;
  return `session ${result.sessionId} ${(result.user as { id: string }).id}`;
}

async function oxyCall(oxy: OxyServices, call: Call): Promise<string> {
  const request = { requestId: 'r1', requestSecret: SECRET };
  switch (call.kind) {
    case 'start': {
      const s = await oxy.auth.email.start(call.identifier);
      return `start ${s.requestId} secret <${s.requestSecret.length}> later ${s.retryLater === true}`;
    }
    case 'confirm':
      return oxyStep(oxy, (await oxy.auth.email.confirm({ ...request, code: call.code })) as never);
    case 'collect':
      return oxyStep(oxy, (await oxy.auth.email.collect(request)) as never);
    case 'choose':
      return oxyStep(
        oxy,
        (await oxy.auth.email.choose({ ...request, userId: call.userId })) as never,
      );
    case 'password':
      return oxyStep(
        oxy,
        (await oxy.auth.password.signIn({
          identifier: call.identifier,
          password: call.password,
        })) as never,
      );
    case 'secondFactor':
      return oxyStep(
        oxy,
        (await oxy.auth.completeSecondFactor({ challengeId: CHALLENGE, code: call.code })) as never,
      );
    case 'username':
      return `available ${(await oxy.auth.checkUsername(call.name)).available}`;
    case 'verifyStart':
      return `verification ${(await oxy.auth.email.startVerification({ purpose: 'signup', email: call.email })).verificationId}`;
    case 'verifyConfirm':
      return `ticket <${(await oxy.auth.email.confirmVerification('v1', call.code)).ticket.length}>`;
    case 'signUp':
      return oxyStep(
        oxy,
        (await oxy.auth.signUp({
          username: 'ana',
          email: 'ana@example.com',
          emailTicket: TICKET,
          dateOfBirth: call.dateOfBirth,
          languages: ['es-ES'],
        })) as never,
      );
  }
}

const BASE = 'http://api.test';

async function oxyLine(c: Case): Promise<string> {
  const oxy = new OxyServices({ baseURL: BASE });
  if (c.web) oxy.session.setDeviceCredentialProvider(() => HELD_DEVICE);
  let sent = 'nothing sent';
  const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    sent = `${init?.method ?? 'GET'} ${url.pathname}${body === undefined ? '' : ` ${shownJSON(body)}`}`;
    if (c.answer === 'unreachable') throw new TypeError('fetch failed');
    const headers: Record<string, string> = {};
    if (c.answer.json) headers['content-type'] = 'application/json';
    if (c.answer.wait !== undefined) headers['retry-after'] = String(c.answer.wait);
    return new Response(c.answer.json || null, { status: c.answer.status, headers });
  });
  let outcome: string;
  try {
    outcome = await oxyCall(oxy, c.call);
  } catch (error) {
    outcome = oxyFailure(error);
  } finally {
    fetchMock.mockRestore();
  }
  return `auth ${c.name}: ${sent} -> ${outcome}`;
}

// ── OxyAuth, the TypeScript build of the Bloom source ────────────────────────

const held: PersistedAuthState = { sessionId: 's1', userId: 'u1', ...HELD_DEVICE };

const store: CredentialStore = {
  self: null,
  w: {
    load: async () => ({ ...held }),
    save: async () => true,
    saveIfCurrent: async () => true,
    isSignInSuppressed: async () => false,
    suppressSignIn: async () => true,
    signedIn: async () => true,
    allowSignIn: async () => true,
  },
};
const minter: DeviceTokenMinter = {
  self: null,
  w: { mintToken: async () => ({ kind: 'unreachable' }) },
};

function bloomStep(step: SignInStep | undefined): string {
  if (!step) return 'pending';
  switch (step.kind) {
    case 'session': {
      const raw = step._0.raw as { sessionId: string; user: { id: string } };
      return `session ${raw.sessionId} ${raw.user.id}`;
    }
    case 'chooseAccount':
      return `choose ${step._0
        .map((a) => `${a.id} @${a.username ?? '-'} ${a.displayName ?? '-'} ${a.avatarUrl ?? '-'}`)
        .join('; ')}`;
    case 'secondFactor':
      return `second factor <${step.challengeId.length}>`;
  }
}

async function bloomCall(auth: OxyAuth, call: Call): Promise<string> {
  const request = EmailRequest$$init$identifier$requestId$requestSecret('ana', 'r1', SECRET);
  switch (call.kind) {
    case 'start': {
      const s = await auth.emailStart(call.identifier);
      return `start ${s.requestId} secret <${s.requestSecret.length}> later ${s.retryLater}`;
    }
    case 'confirm':
      return bloomStep(await auth.emailConfirm(request, call.code));
    case 'collect':
      return bloomStep(await auth.emailCollect(request));
    case 'choose':
      return bloomStep(await auth.emailChoose(request, call.userId));
    case 'password':
      return bloomStep(await auth.passwordSignIn(call.identifier, call.password));
    case 'secondFactor':
      return bloomStep(await auth.completeSecondFactor(CHALLENGE, call.code));
    case 'username':
      return `available ${await auth.usernameAvailable(call.name)}`;
    case 'verifyStart':
      return `verification ${await auth.startSignupVerification(call.email)}`;
    case 'verifyConfirm':
      return `ticket <${(await auth.confirmVerification('v1', call.code)).length}>`;
    case 'signUp':
      return bloomStep(
        await auth.signUp(
          SignUpRequest$$init$username$email$emailTicket$dateOfBirth$languages(
            'ana',
            'ana@example.com',
            TICKET,
            call.dateOfBirth,
            ['es-ES'],
          ),
        ),
      );
  }
}

async function bloomLine(c: Case): Promise<string> {
  const session = new OxySession(store, minter, laneClaimsOf, () => NOW_MS, !c.web);
  let sent = 'nothing sent';
  const transport: AuthTransport = {
    self: null,
    w: {
      send: async (_self, method, path, json): Promise<AuthReply> => {
        sent = `${method} ${path}${json === undefined ? '' : ` ${shownJSON(json)}`}`;
        if (c.answer === 'unreachable') return { kind: 'unreachable' };
        return {
          kind: 'answered',
          status: c.answer.status,
          json: c.answer.json ? JSON.parse(c.answer.json) : undefined,
          retryAfterSeconds: c.answer.wait,
        };
      },
    },
  };
  const auth = new OxyAuth(session, transport);
  let outcome: string;
  try {
    outcome = await bloomCall(auth, c.call);
  } catch (error) {
    const f = error as SignInFailure;
    outcome = failureLine(f.code, f.status, f.retryAfterSeconds, f.field, f.detail);
  }
  return `auth ${c.name}: ${sent} -> ${outcome}`;
}

const EXPECTED = readFileSync(join(__dirname, '../../../bloom/conformance/auth.txt'), 'utf8')
  .trimEnd()
  .split('\n');

describe('OxyAuth against oxy.auth', () => {
  it('covers every line of auth.txt, in order', () => {
    expect(CASES.map((c) => c.name)).toEqual(
      EXPECTED.map((line) => line.slice(5, line.indexOf(': '))),
    );
  });

  it.each(CASES.map((c, i) => [c.name, c, i] as const))('oxy.auth: %s', async (_name, c, i) => {
    expect(await oxyLine(c)).toBe(EXPECTED[i]);
  });

  it.each(CASES.map((c, i) => [c.name, c, i] as const))('OxyAuth: %s', async (_name, c, i) => {
    expect(await bloomLine(c)).toBe(EXPECTED[i]);
  });

  it('never plants a token: only OxySession.commit does', async () => {
    const session = new OxySession(store, minter, laneClaimsOf, () => NOW_MS, true);
    const transport: AuthTransport = {
      self: null,
      w: {
        send: async () => ({
          kind: 'answered',
          status: 200,
          json: JSON.parse(SESSION_JSON),
          retryAfterSeconds: undefined,
        }),
      },
    };
    const auth = new OxyAuth(session, transport);
    const step = await auth.passwordSignIn('ana', 'correct horse');
    expect(step.kind).toBe('session');
    expect(session.hasAccessToken).toBe(false);
    expect(session.userId).toBeUndefined();
    if (step.kind === 'session') await auth.commit(step._0, 'password');
    expect(session.hasAccessToken).toBe(true);
    expect(session.userId).toBe('u9');
  });
});

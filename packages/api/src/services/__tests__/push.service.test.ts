/**
 * Push service, against a REAL Postgres registry with only `fetch` stubbed.
 *
 * Three things are pinned here:
 *
 *  1. **The email notification is byte-for-byte what it always was.** The
 *     hardcoded `channelId: 'email'` became a caller-supplied channel; the wire
 *     payload for the email caller must not have moved a single byte. The
 *     expected request body below is an exact string, not a shape.
 *  2. **The channel is caller-supplied and never defaulted**, and the explicit
 *     token-targeting entry point delivers to exactly the tokens it is given
 *     (used by identity-approval delivery, where the CALLER owns the targeting).
 *  3. **`DeviceNotRegistered` pruning really removes the row, and only that
 *     row.** The previous version asserted that `PushToken.deleteOne` had been
 *     CALLED with a particular filter object — which is a claim about a query,
 *     not about the registry. Here the installs are real rows, so the assertion
 *     is that the dead one is gone and the live ones (including another
 *     identity's install of the same token string) are untouched.
 *
 * Batching survives the parameterisation too.
 *
 * And a fourth: **each install goes through the service its token is a token
 * of** (`push_tokens.service`). An FCM token (a Bloom app on Android) never
 * reaches Expo, an Expo token never reaches FCM, and FCM's `UNREGISTERED`
 * prunes exactly like Expo's `DeviceNotRegistered`.
 */

import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { asc, eq } from '@oxy.so/db/drizzle';

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { pushTokens } from '../../db/schema/pushTokens';
import { users } from '../../db/schema/users';
import { __resetFcmSenderForTests, pushService, type PushInstall } from '../push.service';

/** Expo installs, as the registry hands them to a caller. */
function expo(tokens: string[]): PushInstall[] {
  return tokens.map((token) => ({ token, service: 'expo' }));
}

let USER_ID: string;
let OTHER_USER_ID: string;

async function insertUser(): Promise<string> {
  const [row] = await getDb().insert(users).values({}).returning({ id: users.id });
  return row.id;
}

async function insertInstall(
  userId: string,
  token: string,
  service: 'expo' | 'fcm' = 'expo',
): Promise<void> {
  await getDb()
    .insert(pushTokens)
    .values({ userId, token, platform: service === 'fcm' ? 'android' : 'ios', service });
}

/** Every token registered for `userId`, oldest first. */
async function installsOf(userId: string): Promise<string[]> {
  const rows = await getDb()
    .select({ token: pushTokens.token })
    .from(pushTokens)
    .where(eq(pushTokens.userId, userId))
    .orderBy(asc(pushTokens.createdAt), asc(pushTokens.token));
  return rows.map((row) => row.token);
}

function okTickets(count: number) {
  return {
    ok: true,
    json: () => Promise.resolve({ data: Array.from({ length: count }, () => ({ status: 'ok' })) }),
  };
}

const originalFetch = global.fetch;
let fetchMock: jest.Mock;

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  global.fetch = originalFetch;
  await closePostgres();
});

beforeEach(async () => {
  jest.clearAllMocks();
  fetchMock = jest.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
  USER_ID = await insertUser();
  OTHER_USER_ID = await insertUser();
});

describe('pushService.sendPushNotification — email notification is unchanged', () => {
  it('sends the exact same wire payload the email caller always sent', async () => {
    await insertInstall(USER_ID, 'ExponentPushToken[email-device]');
    fetchMock.mockResolvedValue(okTickets(1));

    // Exactly what `email.service.ts` passes on an inbound non-spam message.
    await pushService.sendPushNotification({
      userId: USER_ID,
      title: 'Ada Lovelace',
      body: 'Analytical Engine notes',
      channelId: 'email',
      data: { messageId: 'msg-1', mailboxId: 'mbox-1' },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

    expect(url).toBe('https://exp.host/--/api/v2/push/send');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Accept: 'application/json',
      'Accept-Encoding': 'gzip, deflate',
      'Content-Type': 'application/json',
    });

    // Byte-for-byte: same keys, same order, same values as before the change.
    expect(init.body).toBe(
      '[{"to":"ExponentPushToken[email-device]","title":"Ada Lovelace","body":"Analytical Engine notes",' +
        '"data":{"messageId":"msg-1","mailboxId":"mbox-1"},"sound":"default","channelId":"email"}]',
    );
  });

  it('targets every install of the user and NO install of anybody else', async () => {
    await insertInstall(USER_ID, 'tok-a');
    await insertInstall(USER_ID, 'tok-b');
    await insertInstall(OTHER_USER_ID, 'tok-someone-else');
    fetchMock.mockResolvedValue(okTickets(2));

    const result = await pushService.sendPushNotification({
      userId: USER_ID,
      title: 'T',
      body: 'B',
      channelId: 'email',
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(String(init.body)) as Array<{ to: string }>;
    expect(sent.map((m) => m.to).sort()).toEqual(['tok-a', 'tok-b']);
    expect(result).toEqual({ targeted: 2, accepted: 2 });
  });

  it('does not call the push API when the user has no installs', async () => {
    const result = await pushService.sendPushNotification({
      userId: USER_ID,
      title: 'T',
      body: 'B',
      channelId: 'email',
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toEqual({ targeted: 0, accepted: 0 });
  });
});

describe('pushService — caller-supplied channel', () => {
  it('uses the channel the caller passed, with no default of its own', async () => {
    fetchMock.mockResolvedValue(okTickets(1));

    await pushService.sendPushToTokens({
      userId: USER_ID,
      installs: expo(['tok-a']),
      title: 'Sign-in request',
      body: 'Open Commons to review this request.',
      channelId: 'auth-approval',
      data: { type: 'oxy_commons_auth_request', approvalUrl: 'oxycommons://approve?v=1&code=abc' },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(String(init.body)) as Array<Record<string, unknown>>;

    expect(sent).toHaveLength(1);
    expect(sent[0].channelId).toBe('auth-approval');
    // No `categoryId` — an iOS category is what binds action buttons to a
    // notification, and an approval notification must never carry one.
    expect(Object.keys(sent[0]).sort()).toEqual([
      'body',
      'channelId',
      'data',
      'sound',
      'title',
      'to',
    ]);
  });
});

describe('pushService.sendPushToTokens — explicit targeting', () => {
  it('delivers to exactly the tokens it was given (never a registry lookup)', async () => {
    // The identity has a DIFFERENT install registered; explicit targeting must
    // ignore the registry entirely, because the caller owns the decision.
    await insertInstall(USER_ID, 'tok-registered-but-not-targeted');
    fetchMock.mockResolvedValue(okTickets(2));

    const result = await pushService.sendPushToTokens({
      userId: USER_ID,
      installs: expo(['tok-a', 'tok-b']),
      title: 'T',
      body: 'B',
      channelId: 'auth-approval',
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(String(init.body)) as Array<{ to: string }>;
    expect(sent.map((m) => m.to)).toEqual(['tok-a', 'tok-b']);
    expect(result).toEqual({ targeted: 2, accepted: 2 });
  });

  it('does not throw and reports zero accepted when the transport fails', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));

    await expect(
      pushService.sendPushToTokens({
        userId: USER_ID,
        installs: expo(['tok-a']),
        title: 'T',
        body: 'B',
        channelId: 'auth-approval',
      }),
    ).resolves.toEqual({ targeted: 1, accepted: 0 });
  });

  it('does not throw and reports zero accepted on a non-OK push API response', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 502, json: () => Promise.resolve({}) });

    await expect(
      pushService.sendPushToTokens({
        userId: USER_ID,
        installs: expo(['tok-a']),
        title: 'T',
        body: 'B',
        channelId: 'auth-approval',
      }),
    ).resolves.toEqual({ targeted: 1, accepted: 0 });
  });

  it('deletes the DeviceNotRegistered install and leaves every other row alone', async () => {
    await insertInstall(USER_ID, 'tok-live');
    await insertInstall(USER_ID, 'tok-dead');
    // The same token string belonging to a DIFFERENT identity: the prune is
    // scoped to (user, token), so this row must survive.
    await insertInstall(OTHER_USER_ID, 'tok-dead');

    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          data: [{ status: 'ok' }, { status: 'error', details: { error: 'DeviceNotRegistered' } }],
        }),
    });

    const result = await pushService.sendPushToTokens({
      userId: USER_ID,
      installs: expo(['tok-live', 'tok-dead']),
      title: 'T',
      body: 'B',
      channelId: 'auth-approval',
    });

    expect(await installsOf(USER_ID)).toEqual(['tok-live']);
    expect(await installsOf(OTHER_USER_ID)).toEqual(['tok-dead']);
    expect(result).toEqual({ targeted: 2, accepted: 1 });
  });

  it('keeps an install the push service rejected for some OTHER reason', async () => {
    // Only `DeviceNotRegistered` retires a token. A rate-limit or a message-size
    // error is transient and must not cost the user their registration.
    await insertInstall(USER_ID, 'tok-live');
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          data: [{ status: 'error', details: { error: 'MessageTooBig' } }],
        }),
    });

    const result = await pushService.sendPushToTokens({
      userId: USER_ID,
      installs: expo(['tok-live']),
      title: 'T',
      body: 'B',
      channelId: 'auth-approval',
    });

    expect(await installsOf(USER_ID)).toEqual(['tok-live']);
    expect(result).toEqual({ targeted: 1, accepted: 0 });
  });

  it('batches at 100 messages per request', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(okTickets(100)));

    const tokens = Array.from({ length: 150 }, () => `tok-${randomUUID()}`);
    await pushService.sendPushToTokens({
      userId: USER_ID,
      installs: expo(tokens),
      title: 'T',
      body: 'B',
      channelId: 'auth-approval',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)) as unknown[];
    const second = JSON.parse(
      String((fetchMock.mock.calls[1][1] as RequestInit).body),
    ) as unknown[];
    expect(first).toHaveLength(100);
    expect(second).toHaveLength(50);
  });
});

describe('pushService — FCM installs (a Bloom app on Android)', () => {
  const TOKEN_URI = 'https://oauth2.example.test/token';
  const FCM_SEND = 'https://fcm.googleapis.com/v1/projects/oxy-test/messages:send';
  const originalAccount = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;

  /** A service account made for this run: nothing key-shaped lives in the file. */
  function serviceAccountBase64(): string {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    return Buffer.from(
      JSON.stringify({
        type: 'service_account',
        project_id: 'oxy-test',
        client_email: 'push@oxy-test.iam.gserviceaccount.com',
        private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        token_uri: TOKEN_URI,
      }),
    ).toString('base64');
  }

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  /** Google (grant and FCM send) and Expo, with `fcmAnswer` deciding each FCM send. */
  function routeFetch(fcmAnswer: (token: string) => Response = () => json(200, {})) {
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === TOKEN_URI) return json(200, { access_token: 'access', expires_in: 3600 });
      if (url === FCM_SEND) {
        const sent = JSON.parse(String(init?.body)) as { message: { token: string } };
        return fcmAnswer(sent.message.token);
      }
      const messages = JSON.parse(String(init?.body)) as unknown[];
      return okTickets(messages.length);
    });
  }

  function fcmSends(): Array<{ message: Record<string, unknown> }> {
    return fetchMock.mock.calls
      .filter(([url]) => String(url) === FCM_SEND)
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
  }

  function expoSends(): Array<{ to: string }> {
    return fetchMock.mock.calls
      .filter(([url]) => String(url) === 'https://exp.host/--/api/v2/push/send')
      .flatMap(([, init]) => JSON.parse(String((init as RequestInit).body)));
  }

  beforeEach(() => {
    process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 = serviceAccountBase64();
    __resetFcmSenderForTests();
  });

  afterAll(() => {
    if (originalAccount === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
    else process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 = originalAccount;
    __resetFcmSenderForTests();
  });

  it("sends each registered install through its own service, FCM's in the Bloom app's channel", async () => {
    await insertInstall(USER_ID, 'ExponentPushToken[phone]');
    await insertInstall(USER_ID, 'fcm-bloom-phone', 'fcm');
    routeFetch();

    const result = await pushService.sendPushNotification({
      userId: USER_ID,
      title: 'Ada Lovelace',
      body: 'Analytical Engine notes',
      channelId: 'email',
      data: { type: 'oxy_inbox_new_message', messageId: 'msg-1', mailboxId: 'mbox-1' },
    });

    expect(expoSends().map((m) => m.to)).toEqual(['ExponentPushToken[phone]']);
    expect(fcmSends()).toEqual([
      {
        message: {
          token: 'fcm-bloom-phone',
          notification: { title: 'Ada Lovelace', body: 'Analytical Engine notes' },
          data: { type: 'oxy_inbox_new_message', messageId: 'msg-1', mailboxId: 'mbox-1' },
          android: { priority: 'HIGH', notification: { channel_id: 'default', sound: 'default' } },
          apns: { payload: { aps: { sound: 'default' } } },
        },
      },
    ]);
    expect(result).toEqual({ targeted: 2, accepted: 2 });
  });

  it('carries the data as strings, as FCM requires', async () => {
    routeFetch();
    await pushService.sendPushToTokens({
      userId: USER_ID,
      installs: [{ token: 'fcm-a', service: 'fcm' }],
      title: 'T',
      body: 'B',
      channelId: 'account',
      data: { type: 'oxy_system_notification', notificationId: 'n-1', count: 3 },
    });
    expect(fcmSends()[0].message.data).toEqual({
      type: 'oxy_system_notification',
      notificationId: 'n-1',
      count: '3',
    });
  });

  it('prunes the install FCM calls UNREGISTERED and keeps one it refused for another reason', async () => {
    await insertInstall(USER_ID, 'fcm-live', 'fcm');
    await insertInstall(USER_ID, 'fcm-dead', 'fcm');
    await insertInstall(USER_ID, 'fcm-busy', 'fcm');
    await insertInstall(OTHER_USER_ID, 'fcm-dead', 'fcm');
    const fcmError = (status: number, errorCode: string) =>
      json(status, {
        error: {
          status: 'ERROR',
          details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }],
        },
      });
    routeFetch((token) =>
      token === 'fcm-dead'
        ? fcmError(404, 'UNREGISTERED')
        : token === 'fcm-busy'
          ? fcmError(429, 'QUOTA_EXCEEDED')
          : json(200, {}),
    );

    const result = await pushService.sendPushNotification({
      userId: USER_ID,
      title: 'T',
      body: 'B',
      channelId: 'email',
    });

    expect((await installsOf(USER_ID)).sort()).toEqual(['fcm-busy', 'fcm-live']);
    expect(await installsOf(OTHER_USER_ID)).toEqual(['fcm-dead']);
    expect(result).toEqual({ targeted: 3, accepted: 1 });
    expect(expoSends()).toEqual([]);
  });

  it('without the service account, FCM installs get nothing and stay; Expo ones are still sent', async () => {
    delete process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
    __resetFcmSenderForTests();
    await insertInstall(USER_ID, 'ExponentPushToken[phone]');
    await insertInstall(USER_ID, 'fcm-bloom-phone', 'fcm');
    routeFetch();

    const result = await pushService.sendPushNotification({
      userId: USER_ID,
      title: 'T',
      body: 'B',
      channelId: 'email',
    });

    expect(fcmSends()).toEqual([]);
    expect(expoSends().map((m) => m.to)).toEqual(['ExponentPushToken[phone]']);
    expect((await installsOf(USER_ID)).sort()).toEqual([
      'ExponentPushToken[phone]',
      'fcm-bloom-phone',
    ]);
    expect(result).toEqual({ targeted: 2, accepted: 1 });
  });
});

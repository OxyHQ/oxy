import { createVerify, generateKeyPairSync } from 'node:crypto';
import {
  BLOOM_NOTIFICATION_CHANNEL,
  createFcmSender,
  fcmData,
  readFirebaseServiceAccount,
  type FirebaseServiceAccount,
} from '../fcm';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const ACCOUNT: FirebaseServiceAccount = {
  projectId: 'oxy-test',
  clientEmail: 'push@oxy-test.iam.gserviceaccount.com',
  privateKey: PRIVATE_PEM,
  tokenUri: 'https://oauth2.example.test/token',
};

const SEND_URL = 'https://fcm.googleapis.com/v1/projects/oxy-test/messages:send';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fcmError(status: number, statusName: string, errorCode?: string): Response {
  return json(status, {
    error: {
      code: status,
      status: statusName,
      message: 'refused',
      details: errorCode
        ? [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }]
        : [],
    },
  });
}

interface Call {
  url: string;
  init: RequestInit;
}

/** A fake Google: the token endpoint answers `tokens` in turn, the send endpoint `send(token)`. */
function fakeGoogle(send: (token: string, bearer: string) => Response, tokens = ['access-1']) {
  const calls: Call[] = [];
  let minted = 0;
  const fetchImpl = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    if (url === ACCOUNT.tokenUri) {
      const value = tokens[Math.min(minted, tokens.length - 1)];
      minted++;
      return json(200, { access_token: value, expires_in: 3600, token_type: 'Bearer' });
    }
    const body = JSON.parse(String(init?.body)) as { message: { token: string } };
    const bearer = String((init?.headers as Record<string, string>).Authorization);
    return send(body.message.token, bearer);
  });
  return { fetch: fetchImpl as unknown as typeof fetch, calls, minted: () => minted };
}

describe('readFirebaseServiceAccount', () => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');

  it('reads the project, the account and its key from a base64 JSON key', () => {
    expect(
      readFirebaseServiceAccount(
        encode({
          type: 'service_account',
          project_id: 'oxy-apps',
          client_email: 'a@b.iam.gserviceaccount.com',
          private_key: PRIVATE_PEM,
        }),
      ),
    ).toEqual({
      projectId: 'oxy-apps',
      clientEmail: 'a@b.iam.gserviceaccount.com',
      privateKey: PRIVATE_PEM,
      tokenUri: 'https://oauth2.googleapis.com/token',
    });
  });

  it('is undefined for nothing, garbage, or a key missing a field', () => {
    expect(readFirebaseServiceAccount(undefined)).toBeUndefined();
    expect(readFirebaseServiceAccount('   ')).toBeUndefined();
    expect(readFirebaseServiceAccount('not base64 json')).toBeUndefined();
    expect(readFirebaseServiceAccount(encode({ project_id: 'oxy-apps' }))).toBeUndefined();
  });
});

describe('fcmData', () => {
  it('keeps strings, writes other values as JSON, drops absent values and reserved keys', () => {
    expect(
      fcmData({
        type: 'oxy_inbox_new_message',
        count: 2,
        nested: { a: 1 },
        none: undefined,
        nothing: null,
        from: 'x',
        'google.sent_time': '1',
        collapse_key: 'k',
      }),
    ).toEqual({ type: 'oxy_inbox_new_message', count: '2', nested: '{"a":1}' });
  });
});

describe('createFcmSender', () => {
  it('signs a JWT-bearer grant for the messaging scope and sends each token its message', async () => {
    const google = fakeGoogle(() => json(200, { name: 'projects/oxy-test/messages/1' }));
    const sender = createFcmSender({
      serviceAccount: ACCOUNT,
      fetch: google.fetch,
      now: () => 1_800_000_000_000,
    });

    const outcomes = await sender.send(['tok-a', 'tok-b'], {
      title: 'Ada',
      body: 'Hello',
      data: { type: 'oxy_inbox_new_message', messageId: 'm1' },
      channelId: 'email',
    });

    expect(outcomes).toEqual([
      { token: 'tok-a', kind: 'delivered' },
      { token: 'tok-b', kind: 'delivered' },
    ]);
    // One grant for both sends.
    expect(google.minted()).toBe(1);

    const grant = google.calls.find((call) => call.url === ACCOUNT.tokenUri);
    const form = new URLSearchParams(String(grant?.init.body));
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [header, claims, signature] = String(form.get('assertion')).split('.');
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({
      alg: 'RS256',
      typ: 'JWT',
    });
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({
      iss: ACCOUNT.clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: ACCOUNT.tokenUri,
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
    const verifier = createVerify('RSA-SHA256');
    verifier.update(`${header}.${claims}`);
    expect(verifier.verify(publicKey, Buffer.from(signature, 'base64url'))).toBe(true);

    const sends = google.calls.filter((call) => call.url === SEND_URL);
    expect(sends).toHaveLength(2);
    expect((sends[0].init.headers as Record<string, string>).Authorization).toBe('Bearer access-1');
    expect(JSON.parse(String(sends[0].init.body))).toEqual({
      message: {
        token: 'tok-a',
        notification: { title: 'Ada', body: 'Hello' },
        data: { type: 'oxy_inbox_new_message', messageId: 'm1' },
        android: { priority: 'HIGH', notification: { channel_id: 'email', sound: 'default' } },
        apns: { payload: { aps: { sound: 'default' } } },
      },
    });
  });

  it("shows a push in a Bloom app's channel when none is named", async () => {
    const google = fakeGoogle(() => json(200, {}));
    const sender = createFcmSender({ serviceAccount: ACCOUNT, fetch: google.fetch });
    await sender.send(['tok'], { title: 't', body: 'b', priority: 'normal' });
    const send = google.calls.find((call) => call.url === SEND_URL);
    const sent = JSON.parse(String(send?.init.body)) as {
      message: { android: { priority: string; notification: { channel_id: string } } };
    };
    expect(sent.message.android.notification.channel_id).toBe(BLOOM_NOTIFICATION_CHANNEL);
    expect(sent.message.android.priority).toBe('NORMAL');
    expect(sent.message).not.toHaveProperty('data');
  });

  it('calls a token gone only when FCM says UNREGISTERED; every other refusal keeps it', async () => {
    const answers: Record<string, Response> = {
      dead: fcmError(404, 'NOT_FOUND', 'UNREGISTERED'),
      malformed: fcmError(400, 'INVALID_ARGUMENT', 'INVALID_ARGUMENT'),
      mismatch: fcmError(403, 'PERMISSION_DENIED', 'SENDER_ID_MISMATCH'),
      busy: fcmError(429, 'RESOURCE_EXHAUSTED', 'QUOTA_EXCEEDED'),
      down: new Response('upstream', { status: 503 }),
    };
    const google = fakeGoogle((token) => answers[token] ?? json(200, {}));
    const sender = createFcmSender({ serviceAccount: ACCOUNT, fetch: google.fetch });

    const outcomes = await sender.send(['dead', 'malformed', 'mismatch', 'busy', 'down', 'ok'], {
      title: 't',
      body: 'b',
    });

    expect(outcomes).toEqual([
      { token: 'dead', kind: 'gone', code: 'UNREGISTERED' },
      { token: 'malformed', kind: 'failed', code: 'INVALID_ARGUMENT' },
      { token: 'mismatch', kind: 'failed', code: 'SENDER_ID_MISMATCH' },
      { token: 'busy', kind: 'failed', code: 'QUOTA_EXCEEDED' },
      { token: 'down', kind: 'failed', code: 'HTTP_503' },
      { token: 'ok', kind: 'delivered' },
    ]);
  });

  it('mints a new access token once when FCM answers 401', async () => {
    const google = fakeGoogle(
      (_token, bearer) =>
        bearer === 'Bearer access-1' ? fcmError(401, 'UNAUTHENTICATED') : json(200, {}),
      ['access-1', 'access-2'],
    );
    const sender = createFcmSender({ serviceAccount: ACCOUNT, fetch: google.fetch });
    expect(await sender.send(['tok'], { title: 't', body: 'b' })).toEqual([
      { token: 'tok', kind: 'delivered' },
    ]);
    expect(google.minted()).toBe(2);
  });

  it('renews the access token before it expires, and reuses it until then', async () => {
    let clock = 0;
    const google = fakeGoogle(() => json(200, {}), ['access-1', 'access-2']);
    const sender = createFcmSender({
      serviceAccount: ACCOUNT,
      fetch: google.fetch,
      now: () => clock,
    });
    await sender.send(['tok'], { title: 't', body: 'b' });
    clock = 3_000_000; // 50 minutes: still good
    await sender.send(['tok'], { title: 't', body: 'b' });
    expect(google.minted()).toBe(1);
    clock = 3_550_000; // within the last minute
    await sender.send(['tok'], { title: 't', body: 'b' });
    expect(google.minted()).toBe(2);
  });

  it('never throws: a refused grant or a network failure fails each token and keeps it', async () => {
    const refused = jest.fn(async () => json(400, { error: 'invalid_grant' }));
    const sender = createFcmSender({
      serviceAccount: ACCOUNT,
      fetch: refused as unknown as typeof fetch,
    });
    expect(await sender.send(['a', 'b'], { title: 't', body: 'b' })).toEqual([
      { token: 'a', kind: 'failed', code: 'FCM access token refused (HTTP 400)' },
      { token: 'b', kind: 'failed', code: 'FCM access token refused (HTTP 400)' },
    ]);

    const offline = jest.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const offlineSender = createFcmSender({
      serviceAccount: ACCOUNT,
      fetch: offline as unknown as typeof fetch,
    });
    expect(await offlineSender.send(['a'], { title: 't', body: 'b' })).toEqual([
      { token: 'a', kind: 'failed', code: 'ECONNRESET' },
    ]);
  });

  it('keeps at most `concurrency` sends in flight and answers in token order', async () => {
    let inFlight = 0;
    let peak = 0;
    const fetchImpl = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === ACCOUNT.tokenUri) return json(200, { access_token: 'x' });
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      const token = (JSON.parse(String(init?.body)) as { message: { token: string } }).message
        .token;
      return token === 't3' ? fcmError(404, 'NOT_FOUND', 'UNREGISTERED') : json(200, {});
    });
    const sender = createFcmSender({
      serviceAccount: ACCOUNT,
      fetch: fetchImpl as unknown as typeof fetch,
      concurrency: 2,
    });
    const tokens = ['t0', 't1', 't2', 't3', 't4'];
    const outcomes = await sender.send(tokens, { title: 't', body: 'b' });
    expect(peak).toBe(2);
    expect(outcomes.map((o) => o.token)).toEqual(tokens);
    expect(outcomes[3]).toEqual({ token: 't3', kind: 'gone', code: 'UNREGISTERED' });
  });

  it('sends nothing for no tokens', async () => {
    const google = fakeGoogle(() => json(200, {}));
    const sender = createFcmSender({ serviceAccount: ACCOUNT, fetch: google.fetch });
    expect(await sender.send([], { title: 't', body: 'b' })).toEqual([]);
    expect(google.calls).toHaveLength(0);
  });
});

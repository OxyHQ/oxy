import crypto from 'node:crypto';
import {
  verifyHttpSignature,
  type FetchPublicKey,
  type SignatureEvaluation,
  type SignaturePolicy,
  type SignaturePolicyMode,
  type SignatureViolation,
  type VerifyHttpRequest,
} from '../index';

/**
 * The minimum a signature must cover (`signaturePolicy`): what each fediverse
 * sender really signs complies with it, `report` changes no verdict, and
 * `enforce` refuses what falls short.
 */

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const ACTOR = 'https://remote.example/users/alice';
const KEY_ID = `${ACTOR}#main-key`;
const HOST = 'local.example';
const BODY = JSON.stringify({ type: 'Like', actor: ACTOR });

const fetchPublicKey: FetchPublicKey = async () => ({ publicKeyPem: PEM, actorUri: ACTOR });

interface Shape {
  method?: 'GET' | 'POST';
  /** The `headers` parameter, in the order the sender lists it. */
  covers?: string[];
  /** `null` omits the parameter. */
  algorithm?: string | null;
  /** Request headers to add or replace; `undefined` removes one. */
  headers?: Record<string, string | undefined>;
  body?: string;
  dateOffsetMs?: number;
  created?: number;
  expires?: number;
}

const digestOf = (body: string): string =>
  `SHA-256=${crypto.createHash('sha256').update(body).digest('base64')}`;

/** A request signed exactly as `shape` says, over the values it actually sends. */
function signedRequest(shape: Shape = {}): VerifyHttpRequest {
  const method = shape.method ?? 'POST';
  const body = method === 'POST' ? (shape.body ?? BODY) : undefined;
  const covers = shape.covers ?? [
    '(request-target)',
    'host',
    'date',
    ...(method === 'POST' ? ['digest'] : []),
  ];
  const candidates: Record<string, string | undefined> = {
    host: HOST,
    date: new Date(Date.now() + (shape.dateOffsetMs ?? 0)).toUTCString(),
    ...(body !== undefined && {
      digest: digestOf(body),
      'content-type': 'application/activity+json',
      'content-length': String(Buffer.byteLength(body)),
    }),
    'user-agent': 'http.rb/5.2.0 (Mastodon/4.3.0; +https://remote.example/)',
    ...shape.headers,
  };
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(candidates)) {
    if (value !== undefined) headers[name] = value;
  }
  const signingString = covers
    .map((listed) => {
      const name = listed.toLowerCase();
      if (name === '(request-target)') return `${name}: ${method.toLowerCase()} /ap/inbox`;
      if (name === '(created)') return `${name}: ${shape.created}`;
      if (name === '(expires)') return `${name}: ${shape.expires}`;
      return `${name}: ${headers[name]}`;
    })
    .join('\n');
  const signature = crypto
    .sign('sha256', Buffer.from(signingString), privateKey)
    .toString('base64');
  const algorithm = shape.algorithm === undefined ? 'rsa-sha256' : shape.algorithm;
  headers.signature = [
    `keyId="${KEY_ID}"`,
    ...(algorithm === null ? [] : [`algorithm="${algorithm}"`]),
    ...(shape.created === undefined ? [] : [`created=${shape.created}`]),
    ...(shape.expires === undefined ? [] : [`expires=${shape.expires}`]),
    `headers="${covers.join(' ')}"`,
    `signature="${signature}"`,
  ].join(',');
  return { method, path: '/ap/inbox', headers, ...(body !== undefined && { body }) };
}

async function evaluate(request: VerifyHttpRequest, policy: SignaturePolicy) {
  const evaluations: SignatureEvaluation[] = [];
  const fetched: string[] = [];
  const result = await verifyHttpSignature(
    request,
    async (keyId, options) => {
      fetched.push(keyId);
      return fetchPublicKey(keyId, options);
    },
    {
      signaturePolicy: { onEvaluation: (evaluation) => evaluations.push(evaluation), ...policy },
    },
  );
  return { result, evaluations, fetched };
}

/** The delivery each project signs (sources in `signaturePolicy.ts`). */
const SENDERS: Array<{ software: string; userAgent: string; shape: Shape }> = [
  {
    software: 'mastodon',
    userAgent: 'http.rb/5.2.0 (Mastodon/4.3.0; +https://remote.example/)',
    shape: { covers: ['host', 'date', 'digest', 'content-type', '(request-target)'] },
  },
  {
    software: 'gotosocial',
    userAgent: 'gotosocial/0.19.0 (+https://remote.example)',
    shape: { algorithm: 'hs2019' },
  },
  {
    software: 'lemmy',
    userAgent: 'Lemmy/0.19.3; +https://remote.example',
    shape: {
      algorithm: 'hs2019',
      covers: ['(request-target)', 'content-type', 'date', 'digest', 'host'],
    },
  },
  {
    software: 'pleroma',
    userAgent: 'Pleroma 2.9.0; https://remote.example <admin@remote.example>',
    shape: { covers: ['(request-target)', 'content-length', 'date', 'digest', 'host'] },
  },
  {
    software: 'akkoma',
    userAgent: 'Akkoma 3.15.0; https://remote.example <admin@remote.example>',
    shape: { covers: ['(request-target)', 'content-length', 'date', 'digest', 'host'] },
  },
  {
    software: 'misskey',
    userAgent: 'Misskey/2026.9.0 (https://remote.example)',
    shape: { covers: ['(request-target)', 'date', 'host', 'digest'] },
  },
  {
    software: 'friendica',
    userAgent: 'Friendica/2024.12 DatabaseVersion/1576 +https://remote.example',
    shape: { covers: ['(request-target)', 'date', 'content-length', 'digest', 'host'] },
  },
  {
    software: 'wordpress',
    userAgent: 'WordPress/6.8; https://remote.example; ActivityPub',
    shape: {},
  },
  {
    software: 'bridgy-fed',
    userAgent: 'Bridgy Fed (https://fed.brid.gy/)',
    shape: { covers: ['Date', 'Host', 'Digest', '(request-target)'] },
  },
];

describe('what fediverse senders sign', () => {
  it.each(SENDERS)('$software complies and verifies under enforce', async (sender) => {
    const request = signedRequest({
      ...sender.shape,
      headers: { 'user-agent': sender.userAgent },
    });
    const { result, evaluations } = await evaluate(request, {
      mode: 'enforce',
      expectedHosts: [HOST],
    });
    expect(result).toEqual({ verified: true, actorUri: ACTOR, violations: [] });
    if (sender.software !== 'bridgy-fed') expect(evaluations[0].software).toBe(sender.software);
  });

  it.each([
    ['a signed GET', { method: 'GET' as const }],
    [
      'a signed GET that also covers an empty-body digest',
      {
        method: 'GET' as const,
        covers: ['(request-target)', 'host', 'date', 'digest'],
        headers: { digest: digestOf('') },
      },
    ],
    ['no algorithm parameter', { algorithm: null }],
  ])('%s complies', async (_name, shape) => {
    const { result } = await evaluate(signedRequest(shape), { mode: 'enforce' });
    expect(result).toEqual({ verified: true, actorUri: ACTOR, violations: [] });
  });

  it('(created) with hs2019 stands in for date under enforce', async () => {
    const created = Math.floor(Date.now() / 1000);
    const request = signedRequest({
      algorithm: 'hs2019',
      covers: ['(request-target)', '(created)', '(expires)', 'host', 'digest'],
      created,
      expires: created + 3600,
      headers: { date: undefined },
    });
    const { result } = await evaluate(request, { mode: 'enforce' });
    expect(result).toEqual({ verified: true, actorUri: ACTOR, violations: [] });
  });
});

const NOW_SECONDS = (): number => Math.floor(Date.now() / 1000);

/** Requests short of the minimum, that verification alone accepts. */
const SHORT_BUT_VALID: Array<[string, () => Shape, SignatureViolation[]]> = [
  [
    'no request target',
    () => ({ covers: ['host', 'date', 'digest'] }),
    ['request-target-not-signed'],
  ],
  ['no host', () => ({ covers: ['(request-target)', 'date', 'digest'] }), ['host-not-signed']],
  ['no date', () => ({ covers: ['(request-target)', 'host', 'digest'] }), ['date-not-signed']],
  ['an unreadable date', () => ({ headers: { date: 'yesterday-ish' } }), ['date-invalid']],
  [
    'no digest over a body',
    () => ({ covers: ['(request-target)', 'host', 'date'] }),
    ['digest-not-signed'],
  ],
  [
    'no digest header at all',
    () => ({ covers: ['(request-target)', 'host', 'date'], headers: { digest: undefined } }),
    ['digest-not-signed', 'digest-missing'],
  ],
  [
    'an uncovered digest of something else',
    () => ({ covers: ['(request-target)', 'host', 'date'], headers: { digest: digestOf('x') } }),
    ['digest-not-signed', 'digest-mismatch'],
  ],
  [
    'only a digest algorithm nobody checks',
    () => ({
      covers: ['(request-target)', 'host', 'date'],
      headers: { digest: 'MD5=1B2M2Y8AsgTpgAmY7PhCfg==' },
    }),
    ['digest-not-signed', 'digest-unsupported-algorithm'],
  ],
];

describe('report mode', () => {
  it('leaves the result as it was when no policy is given', async () => {
    const result = await verifyHttpSignature(signedRequest({ covers: ['date'] }), fetchPublicKey);
    expect(result).toEqual({ verified: true, actorUri: ACTOR });
  });

  it.each(SHORT_BUT_VALID)('accepts and records %s', async (_name, shape, violations) => {
    const request = signedRequest(shape());
    const { result, evaluations } = await evaluate(request, {});
    expect(result).toEqual({ verified: true, actorUri: ACTOR, violations });
    expect(evaluations).toHaveLength(1);
    expect(evaluations[0]).toMatchObject({
      mode: 'report',
      outcome: 'accepted',
      violations,
      senderHost: 'remote.example',
      software: 'mastodon',
      method: 'POST',
      keyId: KEY_ID,
    });
  });

  it.each([undefined, {}])(
    'verifies a signature header handed over as a list (policy %p)',
    async (signaturePolicy) => {
      const request = signedRequest();
      request.headers.signature = [String(request.headers.signature)];
      await expect(
        verifyHttpSignature(request, fetchPublicKey, { signaturePolicy }),
      ).resolves.toMatchObject({ verified: true });
    },
  );

  it('records a compliant request too, with nothing lacking', async () => {
    const { evaluations } = await evaluate(signedRequest(), {});
    expect(evaluations.map((e) => e.violations)).toEqual([[]]);
  });

  it.each<[string, () => VerifyHttpRequest]>([
    ['a stale date', () => signedRequest({ dateOffsetMs: -15 * 60 * 1000 })],
    [
      'a (created) signature',
      () =>
        signedRequest({
          algorithm: 'hs2019',
          covers: ['(request-target)', '(created)', 'host', 'digest'],
          created: NOW_SECONDS(),
        }),
    ],
    [
      'a covered digest that does not match',
      () => signedRequest({ headers: { digest: digestOf('other') } }),
    ],
    ['a changed body', () => ({ ...signedRequest(), body: '{}' })],
    ['a changed path', () => ({ ...signedRequest(), path: '/ap/other' })],
  ])('rejects %s exactly as without a policy', async (_name, build) => {
    const request = build();
    const plain = await verifyHttpSignature(request, fetchPublicKey);
    const { result, evaluations } = await evaluate(request, { mode: 'report' });
    const { violations: _violations, ...verdict } = result;
    expect(plain.verified).toBe(false);
    expect(verdict).toEqual(plain);
    expect(evaluations[0]).toMatchObject({ outcome: 'rejected', reason: plain.reason });
  });

  it('measures a narrower clock skew without applying it', async () => {
    const request = signedRequest({ dateOffsetMs: -5 * 60 * 1000 });
    const { result } = await evaluate(request, { maxClockSkewMs: 60_000 });
    expect(result).toEqual({ verified: true, actorUri: ACTOR, violations: ['date-skew'] });
  });

  it('keeps its verdict when the sink throws', async () => {
    const result = await verifyHttpSignature(signedRequest(), fetchPublicKey, {
      signaturePolicy: {
        onEvaluation: () => {
          throw new Error('metrics are down');
        },
      },
    });
    expect(result).toEqual({ verified: true, actorUri: ACTOR, violations: [] });
  });

  it('keeps its verdict and handles the rejection when an async sink rejects', async () => {
    const failure = new Error('metrics are down');
    const debug: unknown[] = [];
    const result = await verifyHttpSignature(signedRequest(), fetchPublicKey, {
      signaturePolicy: {
        onEvaluation: async () => {
          throw failure;
        },
      },
      onDebug: (_message, detail) => debug.push(detail),
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(result).toEqual({ verified: true, actorUri: ACTOR, violations: [] });
    expect(debug).toEqual([failure]);
  });

  it('bounds the sender host, and names its software from the whole of it', async () => {
    const keyId = `https://${'a'.repeat(5000)}.brid.gy/key`;
    const request = signedRequest();
    request.headers.signature = String(request.headers.signature).replace(KEY_ID, keyId);
    const { evaluations } = await evaluate(request, {});
    expect(evaluations[0].senderHost).toHaveLength(259);
    expect(evaluations[0].software).toBe('bridgy-fed');
  });

  it('bounds everything it copies from the request', async () => {
    const long = 'x'.repeat(5000);
    const request = signedRequest({
      covers: ['(request-target)', 'host', 'date', 'digest', long],
      headers: { 'user-agent': long, [long]: '1' },
    });
    const { evaluations } = await evaluate(request, {});
    expect(JSON.stringify(evaluations[0]).length).toBeLessThan(2000);
    expect(evaluations[0].software).toBe('other');
  });

  it.each<[string, string, string]>([
    ['https://threads.net/ap/users/1/', 'anything', 'threads'],
    ['https://www.threads.com/ap/users/1/', 'anything', 'threads'],
    ['https://bsky.brid.gy/bsky.brid.gy', 'anything', 'bridgy-fed'],
    ['https://notthreads.net/u/1', 'Sharkey/2026.1 (https://notthreads.net)', 'sharkey'],
    ['https://lemmy.example/u/a', 'SomethingElse/1 (+https://lemmy.example)', 'other'],
  ])('names the software behind %s', async (keyId, userAgent, software) => {
    const request = signedRequest({ headers: { 'user-agent': userAgent } });
    request.headers.signature = String(request.headers.signature).replace(KEY_ID, keyId);
    const { evaluations } = await evaluate(request, {});
    expect(evaluations[0].software).toBe(software);
  });
});

describe('one mode per request', () => {
  const createdDelivery = (): VerifyHttpRequest =>
    signedRequest({
      algorithm: 'hs2019',
      covers: ['(request-target)', '(created)', 'host', 'digest'],
      created: NOW_SECONDS(),
    });

  it.each<[SignaturePolicyMode, SignaturePolicyMode, boolean]>([
    ['report', 'enforce', false],
    ['enforce', 'report', true],
  ])(
    'judges under %s when the mode turns to %s during the key fetch',
    async (from, to, verified) => {
      const policy: SignaturePolicy = { mode: from };
      const evaluations: SignatureEvaluation[] = [];
      policy.onEvaluation = (evaluation) => evaluations.push(evaluation);
      const result = await verifyHttpSignature(
        createdDelivery(),
        async (keyId) => {
          policy.mode = to;
          return fetchPublicKey(keyId);
        },
        { signaturePolicy: policy },
      );
      expect(result.verified).toBe(verified);
      expect(evaluations[0].mode).toBe(from);
    },
  );
});

describe('enforce mode', () => {
  it.each(SHORT_BUT_VALID)(
    'refuses %s without fetching the key',
    async (_name, shape, violations) => {
      const { result, evaluations, fetched } = await evaluate(signedRequest(shape()), {
        mode: 'enforce',
      });
      expect(result).toEqual({ verified: false, reason: 'signature-policy', violations });
      expect(fetched).toEqual([]);
      expect(evaluations[0]).toMatchObject({ mode: 'enforce', outcome: 'rejected', violations });
    },
  );

  it.each<[string, () => Shape, SignatureViolation[]]>([
    ['a stale date', () => ({ dateOffsetMs: -15 * 60 * 1000 }), ['date-skew']],
    ['a date ahead', () => ({ dateOffsetMs: 15 * 60 * 1000 }), ['date-skew']],
    [
      '(created) beside an rsa algorithm',
      () => ({
        covers: ['(request-target)', '(created)', 'host', 'digest'],
        created: NOW_SECONDS(),
      }),
      ['pseudo-header-algorithm'],
    ],
    [
      '(created) with no value',
      () => ({
        algorithm: 'hs2019',
        covers: ['(request-target)', '(created)', 'host', 'digest'],
      }),
      ['created-invalid'],
    ],
    [
      'an old (created)',
      () => ({
        algorithm: 'hs2019',
        covers: ['(request-target)', '(created)', 'host', 'digest'],
        created: NOW_SECONDS() - 3600,
      }),
      ['created-skew'],
    ],
    [
      'a passed (expires)',
      () => ({
        algorithm: 'hs2019',
        covers: ['(request-target)', '(expires)', 'host', 'date', 'digest'],
        expires: NOW_SECONDS() - 3600,
      }),
      ['signature-expired'],
    ],
    [
      '(expires) with no value',
      () => ({
        algorithm: 'hs2019',
        covers: ['(request-target)', '(expires)', 'host', 'date', 'digest'],
      }),
      ['expires-invalid'],
    ],
  ])('refuses %s', async (_name, shape, violations) => {
    const { result } = await evaluate(signedRequest(shape()), { mode: 'enforce' });
    expect(result).toEqual({ verified: false, reason: 'signature-policy', violations });
  });

  it('never accepts a wider clock skew than the default', async () => {
    const request = signedRequest({ dateOffsetMs: -15 * 60 * 1000 });
    const { result } = await evaluate(request, { mode: 'enforce', maxClockSkewMs: 3_600_000 });
    expect(result.violations).toEqual(['date-skew']);
  });

  it('refuses a host it does not answer for, and reads the forwarded one when trusted', async () => {
    const elsewhere = await evaluate(signedRequest(), {
      mode: 'enforce',
      expectedHosts: ['other.example'],
    });
    expect(elsewhere.result.violations).toEqual(['host-unexpected']);

    const request = signedRequest();
    request.headers['x-forwarded-host'] = `${HOST}, proxy.internal`;
    request.headers.host = 'origin.internal';
    const result = await verifyHttpSignature(request, fetchPublicKey, {
      trustForwardedHost: true,
      signaturePolicy: { mode: 'enforce', expectedHosts: [`${HOST.toUpperCase()}:443`] },
    });
    expect(result).toEqual({ verified: true, actorUri: ACTOR, violations: [] });
  });

  it('still verifies the signature of a compliant request, refreshing the key once', async () => {
    const other = crypto
      .generateKeyPairSync('rsa', { modulusLength: 2048 })
      .publicKey.export({ type: 'spki', format: 'pem' })
      .toString();
    const stale: FetchPublicKey = async (_keyId, options) => ({
      publicKeyPem: options?.refresh ? PEM : other,
      actorUri: ACTOR,
    });
    const policy = { signaturePolicy: { mode: 'enforce' as const } };
    await expect(verifyHttpSignature(signedRequest(), stale, policy)).resolves.toMatchObject({
      verified: true,
    });
    await expect(
      verifyHttpSignature({ ...signedRequest(), path: '/ap/other' }, fetchPublicKey, policy),
    ).resolves.toEqual({ verified: false, reason: 'verify-failed', violations: [] });
  });
});

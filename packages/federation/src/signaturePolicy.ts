/**
 * What an inbound HTTP Signature has to COVER, on top of verifying.
 *
 * A signature only vouches for the headers it lists, so a receiver states a
 * minimum: the request target, the host and a time anchor, plus the body digest
 * on a request that carries a body. This module evaluates one request against
 * that minimum; `verifyHttpSignature` decides what to do with the answer,
 * according to {@link SignaturePolicy.mode}.
 *
 * WHAT THE FEDIVERSE SENDS (draft-cavage-http-signatures-12), read from each
 * project's source. `rt` is `(request-target)`.
 *
 * | Sender | Delivery (POST) | `algorithm` |
 * | --- | --- | --- |
 * | Mastodon `app/lib/request.rb`, `http_signature_draft.rb` @ b883ea2 | host date digest and the delivery's other headers, rt | rsa-sha256 |
 * | GoToSocial `internal/transport/signing.go` @ 87eee14 | rt host date digest | hs2019 (its `httpsig` fork, `signing.go` @ 6c1a35f) |
 * | Lemmy `activitypub-federation-rust` `http_signatures.rs` @ c6b9638, with `http_signature_compat(true)` (Lemmy `crates/server/src/lib.rs` @ 1e2cbf9) | rt content-type date digest host | hs2019 |
 * | Pleroma `activity_pub/publisher.ex` (mirror minibikini/pleroma @ 149236e) | rt host content-length digest date | rsa-sha256 |
 * | Akkoma `http/middleware/httpsignature.ex` @ 3e9ad30 | rt host date digest content-length | rsa-sha256 |
 * | Misskey `core/activitypub/ApRequestService.ts` @ 6fdffff | rt date host digest | rsa-sha256 |
 * | Pixelfed `Util/ActivityPub/HttpSignature.php` @ 731df7a | rt host date digest | rsa-sha256 |
 * | PeerTube `initializers/constants.ts` @ 604198c | rt host date digest | not pinned here |
 * | Mbin `Service/ActivityPub/ApHttpClient.php` @ ffe8e88 | rt date host digest | rsa-sha256 |
 * | Friendica `Util/HTTPSignature.php` @ a933d66 | rt date content-length digest host | rsa-sha256 |
 * | WordPress `signature/class-http-signature-draft.php` @ 6758263 | rt host date digest | rsa-sha256 |
 * | Bridgy Fed `activitypub.py` @ 8ed455b | date host digest rt | rsa-sha256 |
 * | BirdsiteLIVE `CryptoService.cs` @ cf0797a | rt host date digest | rsa-sha256 |
 * | Fedify `sig/http.ts` @ 14c2c26 (draft mode) | rt + every request header, Host, Date and Digest included | rsa-sha256 |
 *
 * Threads publishes neither its source nor its signed-header list, so nothing
 * here assumes one: `report` mode is how a receiver learns it.
 *
 * Receivers in the same ecosystem already require this much or close to it:
 * Mastodon (`app/lib/signed_request.rb`: date or `(created)`, digest on POST,
 * host on GET), Akkoma (`http_signatures.ex` @ a4791e3: rt, host, date or
 * `(created)`, digest with a body), PeerTube (`peertube-crypto.ts`: rt, host,
 * digest on POST, date or `(created)`) and WordPress (host, digest). See also
 * https://swicg.github.io/activitypub-http-signature/.
 *
 * `hs2019` hides the real algorithm; the fediverse signs RSA-SHA256 under it,
 * which is what the verifier always computes. `(created)` / `(expires)` are
 * draft-12 pseudo-headers that stand in for `Date` and are forbidden beside an
 * `rsa-*` algorithm. None of the senders above emits them in its default
 * federation setup; `activitypub-federation-rust` does when `http_signature_compat`
 * is left off.
 */

import crypto from 'node:crypto';

/** The widest clock difference accepted either way; a policy may only narrow it. */
export const SIGNATURE_MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;

/** `report` evaluates and records; `enforce` also refuses what does not comply. */
export type SignaturePolicyMode = 'report' | 'enforce';

/** One way a request falls short of the minimum. */
export type SignatureViolation =
  | 'request-target-not-signed'
  | 'host-not-signed'
  | 'host-missing'
  | 'host-unexpected'
  | 'date-not-signed'
  | 'date-missing'
  | 'date-invalid'
  | 'date-skew'
  | 'pseudo-header-algorithm'
  | 'created-invalid'
  | 'created-skew'
  | 'expires-invalid'
  | 'signature-expired'
  | 'digest-not-signed'
  | 'digest-missing'
  | 'digest-unsupported-algorithm'
  | 'digest-mismatch';

/**
 * The software a sender appears to run. `threads` and `bridgy-fed` are told by
 * the keyId host; the rest by the `User-Agent`, which the sender chooses. A
 * closed set, so it is safe as a metric dimension.
 */
export type SignatureSenderSoftware =
  | 'mastodon'
  | 'gotosocial'
  | 'lemmy'
  | 'piefed'
  | 'mbin'
  | 'pleroma'
  | 'akkoma'
  | 'misskey'
  | 'sharkey'
  | 'iceshrimp'
  | 'firefish'
  | 'pixelfed'
  | 'peertube'
  | 'wordpress'
  | 'friendica'
  | 'hubzilla'
  | 'threads'
  | 'bridgy-fed'
  | 'birdsitelive'
  | 'fedify'
  | 'other';

/**
 * One evaluated signature: who sent it, what it covered and what it lacked.
 * Everything taken from the request is length-bounded.
 */
export interface SignatureEvaluation {
  mode: SignaturePolicyMode;
  /** Empty when the request meets the minimum. */
  violations: SignatureViolation[];
  /**
   * The verdict of the whole verification. Only an `accepted` evaluation comes
   * from a sender who holds the key; a rejected one is unauthenticated input.
   */
  outcome: 'accepted' | 'rejected';
  /** Why it was rejected (`VerifyHttpResult.reason`). */
  reason?: string;
  method: string;
  keyId: string;
  /** The host of `keyId`, or null when it is not a URL. */
  senderHost: string | null;
  software: SignatureSenderSoftware;
  userAgent?: string;
  /** The `algorithm` parameter as sent; absent when the sender named none. */
  algorithm?: string;
  /** The covered header names, lowercased. */
  signedHeaders: string[];
}

/** The inbound signature minimum and what to do about it. */
export interface SignaturePolicy {
  /**
   * `report` (the default) accepts and rejects exactly what the verifier does
   * without a policy, and reports what `enforce` would refuse. `enforce`
   * refuses a request with any violation, before its key is fetched.
   */
  mode?: SignaturePolicyMode;
  /**
   * How far `date` / `(created)` may be from now. At most, and by default,
   * {@link SIGNATURE_MAX_CLOCK_SKEW_MS}.
   */
  maxClockSkewMs?: number;
  /**
   * The hosts this receiver answers for, as a sender signs them (`example.com`,
   * `example.com:8443`). When given, a signed `host` naming another is a
   * violation. With `trustForwardedHost` this is the forwarded host.
   */
  expectedHosts?: readonly string[];
  /**
   * Called once for every evaluated request, compliant or not, after the
   * verdict is known, and never awaited. Keep it cheap; a throw or a rejection
   * is swallowed.
   */
  onEvaluation?: (evaluation: SignatureEvaluation) => void;
}

/** The `Signature` header's parameters, as the policy reads them. */
export interface SignatureParameters {
  keyId: string;
  /** The covered header names, as listed. */
  headers: string[];
  declaredAlgorithm?: string;
  created?: string;
  expires?: string;
}

/** The request, with its header names lowercased. */
export interface SignaturePolicyRequest {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  /** The value the `host` signing line is rebuilt from. */
  host: string | undefined;
}

const BODY_METHODS: ReadonlySet<string> = new Set(['post', 'put', 'patch']);
const MAX_KEY_ID_LENGTH = 512;
/** A full DNS name and a port. */
const MAX_SENDER_HOST_LENGTH = 259;
const MAX_USER_AGENT_LENGTH = 200;
const MAX_REPORTED_HEADERS = 20;
const MAX_REPORTED_NAME_LENGTH = 64;

/** The first value of a header that may have arrived more than once. */
export function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** The bytes a `Digest` covers: the raw body when the app kept it. */
function bodyBytes(body: unknown): string | Uint8Array {
  if (typeof body === 'string' || body instanceof Uint8Array) return body;
  return body ? JSON.stringify(body) : '';
}

function normalizeHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/:(443|80)$/, '');
}

function parseUnixSeconds(value: string | undefined): number | null {
  if (!value || !/^\d{1,12}$/.test(value)) return null;
  return Number(value) * 1000;
}

function clockSkewLimit(policy: SignaturePolicy): number {
  const wanted = policy.maxClockSkewMs;
  return typeof wanted === 'number' && wanted >= 0
    ? Math.min(wanted, SIGNATURE_MAX_CLOCK_SKEW_MS)
    : SIGNATURE_MAX_CLOCK_SKEW_MS;
}

/** Everything the request lacks under `policy`; empty when it complies. */
export function findSignatureViolations(
  request: SignaturePolicyRequest,
  signature: SignatureParameters,
  policy: SignaturePolicy,
): SignatureViolation[] {
  const violations: SignatureViolation[] = [];
  const signed = new Set(signature.headers.map((name) => name.toLowerCase()));
  const skew = clockSkewLimit(policy);
  const now = Date.now();

  if (!signed.has('(request-target)')) violations.push('request-target-not-signed');

  if (!signed.has('host')) {
    violations.push('host-not-signed');
  } else if (!request.host) {
    violations.push('host-missing');
  } else if (policy.expectedHosts) {
    const host = normalizeHost(request.host);
    if (!policy.expectedHosts.some((expected) => normalizeHost(expected) === host)) {
      violations.push('host-unexpected');
    }
  }

  const signsCreated = signed.has('(created)');
  const signsExpires = signed.has('(expires)');
  const algorithm = signature.declaredAlgorithm?.toLowerCase();
  const pseudoHeadersAllowed = algorithm === undefined || algorithm === 'hs2019';
  if ((signsCreated || signsExpires) && !pseudoHeadersAllowed) {
    violations.push('pseudo-header-algorithm');
  }
  if (signsCreated) {
    const created = parseUnixSeconds(signature.created);
    if (created === null) violations.push('created-invalid');
    else if (Math.abs(now - created) > skew) violations.push('created-skew');
  }
  if (signsExpires) {
    const expires = parseUnixSeconds(signature.expires);
    if (expires === null) violations.push('expires-invalid');
    else if (now - expires > skew) violations.push('signature-expired');
  }

  if (signed.has('date')) {
    const date = firstHeaderValue(request.headers.date);
    if (!date) violations.push('date-missing');
    else {
      const parsed = Date.parse(date);
      if (Number.isNaN(parsed)) violations.push('date-invalid');
      else if (Math.abs(now - parsed) > skew) violations.push('date-skew');
    }
  } else if (!signsCreated) {
    violations.push('date-not-signed');
  }

  const bytes = bodyBytes(request.body);
  const rawBodyPresent =
    (typeof request.body === 'string' || request.body instanceof Uint8Array) && bytes.length > 0;
  if (BODY_METHODS.has(request.method.toLowerCase()) || rawBodyPresent) {
    if (!signed.has('digest')) violations.push('digest-not-signed');
    // The value the signing line is rebuilt from; one header may list several digests.
    const value = firstHeaderValue(request.headers.digest);
    if (!value) {
      violations.push('digest-missing');
    } else {
      const sha256 = value
        .split(',')
        .map((part) => part.trim())
        .find((part) => /^sha-256=/i.test(part));
      if (!sha256) violations.push('digest-unsupported-algorithm');
      else if (
        sha256.slice('sha-256='.length) !==
        crypto.createHash('sha256').update(bytes).digest('base64')
      ) {
        violations.push('digest-mismatch');
      }
    }
  }

  return violations;
}

/** `User-Agent` product tokens, forks before the project they forked. */
const USER_AGENT_SOFTWARE: ReadonlyArray<[SignatureSenderSoftware, RegExp]> = (
  [
    ['mastodon', 'mastodon'],
    ['gotosocial', 'gotosocial'],
    ['lemmy', 'lemmy'],
    ['piefed', 'piefed'],
    ['mbin', 'mbin'],
    ['akkoma', 'akkoma'],
    ['pleroma', 'pleroma'],
    ['sharkey', 'sharkey'],
    ['iceshrimp', 'iceshrimp(?:\\.net)?'],
    ['firefish', 'firefish'],
    ['misskey', 'misskey'],
    ['pixelfed', 'pixelfed'],
    ['peertube', 'peertube'],
    ['wordpress', 'wordpress'],
    ['friendica', 'friendica'],
    ['hubzilla', 'hubzilla'],
    ['birdsitelive', 'birdsitelive'],
    ['fedify', 'fedify'],
  ] as const
).map(([software, token]) => [
  software,
  // A product token (`Name/1.2`, `Name 1.2`), never a host that merely contains the name.
  new RegExp(`(?:^|[\\s(;])${token}(?:/|\\s+v?\\d)`, 'i'),
]);

function isHostOrSubdomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function classifySender(
  userAgent: string | undefined,
  senderHost: string | null,
): SignatureSenderSoftware {
  if (senderHost) {
    if (['threads.net', 'threads.com'].some((d) => isHostOrSubdomain(senderHost, d))) {
      return 'threads';
    }
    if (isHostOrSubdomain(senderHost, 'brid.gy')) return 'bridgy-fed';
  }
  if (!userAgent) return 'other';
  return USER_AGENT_SOFTWARE.find(([, pattern]) => pattern.test(userAgent))?.[0] ?? 'other';
}

/** Describe one evaluated request for {@link SignaturePolicy.onEvaluation}. */
export function describeSignatureEvaluation(input: {
  mode: SignaturePolicyMode;
  violations: SignatureViolation[];
  verified: boolean;
  reason?: string;
  request: SignaturePolicyRequest;
  signature: SignatureParameters;
}): SignatureEvaluation {
  const { mode, violations, verified, reason, request, signature } = input;
  let senderHost: string | null = null;
  try {
    senderHost = new URL(signature.keyId).host.toLowerCase() || null;
  } catch {
    senderHost = null;
  }
  const userAgent = firstHeaderValue(request.headers['user-agent'])?.slice(
    0,
    MAX_USER_AGENT_LENGTH,
  );
  return {
    mode,
    violations: [...violations],
    outcome: verified ? 'accepted' : 'rejected',
    ...(reason !== undefined && { reason }),
    method: request.method.toUpperCase(),
    keyId: signature.keyId.slice(0, MAX_KEY_ID_LENGTH),
    senderHost: senderHost?.slice(0, MAX_SENDER_HOST_LENGTH) ?? null,
    software: classifySender(userAgent, senderHost),
    ...(userAgent !== undefined && { userAgent }),
    ...(signature.declaredAlgorithm !== undefined && {
      algorithm: signature.declaredAlgorithm.slice(0, MAX_REPORTED_NAME_LENGTH),
    }),
    signedHeaders: signature.headers
      .filter(Boolean)
      .slice(0, MAX_REPORTED_HEADERS)
      .map((name) => name.slice(0, MAX_REPORTED_NAME_LENGTH).toLowerCase()),
  };
}

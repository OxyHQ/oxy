/**
 * HTTP Signatures (draft-cavage-http-signatures-12) — the PURE sign/verify
 * crypto that every Oxy app's ActivityPub federation shares.
 *
 * This is the highest-risk surface in the federation engine: the exact bytes of
 * the signing string, the covered-header list and its order, the signature
 * parameters, and the `X-Forwarded-Host` host reconstruction are what remote
 * servers (Mastodon et al.) verify against. A one-character drift silently kills
 * ALL federation, so this module is a byte-for-byte extraction of Mention's
 * proven implementation — with the ONLY behavioural knobs made explicit:
 *
 *  - **private-key custody is injected** ({@link HttpSignatureSigner}). The
 *    private key NEVER enters this package; the app supplies a `sign(keyId,
 *    signingString)` that (for Mention) calls oxy-api `POST /federation/sign`.
 *  - **`X-Forwarded-Host` trust is opt-in** ({@link VerifyHttpSignatureOptions.trustForwardedHost}).
 *    Mention runs behind a CF-proxied apex that rewrites the origin `Host`, so it
 *    passes `true`; a directly-exposed origin leaves it `false`.
 *  - **a minimum signed header set is opt-in**
 *    ({@link VerifyHttpSignatureOptions.signaturePolicy}, see `./signaturePolicy`).
 *
 * Lives in the isomorphic `.` entry (no Express / database driver): it depends only on
 * the runtime `crypto` builtin (Node / Bun) and is never invoked from browser /
 * React-Native bundles — RN consumers import only the connector TYPES, which are
 * erased at compile time.
 */

import crypto from 'node:crypto';
import {
  SIGNATURE_MAX_CLOCK_SKEW_MS,
  type SignatureParameters,
  type SignaturePolicy,
  type SignaturePolicyRequest,
  type SignatureViolation,
  describeSignatureEvaluation,
  findSignatureViolations,
  firstHeaderValue,
} from './signaturePolicy';

/** The signature algorithm parameter emitted in (and expected on) the `Signature` header. */
export const HTTP_SIGNATURE_ALGORITHM = 'rsa-sha256';

/**
 * The default content-type folded into the signing string for body-bearing
 * requests. ActivityPub delivery signs `content-type` (some servers — e.g.
 * Threads — require it), and the AP content type is always
 * `application/activity+json`.
 */
export const DEFAULT_SIGNED_CONTENT_TYPE = 'application/activity+json';

/**
 * Signs an already-composed signing string with the private key backing `keyId`
 * and returns the base64 RSA-SHA256 signature. The private key custody lives
 * behind this function — for Mention it delegates to oxy-api's
 * `POST /federation/sign` so the key never leaves Oxy.
 */
export type HttpSignatureSigner = (keyId: string, signingString: string) => Promise<string>;

/** Options controlling the signing-string composition (all optional). */
export interface SignRequestOptions {
  /**
   * The content-type value included in the signing string (and covered by the
   * signature) for body-bearing requests. Defaults to
   * {@link DEFAULT_SIGNED_CONTENT_TYPE}. The Content-Type request HEADER itself is
   * set by the deliverer's fetch, not returned here.
   */
  contentType?: string;
}

/**
 * Build the HTTP Signature header per draft-cavage-http-signatures-12 and sign it
 * via the injected {@link HttpSignatureSigner} (the private key never enters this
 * package).
 *
 * The spec-correct signing string is composed locally: `(request-target)`, host,
 * date, and — for body-bearing requests — digest and content-type. The composed
 * string is handed to `sign`, and the resulting signature is assembled into the
 * `Signature:` header.
 *
 * Returns the headers to attach to the outbound request (Host, Date, optional
 * Digest, and Signature). Content-Type is set by the deliverer's fetch.
 */
export async function signRequest(
  sign: HttpSignatureSigner,
  keyId: string,
  method: string,
  url: string,
  body?: string,
  options: SignRequestOptions = {},
): Promise<Record<string, string>> {
  const contentType = options.contentType ?? DEFAULT_SIGNED_CONTENT_TYPE;
  const parsedUrl = new URL(url);
  const date = new Date().toUTCString();
  const headers: Record<string, string> = {
    Host: parsedUrl.host,
    Date: date,
  };

  const signedHeaderNames = ['(request-target)', 'host', 'date'];
  const signingParts = [
    `(request-target): ${method.toLowerCase()} ${parsedUrl.pathname}${parsedUrl.search}`,
    `host: ${parsedUrl.host}`,
    `date: ${date}`,
  ];

  if (body) {
    const digest = crypto.createHash('sha256').update(body).digest('base64');
    headers.Digest = `SHA-256=${digest}`;
    signedHeaderNames.push('digest');
    signingParts.push(`digest: SHA-256=${digest}`);
    // Include content-type in signature (required by some servers like Threads)
    signedHeaderNames.push('content-type');
    signingParts.push(`content-type: ${contentType}`);
  }

  const signingString = signingParts.join('\n');
  const signature = await sign(keyId, signingString);

  headers.Signature = [
    `keyId="${keyId}"`,
    `algorithm="${HTTP_SIGNATURE_ALGORITHM}"`,
    `headers="${signedHeaderNames.join(' ')}"`,
    `signature="${signature}"`,
  ].join(',');

  return headers;
}

/** The parsed `Signature` header: what verification uses, plus what a policy reads. */
interface ParsedSignature extends SignatureParameters {
  algorithm: string;
  signature: string;
}

/**
 * Parse the Signature header from an incoming request. Exported for its tests;
 * not part of the package's entry points.
 */
export function parseSignatureHeader(signatureHeader: string): ParsedSignature | null {
  const params: Record<string, string> = {};
  // A name is tried only where a word starts, which keeps the scan linear in the
  // header's length. The matches are those of an unanchored scan: one from inside
  // a word would also match from its start.
  const regex = /(?<!\w)(\w+)="([^"]*)"/g;
  let match = regex.exec(signatureHeader);
  while (match !== null) {
    params[match[1]] = match[2];
    match = regex.exec(signatureHeader);
  }

  if (!params.keyId || !params.signature) return null;

  // `created` and `expires` are integers, which draft-12 sends unquoted. The
  // quoted values are blanked first so nothing inside one is read as a parameter.
  // `String`: the parameter regex above also reads a header handed over as a list.
  const unquoted = String(signatureHeader).replace(/"[^"]*"/g, '""');
  const integerParam = (name: 'created' | 'expires'): string | undefined =>
    params[name] ?? new RegExp(`(?:^|,)\\s*${name}\\s*=\\s*(\\d+)`).exec(unquoted)?.[1];

  return {
    keyId: params.keyId,
    algorithm: params.algorithm || HTTP_SIGNATURE_ALGORITHM,
    declaredAlgorithm: params.algorithm || undefined,
    headers: (params.headers || 'date').split(' '),
    signature: params.signature,
    created: integerParam('created'),
    expires: integerParam('expires'),
  };
}

/** An inbound request reduced to what signature verification needs. */
export interface VerifyHttpRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

/** The verdict of {@link verifyHttpSignature}. */
export interface VerifyHttpResult {
  verified: boolean;
  actorUri?: string;
  reason?: string;
  /**
   * What the request lacks under {@link VerifyHttpSignatureOptions.signaturePolicy};
   * present exactly when a policy was given and the signature header parsed.
   */
  violations?: SignatureViolation[];
}

/** How {@link FetchPublicKey} is asked for a key. */
export interface FetchPublicKeyOptions {
  /**
   * Fetch the key from the actor that owns it rather than from any copy kept
   * locally. {@link verifyHttpSignature} asks this once when the key it was
   * given does not verify: an actor that rotated its key signs with one a
   * stored copy has never seen. `null` means nothing newer could be had.
   */
  refresh?: boolean;
}

/**
 * Resolve a `keyId` to its public key PEM and the actor URI that owns it, or
 * `null` when the key cannot be fetched (a failed fetch fails verification).
 */
export type FetchPublicKey = (
  keyId: string,
  options?: FetchPublicKeyOptions,
) => Promise<{ publicKeyPem: string; actorUri: string } | null>;

/** Options controlling inbound signature verification. */
export interface VerifyHttpSignatureOptions {
  /**
   * When `true`, reconstruct the signed `host` line from `X-Forwarded-Host`
   * (first comma token) instead of `Host` when the header is present.
   *
   * Load-bearing for an edge-proxied apex: when a CDN/edge rewrites the origin
   * `Host` (e.g. `mention.earth` → `api.mention.earth`) and forwards the ORIGINAL
   * signed host in `X-Forwarded-Host`, the verifier must rebuild the `host`
   * signing line from it or the reconstructed string never matches what the
   * sender signed. A proxy chain may append a comma-separated list whose FIRST
   * token is the client-facing host. This grants a forger nothing: the signature
   * cryptographically binds whatever host value the sender signed, so a bogus
   * `X-Forwarded-Host` simply fails verification. Falls back to `host` when the
   * header is absent (direct delivery). Defaults to `false` (trust only `Host`).
   */
  trustForwardedHost?: boolean;
  /**
   * The minimum a signature must cover. Omitted, nothing is evaluated or
   * required beyond verification itself. Its mode defaults to `report`, which
   * changes no verdict.
   */
  signaturePolicy?: SignaturePolicy;
  /**
   * Optional sink for non-fatal diagnostics (key-fetch failure, verify
   * exception). No-op when omitted. Kept out of the return value so verdicts
   * stay data-only.
   */
  onDebug?: (message: string, detail?: unknown) => void;
}

/**
 * Verify the HTTP signature on an incoming request.
 * Returns the actor URI (key owner) if valid, null otherwise.
 */
export async function verifyHttpSignature(
  req: VerifyHttpRequest,
  fetchPublicKey: FetchPublicKey,
  options: VerifyHttpSignatureOptions = {},
): Promise<VerifyHttpResult> {
  const signatureHeader = req.headers.signature as string | undefined;
  if (!signatureHeader) return { verified: false, reason: 'missing-signature' };

  const parsed = parseSignatureHeader(signatureHeader);
  if (!parsed) return { verified: false, reason: 'invalid-signature-header' };

  const lowerHeaders = Object.fromEntries(
    Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v]),
  );

  const policy = options.signaturePolicy;
  if (!policy) {
    return verifyParsedSignature(req, parsed, lowerHeaders, fetchPublicKey, options, false);
  }

  const mode = policy.mode ?? 'report';
  const policyRequest: SignaturePolicyRequest = {
    method: req.method,
    headers: lowerHeaders,
    body: req.body,
    host: signedHost(lowerHeaders, options.trustForwardedHost),
  };
  let violations: SignatureViolation[] = [];
  try {
    violations = findSignatureViolations(policyRequest, parsed, policy);
  } catch (err) {
    // `report` changes no verdict, so it cannot fail a request it only observes.
    if (mode === 'enforce') throw err;
    options.onDebug?.('HTTP signature policy evaluation failed:', err);
  }

  // Refused before the key is fetched: a request that cannot be accepted costs
  // no lookup toward its sender.
  const enforced = mode === 'enforce';
  const result: VerifyHttpResult =
    enforced && violations.length > 0
      ? { verified: false, reason: 'signature-policy' }
      : await verifyParsedSignature(req, parsed, lowerHeaders, fetchPublicKey, options, enforced);

  const sinkFailed = (err: unknown): void =>
    options.onDebug?.('HTTP signature evaluation sink failed:', err);
  try {
    const recorded: unknown = policy.onEvaluation?.(
      describeSignatureEvaluation({
        mode,
        violations,
        verified: result.verified,
        reason: result.reason,
        request: policyRequest,
        signature: parsed,
      }),
    );
    // An async sink is not awaited, and its rejection must not go unhandled.
    Promise.resolve(recorded).catch(sinkFailed);
  } catch (err) {
    sinkFailed(err);
  }

  return { ...result, violations };
}

/**
 * The value the `host` signing line is rebuilt from: `x-forwarded-host` when the
 * caller trusts it (an edge that rewrites the origin Host forwards the ORIGINAL
 * signed host here; a proxy chain's FIRST comma token is the client-facing
 * host), else `host` (direct delivery). See
 * {@link VerifyHttpSignatureOptions.trustForwardedHost}.
 */
function signedHost(
  lowerHeaders: Record<string, string | string[] | undefined>,
  trustForwardedHost: boolean | undefined,
): string | undefined {
  if (trustForwardedHost) {
    const forwarded = firstHeaderValue(lowerHeaders['x-forwarded-host']);
    const firstToken = forwarded?.split(',')[0]?.trim();
    if (firstToken) return firstToken;
  }
  return firstHeaderValue(lowerHeaders.host);
}

/** The cryptographic verification of a parsed signature. */
async function verifyParsedSignature(
  req: VerifyHttpRequest,
  parsed: ParsedSignature,
  lowerHeaders: Record<string, string | string[] | undefined>,
  fetchPublicKey: FetchPublicKey,
  options: VerifyHttpSignatureOptions,
  // `(created)` / `(expires)` are rebuilt from their parameters only under
  // `enforce`, which bounds them in time; otherwise they verify as before. Taken
  // from the caller, so one request is judged under one mode.
  pseudoHeaders: boolean,
): Promise<VerifyHttpResult> {
  const keyData = await fetchPublicKey(parsed.keyId);
  if (!keyData) {
    options.onDebug?.(`Failed to fetch public key for keyId: ${parsed.keyId}`);
    return { verified: false, reason: 'key-fetch-failed' };
  }

  // Enforce Date skew (+/- 10 minutes) if present
  const dateHeader = lowerHeaders.date;
  if (dateHeader) {
    const dateVal = Array.isArray(dateHeader) ? dateHeader[0] : dateHeader;
    const parsedDate = Date.parse(dateVal || '');
    if (!Number.isNaN(parsedDate)) {
      const skew = Math.abs(Date.now() - parsedDate);
      if (skew > SIGNATURE_MAX_CLOCK_SKEW_MS) {
        return { verified: false, reason: 'date-skew' };
      }
    }
  }

  // If Digest header is required in signature but missing/invalid, fail early
  if (parsed.headers.includes('digest')) {
    const digestHeader = lowerHeaders.digest;
    const bodyString =
      typeof req.body === 'string' ? req.body : req.body ? JSON.stringify(req.body) : '';
    if (!digestHeader) {
      return { verified: false, reason: 'missing-digest' };
    }
    const expectedDigest = `SHA-256=${crypto.createHash('sha256').update(bodyString).digest('base64')}`;
    const digestVal = Array.isArray(digestHeader) ? digestHeader[0] : digestHeader;
    if (digestVal !== expectedDigest) {
      return { verified: false, reason: 'digest-mismatch' };
    }
  }

  const signingParts = parsed.headers.map((header) => {
    const name = header.toLowerCase();
    if (name === '(request-target)') {
      return `(request-target): ${req.method.toLowerCase()} ${req.path}`;
    }
    if (pseudoHeaders && name === '(created)') return `(created): ${parsed.created}`;
    if (pseudoHeaders && name === '(expires)') return `(expires): ${parsed.expires}`;
    if (name === 'host') {
      return `host: ${signedHost(lowerHeaders, options.trustForwardedHost)}`;
    }
    return `${name}: ${firstHeaderValue(lowerHeaders[name])}`;
  });

  const signingString = signingParts.join('\n');
  /** `true` when `publicKeyPem` verifies the signature, otherwise why it does not. */
  const check = (publicKeyPem: string): true | string => {
    const verifier = crypto.createVerify('sha256');
    verifier.update(signingString);
    verifier.end();
    try {
      return verifier.verify(publicKeyPem, parsed.signature, 'base64') || 'verify-failed';
    } catch (err) {
      options.onDebug?.('HTTP signature verification failed:', err);
      return err instanceof Error ? err.message : 'verify-exception';
    }
  };

  const verdict = check(keyData.publicKeyPem);
  if (verdict === true) return { verified: true, actorUri: keyData.actorUri };

  // The key may only be out of date: an actor that rotates its key keeps the
  // keyId and signs with the new one. Ask the owner once before rejecting.
  const fresh = await fetchPublicKey(parsed.keyId, { refresh: true });
  if (!fresh || fresh.publicKeyPem === keyData.publicKeyPem) {
    return { verified: false, reason: verdict };
  }
  const freshVerdict = check(fresh.publicKeyPem);
  return freshVerdict === true
    ? { verified: true, actorUri: fresh.actorUri }
    : { verified: false, reason: freshVerdict };
}

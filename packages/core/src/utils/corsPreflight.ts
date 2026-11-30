/**
 * Whether a browser has to send a CORS preflight (`OPTIONS`) before this
 * cross-origin request goes out, per the Fetch standard's CORS-safelisted
 * methods and request headers.
 *
 * The SDK uses it for one invariant: its anonymous telemetry headers
 * (`X-Oxy-Activity-Id`, `X-Oxy-Edge-Region`) ride only on requests that are
 * preflighted anyway, so they never turn a request that would go straight out
 * into one that first waits a round trip for an `OPTIONS`. A browser caches a
 * preflight per URL, so without this every distinct anonymous read (a post's
 * replies, a profile, a public app record) paid a round trip of its own.
 *
 * Deliberately conservative: a header it does not recognise as safelisted
 * counts as needing a preflight, which only means the telemetry headers ride
 * along exactly as they always did. Value-level rules (for example `Accept`'s
 * 128-byte limit) are not modelled; a misjudgement in that direction drops two
 * advisory headers from one request and nothing else.
 *
 * The rule is the request policy's (`bloom/Sources/OxyCore/RequestPolicy.bloom`), the same
 * on every platform.
 */
import { requiresCorsPreflight as policyRequiresCorsPreflight } from '../bloom/Sources/OxyCore/RequestPolicy';

export function requiresCorsPreflight(
  method: string,
  headers: Iterable<readonly [string, string]>,
): boolean {
  return policyRequiresCorsPreflight(method, Array.from(headers));
}

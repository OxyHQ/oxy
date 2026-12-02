/**
 * Pure predicate: is this application part of the platform-trusted set?
 *
 * "Trusted" means a first-party / internal / system / official application whose
 * trust fields are staff-controlled (`type`, `isOfficial`, `isInternal` are
 * never settable via the Console / member RBAC path — see `requireStaff`).
 * Ordinary self-service `third_party` applications are NOT trusted even while
 * `status: 'active'`, so `status` is not an input: `active` alone is never a
 * trust boundary.
 *
 * This is the only implementation. Servers import it from `@oxy.so/contracts`;
 * clients import it from `@oxy.so/contracts/client`. It does not decide PKCE,
 * exact redirect URIs, or bundle / origin recognition — those stay mandatory
 * on their own checks.
 *
 * Trust-gated decisions that must agree:
 *  - Trusted/third-party CORS + device-first bootstrap origin derivation
 *    (`config/dynamicOriginRegistry.ts`).
 *  - OAuth consent auto-approve (trusted apps skip the consent screen entirely).
 *  - Service-credential creation + service-token minting — bearer credentials
 *    for Oxy-to-Oxy/internal routes.
 *  - Official branding on device and Commons consent, and Console scope
 *    presentation.
 */
export function isTrustedApplication(app: {
  isOfficial?: boolean | null;
  isInternal?: boolean | null;
  type?: string | null;
}): boolean {
  return Boolean(
    app.isOfficial ||
      app.isInternal ||
      app.type === 'first_party' ||
      app.type === 'internal' ||
      app.type === 'system',
  );
}

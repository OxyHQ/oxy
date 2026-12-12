/**
 * Platform capability vocabulary for `Application.capabilities`.
 *
 * Capabilities are STAFF-CONTROLLED, opaque platform flags: the Console /
 * member-RBAC update path silently drops them for non-staff callers (see
 * `middleware/requireStaff.ts` and `routes/applications.ts`), so a self-service
 * third-party app can never grant itself one. That makes the capability list the
 * REGISTRY-BASED answer to "which registered application may act as X" — the
 * same shape of authority as `isTrustedApplication()`. Never gate a platform
 * behaviour on a hardcoded client id, bundle id or application name.
 *
 * Intentionally dependency-free (no database) so it is trivially unit-testable
 * and importable without loading the schema.
 */

export const APPLICATION_CAPABILITIES = [
  /**
   * The application is an IDENTITY-APPROVAL surface: a vault that holds the
   * user's local identity key and can review and cryptographically sign an
   * authorization request (today: Commons by Oxy). Push delivery of a pending
   * sign-in request targets ONLY installs registered by an application carrying
   * this capability.
   */
  'identity:approval',
  /** The application may coordinate delegated agents and request capability tickets. */
  'agency:coordinate',
  /** The trusted Kaana data plane may report exact-generation BYOK verdicts. */
  'kaana:provider-credential-validation',
  /**
   * The application's webhook handler understands `profile.updated` account
   * events (it verifies with `accountEvents.verifyEvent`, or acknowledges an event
   * it does not know). Without it Oxy records no `profile.updated` event for the
   * application, so a handler deployed before the event existed is never sent one.
   */
  'profile:events',
] as const;

export type BuiltInApplicationCapability = (typeof APPLICATION_CAPABILITIES)[number];
export type CatalogApplicationCapability = `catalog:${string}`;
export type OrganizationImportApplicationCapability = `organizations:import:${string}`;
export type ApplicationCapability =
  | BuiltInApplicationCapability
  | CatalogApplicationCapability
  | OrganizationImportApplicationCapability;

/** See the vocabulary entry above. */
export const IDENTITY_APPROVAL_CAPABILITY: ApplicationCapability = 'identity:approval';
export const AGENCY_COORDINATE_CAPABILITY: ApplicationCapability = 'agency:coordinate';
export const PROFILE_EVENTS_APPLICATION_CAPABILITY: ApplicationCapability = 'profile:events';
export const KAANA_PROVIDER_CREDENTIAL_VALIDATOR_CAPABILITY: ApplicationCapability =
  'kaana:provider-credential-validation';

/**
 * Bind one first-party application to the capability catalog namespace it owns.
 *
 * Catalog namespaces are dynamic by design, unlike the platform-wide flags in
 * `APPLICATION_CAPABILITIES`. Keeping construction here prevents ad-hoc string
 * interpolation from authorizing an empty, mixed-case, or malformed app id.
 */
export function catalogApplicationCapability(appId: string): CatalogApplicationCapability {
  if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(appId)) {
    throw new Error(
      'Catalog app id must be lowercase alphanumeric with optional dashes or underscores',
    );
  }
  return `catalog:${appId}`;
}

/**
 * Bind one application to the organization-import namespace it may write
 * (docs/identity/organization-directory.md). Paired with the
 * `organizations:import` scope on the importing workload; the route checks
 * both.
 */
export function organizationImportApplicationCapability(
  namespace: string,
): OrganizationImportApplicationCapability {
  if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(namespace)) {
    throw new Error(
      'Organization import namespace must be lowercase alphanumeric with optional dashes or underscores',
    );
  }
  return `organizations:import:${namespace}`;
}

/**
 * Predicate: does this application carry `capability`?
 *
 * Accepts a bare shape (not a full row) so callers can pass partial query
 * results. A missing / non-array `capabilities` reads as "no capabilities" —
 * fails closed.
 */
export function hasApplicationCapability(
  application: { capabilities?: string[] | null },
  capability: ApplicationCapability,
): boolean {
  return Array.isArray(application.capabilities) && application.capabilities.includes(capability);
}

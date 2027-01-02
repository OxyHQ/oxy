/**
 * The decisions in `seedOxyApplicationsSpecs.ts` are AUTHORITY, not configuration
 * — this suite is what stops them being a comment.
 *
 * Two of them are load-bearing for issue #972 workstream 14 and neither fails
 * loudly if it regresses:
 *
 *  - Alia's application `type` keeps the agent runtime in the internal rollout
 *    tier, while the catalogue must grant `platform_internal` to both internal
 *    and staff-controlled first-party products.
 *  - Alia's scope set decides what it may do to the platform. A scope added
 *    "while we're here" is authority nobody re-examines, and two of the family
 *    are staff-gated precisely because holding them lets one tenant repoint
 *    traffic that is not its own.
 *
 * So the assertions below run the real chain — spec → `computeSeedApplicationPlan`
 * → `resolveCatalogueViewer` — rather than restating the constants. A test that
 * only read `SEED_APPS.find(...).type === 'internal'` would pass just as happily
 * if `resolveCatalogueViewer` stopped reading the staff-controlled tier tomorrow.
 */

import {
  resolveCatalogueViewer,
  type CatalogueApplicationPrincipal,
} from '../../services/inferenceCatalogue.service';
import {
  AGENCY_COORDINATE_CAPABILITY,
  APPLICATION_CAPABILITIES,
  catalogApplicationCapability,
  PROFILE_EVENTS_APPLICATION_CAPABILITY,
} from '../../utils/applicationCapabilities';
import {
  APPLICATION_SCOPES,
  isPrivilegedScope,
  isApplicationFileScope,
  isPrivilegedScopeForApplicationType,
  isValidApplicationScope,
  type ApplicationScope,
} from '../../utils/applicationScopes';
import { isTrustedApplication } from '@oxy.so/contracts';
import {
  DELEGATION_PURPOSE_MAX_LENGTH,
  declaredDelegation,
  isPlatformReceiver,
  type DelegatingApplication,
} from '../../utils/firstPartyDelegation';
import { commerceDeclarationProblems } from '../../utils/firstPartyCommerce';
import { isAccountRole } from '../../utils/accountRoles';
import {
  GITHUB_REPOSITORY_PATTERN,
  GITHUB_WORKFLOW_PATTERN,
} from '../../db/schema/githubTrustedPublishers';
import {
  APPLICATION_PERMISSION_DESCRIPTION_MAX_LENGTH,
  APPLICATION_PERMISSIONS_MAX_DECLARED,
  isApplicationPermissionKey,
  OXYOS_DESKTOP_ENTRY_ID_PATTERN,
} from '@oxy.so/contracts';
import { CLARITY_INFERENCE_CONSUMER_APPLICATION_ID } from '../../config/inferenceEconomicPolicy';
import { INTERNAL_COST_CENTERS } from '../internalCostCenterSpecs';
import { computeSeedApplicationPlan } from '../seedOxyApplicationsPlan';
import {
  OXY_CENTRAL_BILLING_APPLICATION_ID,
  OXY_CENTRAL_BILLING_SPEC,
  OXY_PROFILE_REGISTRAR_APPLICATION_ID,
  OXY_PROFILE_REGISTRAR_SPEC,
  requiresPublicSeedCredential,
  ALIA_APPLICATION_SCOPES,
  ALIA_APPLICATION_ID,
  ALIA_OWNER_ACCOUNT_USERNAME,
  ASTRO_APPLICATION_ID,
  DROPSEA_APPLICATION_ID,
  GEMIES_APPLICATION_ID,
  CLARITY_APPLICATION_ID,
  CLARITY_BACKEND_APPLICATION_ID,
  HOMIIO_APPLICATION_ID,
  INBOX_APPLICATION_ID,
  KAANA_APPLICATION_ID,
  MENTION_APPLICATION_ID,
  NILO_APPLICATION_ID,
  GOWAY_APPLICATION_ID,
  MEDIA_WORKER_APPLICATION_ID,
  PEABLE_APPLICATION_ID,
  SEED_APPS,
  OTA_PUBLISH_WORKFLOW,
  otaPublisher,
  seedApplicationLookupIdentity,
  type SeedAppSpec,
} from '../seedOxyApplicationsSpecs';

const PLATFORM_OWNER_ID = 'platform-owner-account';

function specNamed(name: string): SeedAppSpec {
  const spec = SEED_APPS.find((candidate) => candidate.name === name);
  if (spec === undefined) {
    throw new Error(`No seed spec named "${name}" — the fixture, not the code, is wrong.`);
  }
  return spec;
}

/**
 * The application row a fresh seed of `spec` would insert, projected onto the
 * two fields the catalogue audience reads.
 *
 * Goes through the REAL planner, so `isInternal` is derived exactly as the seed
 * derives it rather than restated here — the seed declares `type` and nothing
 * else, and a planner that stopped deriving the flag would fail this suite.
 */
function seededPrincipal(spec: SeedAppSpec): CatalogueApplicationPrincipal {
  const { desired } = computeSeedApplicationPlan(null, {
    description: spec.description,
    websiteUrl: spec.websiteUrl,
    type: spec.type,
    ownerAccountId: PLATFORM_OWNER_ID,
    redirectUris: spec.redirectUris,
    scopes: spec.scopes ?? (['user:read'] as ApplicationScope[]),
    capabilities: spec.capabilities ?? [],
  });
  return { type: desired.type, isInternal: desired.isInternal };
}

describe('the canonical official-application registry', () => {
  it('declares each web origin once, as an exact https origin, and Mention’s own', () => {
    // A web app proves itself by its Origin (ADR 0045); an app that declares none
    // is refused on every assertion, and an origin names exactly one application.
    const origins = SEED_APPS.flatMap((spec) => spec.webOrigins ?? []);
    expect(new Set(origins).size).toBe(origins.length);
    for (const origin of origins) expect(origin).toMatch(/^https:\/\/[^/?#@]+$/);
    expect(specNamed('Mention').webOrigins).toEqual([
      'https://mention.earth',
      'https://mention.org',
    ]);
    // mention.earth stays registered forever: it also authorises Mention's federation signing.
    expect(specNamed('Mention').redirectUris).toEqual([
      'https://mention.earth',
      'https://mention.org',
    ]);
    // The retired beta host is removed from the stored application by the seed.
    expect(specNamed('Mention').retiredRedirectUris).toEqual(['https://beta.mention.org']);
  });

  it('pins the Oxy profile registrar with no OAuth public client or workload authority', () => {
    expect(OXY_PROFILE_REGISTRAR_SPEC).toMatchObject({
      id: OXY_PROFILE_REGISTRAR_APPLICATION_ID,
      type: 'internal',
      redirectUris: [],
      scopes: ['catalogs:write'],
      capabilities: [catalogApplicationCapability('oxy')],
      publicClient: false,
    });
    expect(requiresPublicSeedCredential(OXY_PROFILE_REGISTRAR_SPEC)).toBe(false);
    // Machine identities never acquire public sign-in credentials.
    const machineOnly = [
      OXY_CENTRAL_BILLING_SPEC,
      OXY_PROFILE_REGISTRAR_SPEC,
      specNamed('Clarity Backend'),
    ];
    expect(SEED_APPS.filter((spec) => !requiresPublicSeedCredential(spec))).toEqual(machineOnly);
    expect(
      SEED_APPS.filter((spec) => !machineOnly.includes(spec)).every(requiresPublicSeedCredential),
    ).toBe(true);
    expect(seedApplicationLookupIdentity(OXY_PROFILE_REGISTRAR_SPEC, PLATFORM_OWNER_ID)).toEqual({
      kind: 'id',
      id: OXY_PROFILE_REGISTRAR_APPLICATION_ID,
    });
  });

  it('keeps central billing separate from Inbox without sign-in or external grants', () => {
    expect(OXY_CENTRAL_BILLING_SPEC).toMatchObject({
      id: OXY_CENTRAL_BILLING_APPLICATION_ID,
      type: 'internal',
      redirectUris: [],
      scopes: [],
      publicClient: false,
    });
    expect(OXY_CENTRAL_BILLING_SPEC.name).toBe('Oxy');
    expect(OXY_CENTRAL_BILLING_APPLICATION_ID).not.toBe(specNamed('Inbosh').id);
    expect(seedApplicationLookupIdentity(OXY_CENTRAL_BILLING_SPEC, PLATFORM_OWNER_ID)).toEqual({
      kind: 'id',
      id: OXY_CENTRAL_BILLING_APPLICATION_ID,
    });
    expect(requiresPublicSeedCredential(OXY_CENTRAL_BILLING_SPEC)).toBe(false);
  });

  it("pins Clarity's client by id under the clarity project, beside its backend", () => {
    expect(specNamed('Clarity')).toMatchObject({
      id: CLARITY_APPLICATION_ID,
      type: 'first_party',
      scopes: ['user:read'],
      ownerAccountUsername: 'clarity',
    });
    expect(requiresPublicSeedCredential(specNamed('Clarity'))).toBe(true);
    expect(specNamed('Clarity Backend').webhookUrl).toBe(
      'https://api.clarity.surf/webhooks/oxy/account-events',
    );
    // The backend is the `clarity-kaana` metered consumer: one id, everywhere.
    expect(CLARITY_BACKEND_APPLICATION_ID).toBe(CLARITY_INFERENCE_CONSUMER_APPLICATION_ID);
    expect(seedApplicationLookupIdentity(specNamed('Clarity'), PLATFORM_OWNER_ID)).toEqual({
      kind: 'id',
      id: CLARITY_APPLICATION_ID,
    });
  });

  it('plans GoWay as a pinned public sign-in application whose only service authority is its file references', () => {
    const spec = specNamed('GoWay');
    expect(seedApplicationLookupIdentity(spec, PLATFORM_OWNER_ID)).toEqual({
      kind: 'id',
      id: GOWAY_APPLICATION_ID,
    });
    expect(SEED_APPS.filter((entry) => entry.id === GOWAY_APPLICATION_ID)).toHaveLength(1);
    expect(GOWAY_APPLICATION_ID).toMatch(/^[a-f0-9]{24}$/);
    expect(requiresPublicSeedCredential(spec)).toBe(true);
    const target = {
      description: spec.description,
      websiteUrl: spec.websiteUrl,
      type: spec.type,
      ownerAccountId: PLATFORM_OWNER_ID,
      redirectUris: spec.redirectUris,
      scopes: spec.scopes ?? [],
      capabilities: spec.capabilities ?? [],
    };
    const plan = computeSeedApplicationPlan(null, target);
    expect(plan.creates).toBe(true);
    expect(plan.desired).toMatchObject({
      ownerAccountId: PLATFORM_OWNER_ID,
      websiteUrl: 'https://goway.to',
      redirectUris: ['https://goway.to'],
      type: 'first_party',
      isOfficial: true,
      isInternal: false,
      // ADR 0043 D12: claim withdrawal is GoWay's own reference removal.
      scopes: ['user:read', 'files:references:write'],
      capabilities: [],
    });
    expect(spec.ownerAccountUsername).toBeUndefined();
    expect(spec.legacyNames).toBeUndefined();
    expect(computeSeedApplicationPlan(plan.desired, target).changes).toEqual([]);
  });

  it('registers Nilo by exact identity: inference, linked-file reads, the notes and Nilo catalogs and invitation email', () => {
    const nilo = specNamed('Nilo');
    expect(nilo).toMatchObject({
      id: NILO_APPLICATION_ID,
      websiteUrl: 'https://nilo.so',
      redirectUris: ['https://nilo.so'],
      type: 'first_party',
      scopes: [
        'user:read',
        'inference:invoke',
        'files:linked:read',
        'catalogs:write',
        'capabilities:read',
        'capability-audit:write',
        'capability-events:publish',
        'files:references:write',
        'invitations:email',
      ],
    });
    expect(SEED_APPS.filter((spec) => spec.id === NILO_APPLICATION_ID)).toHaveLength(1);
    expect(NILO_APPLICATION_ID).toMatch(/^[a-f0-9]{24}$/);
    expect(seedApplicationLookupIdentity(nilo, PLATFORM_OWNER_ID)).toEqual({
      kind: 'id',
      id: NILO_APPLICATION_ID,
    });
    expect(seededPrincipal(nilo)).toEqual({ type: 'first_party', isInternal: false });
    expect(nilo.capabilities).toEqual(['catalog:noted', 'catalog:nilo']);
  });

  it('registers Astro by exact identity as a native public sign-in client with no authority beyond the session', () => {
    const astro = specNamed('Astro');
    expect(astro).toMatchObject({
      id: ASTRO_APPLICATION_ID,
      websiteUrl: 'https://astro.oxy.so',
      redirectUris: [],
      type: 'first_party',
      scopes: ['user:read'],
    });
    expect(astro.webOrigins).toBeUndefined();
    expect(astro.capabilities).toBeUndefined();
    expect(requiresPublicSeedCredential(astro)).toBe(true);
    expect(SEED_APPS.filter((spec) => spec.id === ASTRO_APPLICATION_ID)).toHaveLength(1);
    expect(ASTRO_APPLICATION_ID).toMatch(/^[a-f0-9]{24}$/);
    expect(seedApplicationLookupIdentity(astro, PLATFORM_OWNER_ID)).toEqual({
      kind: 'id',
      id: ASTRO_APPLICATION_ID,
    });
    expect(seededPrincipal(astro)).toEqual({ type: 'first_party', isInternal: false });
  });

  it('registers Dropsea by exact identity as a web sign-in client at dropsea.net with no authority beyond the session', () => {
    const dropsea = specNamed('Dropsea');
    expect(dropsea).toMatchObject({
      id: DROPSEA_APPLICATION_ID,
      websiteUrl: 'https://dropsea.net',
      webOrigins: ['https://dropsea.net'],
      redirectUris: ['https://dropsea.net'],
      type: 'first_party',
      scopes: ['user:read'],
    });
    expect(dropsea.capabilities).toBeUndefined();
    expect(dropsea.legacyNames).toBeUndefined();
    expect(requiresPublicSeedCredential(dropsea)).toBe(true);
    expect(SEED_APPS.filter((spec) => spec.id === DROPSEA_APPLICATION_ID)).toHaveLength(1);
    expect(DROPSEA_APPLICATION_ID).toMatch(/^[a-f0-9]{24}$/);
    expect(seedApplicationLookupIdentity(dropsea, PLATFORM_OWNER_ID)).toEqual({
      kind: 'id',
      id: DROPSEA_APPLICATION_ID,
    });
    expect(seededPrincipal(dropsea)).toEqual({ type: 'first_party', isInternal: false });
  });

  it('registers Gemies by exact identity beside Alia, with Alia’s scopes and no coordinator capability yet (Gemies ADR 0034)', () => {
    const gemies = specNamed('Gemies');
    expect(gemies).toMatchObject({
      id: GEMIES_APPLICATION_ID,
      websiteUrl: 'https://gemies.ai',
      webOrigins: ['https://gemies.ai', 'https://beta.gemies.ai'],
      redirectUris: ['https://gemies.ai', 'https://beta.gemies.ai'],
      type: 'internal',
      ownerAccountUsername: ALIA_OWNER_ACCOUNT_USERNAME,
      operatorPermissions: [
        {
          key: 'support.operate',
          description: 'Answer and manage customer support tickets',
          heldBy: ['owner', 'admin'],
        },
      ],
    });
    // The backend still asks Oxy as the application registered as Alia.
    expect(specNamed('Alia').operatorPermissions).toEqual(gemies.operatorPermissions);
    // The same backend, renamed: exactly Alia's argued scope set, no more.
    expect(gemies.scopes).toEqual([...ALIA_APPLICATION_SCOPES]);
    // Moving the ADR 0018 coordinator capability is the cut-over's decision,
    // not this registration's: Alia keeps it, Gemies does not hold it yet.
    expect(gemies.capabilities).toBeUndefined();
    // The Gemies app's own OTA updates, from its own repository (ADR 0057).
    expect(gemies.trustedPublishers).toEqual([otaPublisher('OxyHQ/Gemies', '1455023899')]);
    expect(gemies.legacyNames).toBeUndefined();
    expect(requiresPublicSeedCredential(gemies)).toBe(true);
    expect(SEED_APPS.filter((spec) => spec.id === GEMIES_APPLICATION_ID)).toHaveLength(1);
    expect(GEMIES_APPLICATION_ID).toMatch(/^[a-f0-9]{24}$/);
    expect(GEMIES_APPLICATION_ID).not.toBe(ALIA_APPLICATION_ID);
    expect(seedApplicationLookupIdentity(gemies, PLATFORM_OWNER_ID)).toEqual({
      kind: 'id',
      id: GEMIES_APPLICATION_ID,
    });
    expect(seededPrincipal(gemies)).toEqual(seededPrincipal(specNamed('Alia')));
    // Adding Gemies takes nothing from Alia.
    expect(specNamed('Alia')).toMatchObject({
      id: ALIA_APPLICATION_ID,
      webOrigins: ['https://alia.onl'],
      capabilities: [AGENCY_COORDINATE_CAPABILITY],
    });
  });

  it('pins a separate media worker with no sign-in redirects or write grants', () => {
    const worker = specNamed('Oxy Media Worker');
    expect(worker).toMatchObject({
      id: MEDIA_WORKER_APPLICATION_ID,
      type: 'internal',
      redirectUris: [],
      scopes: ['user:read'],
    });
    expect(SEED_APPS.filter((spec) => spec.id === MEDIA_WORKER_APPLICATION_ID)).toHaveLength(1);
    expect(worker.capabilities ?? []).toEqual([]);
    expect(seedApplicationLookupIdentity(worker, PLATFORM_OWNER_ID)).toEqual({
      kind: 'id',
      id: MEDIA_WORKER_APPLICATION_ID,
    });
    expect(seededPrincipal(worker)).toEqual({ type: 'internal', isInternal: true });
  });

  describe('Kaana has one exact machine identity', () => {
    it('pins the opaque id, origin, narrow scope and validator capability', () => {
      const kaana = specNamed('Kaana');
      expect(kaana).toMatchObject({
        id: KAANA_APPLICATION_ID,
        websiteUrl: 'https://kaana.ai',
        type: 'internal',
        redirectUris: [],
        scopes: ['inference:byok:validate'],
        capabilities: ['kaana:provider-credential-validation'],
      });
      expect(KAANA_APPLICATION_ID).toMatch(/^[a-f0-9]{24}$/);
    });

    it('does not infer Kaana from display-name order', () => {
      const matches = SEED_APPS.filter((spec) => spec.id === KAANA_APPLICATION_ID);
      expect(matches).toHaveLength(1);
      expect(matches[0]?.name).toBe('Kaana');
    });
  });

  describe('Homiio is reconciled by its deployed opaque identity', () => {
    it('pins the exact id and the narrow scopes its service credential needs', () => {
      expect(specNamed('Homiio')).toMatchObject({
        id: HOMIIO_APPLICATION_ID,
        scopes: [
          'user:read',
          'ethos:write',
          'organizations:import',
          'catalogs:write',
          'capabilities:read',
          'capability-audit:write',
          'files:read',
          'files:app:write',
          'files:app:delete',
          'files:references:write',
          'files:user-media:write',
          'files:linked:read',
        ],
        capabilities: ['catalog:homiio', 'organizations:import:homiio'],
      });
      expect(HOMIIO_APPLICATION_ID).toMatch(/^[a-f0-9]{24}$/);
    });

    it('holds no inference or acting-as authority: Sindi is an ordinary Alia agent (ADR 0042)', () => {
      expect(specNamed('Homiio').scopes).not.toContain('inference:invoke');
      expect(specNamed('Homiio').scopes).not.toContain('acting-as:offline');
    });

    it('drives the production seed lookup by id, never by the Homiio display name', () => {
      const homiio = specNamed('Homiio');
      expect(seedApplicationLookupIdentity(homiio, PLATFORM_OWNER_ID)).toEqual({
        kind: 'id',
        id: HOMIIO_APPLICATION_ID,
      });
      expect(SEED_APPS.filter((spec) => spec.id === HOMIIO_APPLICATION_ID)).toEqual([homiio]);
    });

    it('pins only the exact web and PKCE-bound native consent redirects', () => {
      const redirectUris = specNamed('Homiio').redirectUris;
      expect(redirectUris).toEqual(['https://homiio.com', 'homiio://oauth/consent']);
      expect(redirectUris.every((uri) => uri === uri.trim())).toBe(true);
      expect(redirectUris.some((uri) => /\s|\*/.test(uri))).toBe(false);
      expect(redirectUris.map((uri) => new URL(uri).protocol)).toEqual(['https:', 'homiio:']);
    });
  });

  describe('Alia keeps its internal tier while catalogue routes are platform-wide', () => {
    it('pins the exact active production application primary key', () => {
      const alia = specNamed('Alia');
      expect(alia.id).toBe(ALIA_APPLICATION_ID);
      expect(ALIA_APPLICATION_ID).toBe('6a2f851751b784a86fd0e934');
      expect(seedApplicationLookupIdentity(alia, PLATFORM_OWNER_ID)).toEqual({
        kind: 'id',
        id: ALIA_APPLICATION_ID,
      });
    });

    it('is registered as an application the catalogue treats as internal', () => {
      const viewer = resolveCatalogueViewer(seededPrincipal(specNamed('Alia')));
      expect(viewer.scopes).toContain('platform_internal');
      expect(viewer.label).toBe('internal');
    });

    it('gets there through `type` alone — the seed declares no `isInternal`', () => {
      // `isInternal` is derived by the planner. If the spec started declaring it
      // by hand the two could disagree, which is the shape that makes a trust
      // flag true in one place and false in another.
      const spec = specNamed('Alia');
      expect(spec.type).toBe('internal');
      expect(seededPrincipal(spec).isInternal).toBe(true);
    });

    it('also grants the platform audience to a staff-controlled first-party app', () => {
      const console = resolveCatalogueViewer(seededPrincipal(specNamed('Oxy Console')));
      expect(console.scopes).toContain('platform_internal');
      expect(console.label).toBe('first_party');
    });

    it('does not grant the platform audience to a third-party app', () => {
      const external = resolveCatalogueViewer({ type: 'third_party', isInternal: false });
      expect(external.scopes).not.toContain('platform_internal');
      expect(external.label).toBe('public');
    });

    it('the fixture contains both an internal and a first-party app', () => {
      // Vacuity floor for the official application pair above.
      const types = new Set(SEED_APPS.map((spec) => spec.type));
      expect(types.has('internal')).toBe(true);
      expect(types.has('first_party')).toBe(true);
    });
  });

  describe('Alia holds exactly the inference, delegation and coordination scopes it needs', () => {
    const WITHHELD: readonly string[] = [
      'inference:routing:write',
      'inference:providers:write',
      'inference:providers:read',
    ];

    /**
     * The four staff-gated scopes Alia is authorised to hold, and the ONLY four.
     *
     * Named as constants because several assertions below need the same list and
     * they ask different questions of it — that all are granted, that no FIFTH
     * privileged scope has joined them, and that no name is a typo. A
     * misspelling would be absent from `PRIVILEGED_APPLICATION_SCOPES`, absent
     * from the grant, and would read exactly like a deliberate decision.
     */
    const DELEGATION_SCOPES: readonly string[] = [
      'acting-as:offline',
      'accounts:act-as-session',
      'capability-tickets:issue',
    ];
    /** ADR 0043: Alia's own files and a person's uploads (see `ALIA_APPLICATION_SCOPES`). */
    const FILE_SCOPES: readonly string[] = [
      'files:read',
      'files:app:write',
      'files:app:delete',
      'files:references:write',
      'files:user-media:write',
      'files:linked:read',
    ];
    const PRIVILEGED_SCOPES: readonly string[] = [
      'capabilities:read',
      ...DELEGATION_SCOPES,
      // `files:read` and `files:linked:read` are self-service (the latter is
      // bounded by the person's per-file consent); the four write scopes are
      // staff-gated.
      ...FILE_SCOPES.filter((scope) => scope !== 'files:read' && scope !== 'files:linked:read'),
    ];

    it('declares the argued set and nothing else', () => {
      expect(specNamed('Alia').scopes).toEqual([...ALIA_APPLICATION_SCOPES]);
    });

    it('carries the inference and capability read scopes the integration is built on', () => {
      expect(ALIA_APPLICATION_SCOPES).toEqual(
        expect.arrayContaining([
          'inference:invoke',
          'inference:models:read',
          'inference:usage:read',
          'inference:routing:read',
          'capabilities:read',
        ]),
      );
    });

    it('can read the capability registry used to build its service tools and context', () => {
      expect(ALIA_APPLICATION_SCOPES).toContain('capabilities:read');
    });

    it('carries `inference:usage:read`, which the entitlement interface requires', () => {
      // `routes/accountBilling.ts` authorises a SERVICE principal on
      // `GET /billing/accounts/:accountId/entitlements` with exactly this scope.
      // Without it Alia's product plans cannot read the interface #972 §14 asks
      // Oxy to provide, and the failure is a 403 at runtime.
      expect(ALIA_APPLICATION_SCOPES).toContain('inference:usage:read');
    });

    it('carries both delegation scopes the service lane is built on', () => {
      // `acting-as:offline` is what `GET /internal/service-acting-as/verify`
      // reads before it will answer `authorized: true`, and
      // `accounts:act-as-session` is what `POST /internal/accounts/:id/service-switch`
      // requires before it will mint a session for a managed account. Without
      // either, the corresponding capability is UNREACHABLE rather than merely
      // unauthorized — which is a silent absence, not an error.
      expect(ALIA_APPLICATION_SCOPES).toEqual(expect.arrayContaining([...DELEGATION_SCOPES]));
    });

    it('holds exactly the eight argued staff-gated scopes and no others', () => {
      // This REPLACES "holds no staff-gated scope of any family", which was a
      // real gate rather than a formality: the seed is the one path where a
      // staff-only scope reaches an application without a person reviewing a
      // request for it. What changed is the DECISION — Alia is now argued to
      // need four of them — not whether anything is enforced. So the replacement
      // has to bite in the same place, and it does in both directions: a FIFTH
      // privileged scope added here lengthens the array and fails, and any
      // named one going missing shortens it and fails.
      const privileged = ALIA_APPLICATION_SCOPES.filter((scope) => isPrivilegedScope(scope));
      expect(privileged).toEqual([...PRIVILEGED_SCOPES]);
    });

    it('every delegation and coordination name is a REAL privileged scope, so pinning it means something', () => {
      // Vacuity floor for the two assertions above, in their own currency: if
      // `accounts:act-as-session` were misspelled it would be a non-scope, the
      // privileged filter would return one entry fewer, and the pin would fail —
      // but it would fail looking like a policy regression rather than a typo.
      for (const scope of DELEGATION_SCOPES) {
        expect(isValidApplicationScope(scope)).toBe(true);
        expect(isPrivilegedScope(scope)).toBe(true);
      }
    });

    it.each(WITHHELD)('withholds %s', (scope) => {
      expect(ALIA_APPLICATION_SCOPES).not.toContain(scope);
    });

    it('every withheld name is a REAL scope, so its absence means something', () => {
      // The vacuity floor for the block above: a misspelled scope is absent from
      // every list, forever, and reads exactly like a deliberate withholding.
      for (const scope of WITHHELD) {
        expect(isValidApplicationScope(scope)).toBe(true);
      }
    });

    /**
     * The one filter both assertions below run, so the negative claim and its
     * positive control cannot drift apart. A control that re-implements the
     * predicate it is controlling measures the re-implementation.
     */
    const outsidersOf = (scopes: readonly string[]): string[] =>
      scopes.filter(
        (scope) =>
          scope !== 'user:read' &&
          !scope.startsWith('inference:') &&
          scope !== 'capabilities:read' &&
          scope !== 'clarity:search' &&
          scope !== 'clarity:index' &&
          !DELEGATION_SCOPES.includes(scope) &&
          !FILE_SCOPES.includes(scope),
      );

    it('searches and reads pages through Clarity, and registers no site there', () => {
      // `clarity:search` is its web search and `clarity:index` its page reader
      // (`/v1/resolve` queues a crawl for a page Clarity lacks); without either
      // that tool fails closed. Site registration stays out.
      expect(ALIA_APPLICATION_SCOPES).toContain('clarity:search');
      expect(ALIA_APPLICATION_SCOPES).toContain('clarity:index');
      expect(ALIA_APPLICATION_SCOPES).not.toContain('clarity:sites:manage');
    });

    it('carries the ADR 0043 file scopes, each a REAL scope', () => {
      expect(ALIA_APPLICATION_SCOPES).toEqual(expect.arrayContaining([...FILE_SCOPES]));
      for (const scope of FILE_SCOPES) expect(isValidApplicationScope(scope)).toBe(true);
    });

    it('grants nothing outside inference, `user:read`, capability read, Clarity search and reads, delegation, coordination and files', () => {
      // This REPLACES "grants nothing outside the inference family except the
      // `user:read` baseline". The exemption list grew by exactly the four scopes
      // argued for above and by nothing else, which is the point: the sentence
      // this test enforces is still "and nothing else".
      expect(outsidersOf(ALIA_APPLICATION_SCOPES)).toEqual([]);
    });

    it('that scan can see an outsider at all', () => {
      // Positive control the original assertion never had. An empty result and a
      // filter that matches nothing are the same observation, and the exemption
      // list just got longer — which is precisely when a widened predicate stops
      // catching what it was written for.
      expect(outsidersOf([...ALIA_APPLICATION_SCOPES, 'federation:write'])).toEqual([
        'federation:write',
      ]);
    });
  });

  describe('Alia is the ADR 0018 coordinator, and holds both halves of that authority', () => {
    // `routes/capabilities.ts` asks every coordinator route for a scope AND the
    // `agency:coordinate` capability, and `evaluateCapabilityAuthority` re-reads
    // both before each ticket. One without the other is a 403 at runtime —
    // `missing_application_capability` is what production logged while Alia's
    // spec carried the scope family but no capability — so both are pinned.
    it('carries `agency:coordinate` and no other platform capability', () => {
      expect(specNamed('Alia').capabilities).toEqual([AGENCY_COORDINATE_CAPABILITY]);
    });

    it('carries the ticket-issuing scope the capability is paired with', () => {
      expect(specNamed('Alia').scopes).toContain('capability-tickets:issue');
    });

    it('the pinned name is the REAL built-in capability, so its presence means something', () => {
      // Vacuity floor: a typo would still be a string, still land in the spec,
      // and still fail every coordinator route closed.
      expect(AGENCY_COORDINATE_CAPABILITY).toBe('agency:coordinate');
      expect(APPLICATION_CAPABILITIES).toContain(AGENCY_COORDINATE_CAPABILITY);
    });

    it('limits coordination to Alia and the explicitly approved Mention foreground pilot', () => {
      // Coordination is not inherited from first-party trust. Mention's I05
      // foreground pilot is the explicit additional holder, with live requester approval.
      const coordinators = SEED_APPS.filter(
        (spec) =>
          (spec.capabilities ?? []).includes(AGENCY_COORDINATE_CAPABILITY) ||
          (spec.scopes ?? []).includes('capability-tickets:issue'),
      ).map((spec) => spec.name);
      // Gemies holds Alia's scope set (the same backend, renamed: Gemies ADR
      // 0034), `capability-tickets:issue` included, but not `agency:coordinate`
      // until the cut-over moves the coordinator lane.
      expect(coordinators).toEqual(['Mention', 'Alia', 'Gemies']);
    });
  });

  describe('no application self-grants an inference WRITE scope', () => {
    // Both are in `PRIVILEGED_APPLICATION_SCOPES` because they mutate objects
    // the platform serves every tenant from. This seed runs as staff and CAN
    // grant them, which is exactly why the list needs a gate: the seed is the
    // one path where a staff-only scope can be added without a person reviewing
    // a request for it.
    const INFERENCE_WRITE_SCOPES = ['inference:routing:write', 'inference:providers:write'];

    it.each(INFERENCE_WRITE_SCOPES)('no seeded application carries %s', (scope) => {
      const holders = SEED_APPS.filter((spec) =>
        (spec.scopes ?? []).includes(scope as ApplicationScope),
      );
      expect(holders.map((spec) => spec.name)).toEqual([]);
    });

    it('the scan can see a granted scope at all', () => {
      // Positive control in the same currency: the same filter, over a scope
      // that IS deliberately granted, finds its holder. Without this, a
      // `spec.scopes` field renamed tomorrow would leave every assertion above
      // green while measuring an empty array.
      const holders = SEED_APPS.filter((spec) => (spec.scopes ?? []).includes('federation:write'));
      expect(holders.map((spec) => spec.name)).toEqual(['Mention']);
    });
  });

  describe('Oxy Website owns only its catalog registration and job-search authority', () => {
    it('can register a catalog, read users and search Clarity Jobs, nothing more', () => {
      expect(specNamed('Oxy Website').scopes).toEqual([
        'user:read',
        'catalogs:write',
        'clarity:search',
        'files:read',
        'files:app:write',
        'files:app:delete',
        'files:references:write',
      ]);
    });

    it('is bound to the website catalog namespace and no other platform capability', () => {
      expect(specNamed('Oxy Website').capabilities).toEqual([
        catalogApplicationCapability('website'),
      ]);
    });
  });

  describe('Noted owns only its catalog service authority', () => {
    const NOTED_SERVICE_SCOPES = [
      'user:read',
      'catalogs:write',
      'capabilities:read',
      'capability-audit:write',
      'capability-events:publish',
    ];

    it('declares the scopes used by catalog registration, introspection, audit and events', () => {
      expect(specNamed('Noted').scopes).toEqual(NOTED_SERVICE_SCOPES);
    });

    it('is bound to the Noted catalog namespace and no other platform capability', () => {
      expect(specNamed('Noted').capabilities).toEqual([catalogApplicationCapability('noted')]);
    });

    it('refuses malformed catalog namespace identifiers', () => {
      expect(() => catalogApplicationCapability('Noted')).toThrow('Catalog app id');
      expect(() => catalogApplicationCapability('')).toThrow('Catalog app id');
    });
  });

  describe('Inbosh owns its catalog and authenticated app events', () => {
    it('has only the scopes its deployed backend uses', () => {
      expect(specNamed('Inbosh').scopes).toEqual([
        'user:read',
        'inference:invoke',
        'catalogs:write',
        'capability-events:publish',
      ]);
    });

    it('pins the measured production application id', () => {
      expect(specNamed('Inbosh').id).toBe(INBOX_APPLICATION_ID);
      expect(INBOX_APPLICATION_ID).toBe('6a37b3e61ddfd195b656819b');
    });

    it('admits inbo.sh, the old host it redirects from, and the Bloom web app’s beta host', () => {
      // beta.inbo.sh is TEMPORARY: it leaves both lists at the cutover to inbo.sh.
      expect(specNamed('Inbosh').webOrigins).toEqual([
        'https://inbox.oxy.so',
        'https://inbo.sh',
        'https://beta.inbo.sh',
      ]);
      expect(specNamed('Inbosh').redirectUris).toEqual([
        'https://inbox.oxy.so',
        'https://inbo.sh',
        'https://beta.inbo.sh',
      ]);
    });

    it('carries the description production holds, so a seed run leaves it as it is', () => {
      expect(specNamed('Inbosh').description).toBe('Official Oxy email app.');
    });

    it('cannot register a catalog outside the Inbox namespace', () => {
      expect(specNamed('Inbosh').capabilities).toEqual([catalogApplicationCapability('inbox')]);
    });
  });

  describe('Mention owns its canonical catalog namespace', () => {
    it('pins the production application identity instead of selecting by name', () => {
      expect(specNamed('Mention').id).toBe(MENTION_APPLICATION_ID);
      expect(MENTION_APPLICATION_ID).toBe('6a2f851751b784a86fd0e916');
    });

    it('preserves Mention authority and adds only explicit foreground coordination and own inference read/invoke', () => {
      expect(specNamed('Mention').scopes).toEqual([
        'user:read',
        'inference:invoke',
        'inference:usage:read',
        'files:read',
        'files:write',
        'federation:write',
        'signals:write',
        'catalogs:write',
        'capabilities:read',
        'capability-audit:write',
        'clarity:search',
        'clarity:index',
        'clarity:sites:manage',
        'capability-tickets:issue',
        'files:app:write',
        'files:references:write',
      ]);
      expect(specNamed('Mention').capabilities).toEqual([
        catalogApplicationCapability('mention'),
        AGENCY_COORDINATE_CAPABILITY,
        // `profile.updated` account events: Mention acknowledges any event type it does not know.
        PROFILE_EVENTS_APPLICATION_CAPABILITY,
      ]);
      expect(specNamed('Mention').scopes).not.toContain('acting-as:offline');
      expect(specNamed('Mention').capabilities).not.toContain(catalogApplicationCapability('oxy'));
    });
  });

  describe('relying parties that hold account data receive account.deleted (OxyHQ/Mention#1178)', () => {
    it.each([
      ['Mention', 'https://api.mention.earth/webhooks/oxy/account-events'],
      ['CrowdSource', 'https://api.crowdsource.oxy.so/webhooks/oxy/account-events'],
    ])('%s declares its account-events webhook and is a recipient of every event', (name, hook) => {
      const spec = specNamed(name);
      expect(spec.webhookUrl).toBe(hook);
      // docs/identity/account-events.md: first_party, internal and system apps are
      // told of every deletion; any other type only of the people it served.
      expect(['first_party', 'internal', 'system']).toContain(spec.type);
    });
  });

  describe('Mercaria owns its catalog and approved merchant billing authority', () => {
    it('declares the scopes used by catalog registration, ticket introspection, audit, merchant billing and digital downloads', () => {
      expect(specNamed('Mercaria').scopes).toEqual([
        'user:read',
        'catalogs:write',
        'capabilities:read',
        'capability-audit:write',
        'payments:read',
        'payments:write',
        'files:user-media:write',
        'files:linked:read',
        'files:app:write',
        'files:app:delete',
        'files:references:write',
      ]);
    });

    it('carries the application file scopes only where staff grant them', () => {
      // ADR 0043 D11: on Oxy's own applications these are a platform decision
      // — the files are metered against no one (D2) — so the canonical seed,
      // run by staff, is where they are granted. Every seeded type is one of
      // Oxy's own, so each grant here must read as privileged.
      for (const spec of SEED_APPS) {
        for (const scope of (spec.scopes ?? []).filter(isApplicationFileScope)) {
          expect({
            name: spec.name,
            scope,
            privileged: isPrivilegedScopeForApplicationType(scope, spec.type),
          }).toEqual({ name: spec.name, scope, privileged: true });
        }
      }
    });

    it('is bound to the Mercaria catalog namespace without coordinator authority', () => {
      expect(specNamed('Mercaria').capabilities).toEqual([
        catalogApplicationCapability('mercaria'),
      ]);
      expect(specNamed('Mercaria').scopes).not.toContain('capability-tickets:issue');
    });
  });

  describe('ADR 0043: every product adopting Oxy Files holds exactly its file scopes', () => {
    /**
     * The census: each adopting application's `files:*` scopes, EXACTLY. A file
     * scope added "while we're here" — or one an adoption needs going missing —
     * fails here by name rather than at the product's first upload.
     */
    const FILE_SCOPE_CENSUS: ReadonlyArray<readonly [string, readonly string[]]> = [
      ['Nilo', ['files:linked:read', 'files:references:write']],
      ['Mention', ['files:read', 'files:write', 'files:app:write', 'files:references:write']],
      ['Moovo', ['files:read', 'files:references:write', 'files:app:write']],
      ['Peable', ['files:read', 'files:references:write']],
      ['CrowdSource', ['files:read', 'files:references:write']],
      [
        'Mercaria',
        [
          'files:user-media:write',
          // Digital goods (OxyHQ/oxy#1755): files their creators linked to it.
          'files:linked:read',
          'files:app:write',
          'files:app:delete',
          'files:references:write',
        ],
      ],
      ['GoWay', ['files:references:write']],
      [
        'Syra',
        [
          'files:read',
          'files:app:write',
          'files:app:delete',
          'files:references:write',
          'files:user-media:write',
          'files:linked:read',
        ],
      ],
      [
        'Alia',
        [
          'files:read',
          'files:app:write',
          'files:app:delete',
          'files:references:write',
          'files:user-media:write',
          'files:linked:read',
        ],
      ],
      [
        'Gemies',
        [
          'files:read',
          'files:app:write',
          'files:app:delete',
          'files:references:write',
          'files:user-media:write',
          'files:linked:read',
        ],
      ],
      [
        'Homiio',
        [
          'files:read',
          'files:app:write',
          'files:app:delete',
          'files:references:write',
          'files:user-media:write',
          'files:linked:read',
        ],
      ],
      [
        'Oxy Website',
        ['files:read', 'files:app:write', 'files:app:delete', 'files:references:write'],
      ],
      // OxyHQ/Clarity#118: imports and uploads its crawler images and records
      // their uses; it reads no metadata back and deletes nothing itself.
      ['Clarity Backend', ['files:app:write', 'files:references:write']],
    ];

    it.each(FILE_SCOPE_CENSUS)('%s', (name, expected) => {
      const fileScopes = (specNamed(name).scopes ?? []).filter((scope) =>
        scope.startsWith('files:'),
      );
      expect(fileScopes).toEqual([...expected]);
    });

    it.each(FILE_SCOPE_CENSUS)(
      '%s mints internal-tier service tokens (the owner is revealed to Oxy only)',
      (name) => {
        // `routes/auth.ts` mints `tier: 'internal'` exactly when
        // `isTrustedApplication`; the seed declares `type` and the planner derives
        // the rest, so this runs the planner rather than reading `type`.
        const { desired } = computeSeedApplicationPlan(null, {
          description: '',
          type: specNamed(name).type,
          ownerAccountId: PLATFORM_OWNER_ID,
          redirectUris: [],
          scopes: [],
          capabilities: [],
        });
        expect(isTrustedApplication(desired)).toBe(true);
        // And by `type` alone, should `isOfficial` ever stop being stamped.
        expect(isTrustedApplication({ type: desired.type })).toBe(true);
        expect(isTrustedApplication({ type: 'third_party' })).toBe(false);
      },
    );

    it('every census name is a seeded application and every application with a file write scope is in it', () => {
      const census = new Set(FILE_SCOPE_CENSUS.map(([name]) => name));
      const writers = SEED_APPS.filter((spec) =>
        (spec.scopes ?? []).some((scope) => scope.startsWith('files:') && scope !== 'files:read'),
      ).map((spec) => spec.name);
      // Oxy Move's `files:write` + `files:user-media:write` predate ADR 0043.
      expect(writers.filter((name) => !census.has(name))).toEqual(['Oxy Move']);
      for (const name of census) expect(() => specNamed(name)).not.toThrow();
    });
  });

  describe('the dedicated owner account is one this platform actually seeds', () => {
    it('Alia is owned by its own account, not by the platform owner', () => {
      expect(specNamed('Alia').ownerAccountUsername).toBe(ALIA_OWNER_ACCOUNT_USERNAME);
    });

    it('that account is a registered cost centre — the two files cannot drift', () => {
      // `seed-oxy-applications.ts` REFUSES when the named account is missing, so
      // a slug renamed in `internalCostCenterSpecs.ts` and not here fails the
      // production run rather than the build. This moves that failure forward.
      const slugs = INTERNAL_COST_CENTERS.map((center) => center.name);
      for (const spec of SEED_APPS) {
        if (spec.ownerAccountUsername !== undefined)
          expect(slugs).toContain(spec.ownerAccountUsername);
      }
    });

    it('only Alia, Gemies and Clarity claim a dedicated owner account', () => {
      // Not a style rule: two applications sharing an owner account are
      // indistinguishable in the cost-centre report, so every additional one
      // here is a reporting decision somebody has to make on purpose.
      // Clarity's two applications were created under Clarity's own project
      // account and stay there: one product, one line, client and backend.
      const dedicated = SEED_APPS.filter((spec) => spec.ownerAccountUsername !== undefined);
      // Gemies is Alia's backend renamed and shares Alia's account for the
      // same reason: one product, one line.
      expect(dedicated.map((spec) => spec.name)).toEqual([
        'Clarity',
        'Alia',
        'Gemies',
        'Clarity Backend',
      ]);
    });

    it("Clarity's backend is pinned by id, has no public client, and carries its catalogue", () => {
      const spec = specNamed('Clarity Backend');
      expect(spec).toMatchObject({
        id: CLARITY_BACKEND_APPLICATION_ID,
        type: 'internal',
        redirectUris: [],
        publicClient: false,
        ownerAccountUsername: 'clarity',
        capabilities: [catalogApplicationCapability('clarity')],
      });
      expect([...(spec.scopes ?? [])].sort()).toEqual([
        'capabilities:read',
        'capability-audit:write',
        'catalogs:write',
        'files:app:write',
        'files:references:write',
        'inference:invoke',
        'safety:decide',
        'user:read',
      ]);
      expect(seedApplicationLookupIdentity(spec, PLATFORM_OWNER_ID)).toEqual({
        kind: 'id',
        id: CLARITY_BACKEND_APPLICATION_ID,
      });
    });
  });

  describe('registry hygiene', () => {
    it('every declared scope is a recognised application scope', () => {
      const declared = SEED_APPS.flatMap((spec) => spec.scopes ?? []);
      const unknown = declared.filter((scope) => !isValidApplicationScope(scope));
      expect(unknown).toEqual([]);
      // Floor: the scan read something.
      expect(declared.length).toBeGreaterThan(0);
    });

    it('only an entry with its exact id adopts a hand registration, and only Vibbr does', () => {
      const adopting = SEED_APPS.filter((spec) => spec.adoptFromCreatorUsername !== undefined);
      // A name is not an identity: without an id there is no one row to take over.
      expect(adopting.filter((spec) => spec.id === undefined)).toEqual([]);
      expect(adopting.map((spec) => [spec.name, spec.adoptFromCreatorUsername])).toEqual([
        ['Vibbr', 'nate'],
      ]);
    });

    it('application names are unique — `name` is the idempotency key', () => {
      const names = SEED_APPS.map((spec) => spec.name);
      expect(new Set(names).size).toBe(names.length);
    });

    it('the scope vocabulary the specs are checked against is non-empty', () => {
      expect(APPLICATION_SCOPES.length).toBeGreaterThan(0);
    });
  });
});

it('registers OxyOS as the platform holding the session, with no redirect, origin or backend authority', () => {
  const spec = specNamed('OxyOS');
  expect(requiresPublicSeedCredential(spec)).toBe(true);
  expect(spec.platformHost).toBe('oxyos');
  // The retired Tauri shell's transport origin leaves the registry.
  expect(spec.redirectUris).toEqual([]);
  expect(spec.retiredRedirectUris).toEqual(['tauri://localhost']);
  expect(spec.webOrigins ?? []).toEqual([]);
  expect(spec.oxyosDesktopEntryIds ?? []).toEqual([]);
  expect(spec.scopes).toEqual([]);
  expect(spec.capabilities ?? []).toEqual([]);
  expect(spec.type).toBe('first_party');
  const { desired } = computeSeedApplicationPlan(
    {
      description: spec.description,
      websiteUrl: spec.websiteUrl ?? null,
      webhookUrl: null,
      status: 'active',
      type: 'first_party',
      isOfficial: true,
      isInternal: false,
      ownerAccountId: PLATFORM_OWNER_ID,
      redirectUris: ['tauri://localhost'],
      scopes: [],
      capabilities: [],
    },
    {
      description: spec.description,
      websiteUrl: spec.websiteUrl,
      type: spec.type,
      ownerAccountId: PLATFORM_OWNER_ID,
      redirectUris: spec.redirectUris,
      retiredRedirectUris: spec.retiredRedirectUris,
      scopes: [],
      capabilities: [],
    },
  );
  expect(desired.redirectUris).toEqual([]);
});

it('declares the OxyOS desktop entries of the applications OxyOS ships, each once, on trusted applications only (ADR 0058)', () => {
  const entries = SEED_APPS.flatMap((spec) => spec.oxyosDesktopEntryIds ?? []);
  expect(new Set(entries).size).toBe(entries.length);
  for (const entry of entries) expect(entry).toMatch(OXYOS_DESKTOP_ENTRY_ID_PATTERN);
  expect(
    Object.fromEntries(
      SEED_APPS.filter((spec) => spec.oxyosDesktopEntryIds).map((spec) => [
        spec.name,
        spec.oxyosDesktopEntryIds,
      ]),
    ),
  ).toEqual({
    Inbosh: ['so.oxy.inbox'],
    Allo: ['so.oxy.allo'],
    Atlas: ['so.oxy.atlas'],
    Dropsea: ['so.oxy.dropsea'],
  });
  for (const spec of SEED_APPS.filter(
    (candidate) => candidate.oxyosDesktopEntryIds || candidate.platformHost,
  )) {
    expect(isTrustedApplication({ type: spec.type })).toBe(true);
    expect(requiresPublicSeedCredential(spec)).toBe(true);
  }
  expect(SEED_APPS.filter((spec) => spec.platformHost).map((spec) => spec.name)).toEqual(['OxyOS']);
});

it('never retires a redirect URI it also declares', () => {
  for (const spec of SEED_APPS) {
    for (const retired of spec.retiredRedirectUris ?? []) {
      expect({ app: spec.name, retired, declared: spec.redirectUris.includes(retired) }).toEqual({
        app: spec.name,
        retired,
        declared: false,
      });
    }
  }
});

it('registers the native Authenticator client without backend or external app permissions', () => {
  const spec = specNamed('Authenticator by Oxy');
  expect(requiresPublicSeedCredential(spec)).toBe(true);
  expect(spec.redirectUris).toEqual(['oxyauthenticator://']);
  expect(spec.webOrigins ?? []).toEqual([]);
  expect(spec.scopes).toEqual([]);
  expect(spec.capabilities ?? []).toEqual([]);
  expect(spec.type).toBe('first_party');
});

describe('operator permissions (ADR 0056)', () => {
  const declaring = SEED_APPS.filter((spec) => (spec.operatorPermissions ?? []).length > 0);

  it('every key is a valid application key, unique per application, described within bounds, held by the owner', () => {
    for (const spec of declaring) {
      const keys = (spec.operatorPermissions ?? []).map((permission) => permission.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const permission of spec.operatorPermissions ?? []) {
        expect(isApplicationPermissionKey(permission.key)).toBe(true);
        expect(permission.description.trim().length).toBeGreaterThan(0);
        expect(permission.description.length).toBeLessThanOrEqual(
          APPLICATION_PERMISSION_DESCRIPTION_MAX_LENGTH,
        );
        expect(permission.heldBy).toContain('owner');
        expect(permission.heldBy.every((role) => isAccountRole(role))).toBe(true);
        expect(new Set(permission.heldBy).size).toBe(permission.heldBy.length);
      }
      expect(keys.length).toBeLessThanOrEqual(APPLICATION_PERMISSIONS_MAX_DECLARED);
    }
  });

  it('declares exactly the keys each application’s backend checks', () => {
    const byApp = Object.fromEntries(
      declaring.map((spec) => [
        spec.name,
        (spec.operatorPermissions ?? []).map((permission) => permission.key).sort(),
      ]),
    );
    expect(byApp).toEqual({
      Alia: ['support.operate'],
      CrowdSource: [
        'trust_safety.appeals',
        'trust_safety.evidence',
        'trust_safety.policy',
        'trust_safety.security',
      ],
      Gemies: ['support.operate'],
      GoWay: ['capture.pilot', 'moderation.operate'],
      Homiio: ['homiio.scraper.operate'],
      Mercaria: [
        'analytics.operate',
        'catalog.operate',
        'guest.operate',
        'payments.operate',
        'procurement.operate',
        'referrals.operate',
        'retail.operate',
      ],
      'Oxy Accounts': ['accounts.moderate'],
      'Oxy Website': ['website.content.manage'],
      Syra: ['compliance.review'],
    });
  });
});

describe('trusted publishers (ADR 0057)', () => {
  const declaring = SEED_APPS.filter((spec) => (spec.trustedPublishers ?? []).length > 0);

  it('every rule is a well-formed, unique, main-only rule of an OxyHQ repository', () => {
    for (const spec of declaring) {
      const rules = spec.trustedPublishers ?? [];
      const keys = rules.map((rule) => `${rule.repositoryId}:${rule.ref}:${rule.workflow}`);
      expect(new Set(keys).size).toBe(keys.length);
      for (const rule of rules) {
        expect(rule.repository).toMatch(new RegExp(GITHUB_REPOSITORY_PATTERN));
        expect(rule.repository.startsWith('OxyHQ/')).toBe(true);
        expect(rule.repositoryId).toMatch(/^[1-9][0-9]{0,19}$/);
        expect(rule.ref).toBe('refs/heads/main');
        expect(rule.workflow).toMatch(new RegExp(GITHUB_WORKFLOW_PATTERN));
        expect(rule.workflow).toBe(OTA_PUBLISH_WORKFLOW);
      }
    }
  });

  it('one repository name never carries two numeric ids', () => {
    const idByRepository = new Map<string, string>();
    for (const rule of declaring.flatMap((spec) => spec.trustedPublishers ?? [])) {
      const known = idByRepository.get(rule.repository.toLowerCase());
      if (known !== undefined) expect(rule.repositoryId).toBe(known);
      idByRepository.set(rule.repository.toLowerCase(), rule.repositoryId);
    }
  });

  it('declares exactly the app repositories that publish OTA updates', () => {
    const byApp = Object.fromEntries(
      declaring.map((spec) => [
        spec.name,
        (spec.trustedPublishers ?? []).map((rule) => `${rule.repository}#${rule.repositoryId}`),
      ]),
    );
    expect(byApp).toEqual({
      'Oxy Accounts': ['OxyHQ/oxy#973881060'],
      Inbosh: ['OxyHQ/Inbox#1329784826'],
      Mention: ['OxyHQ/Mention#899773466'],
      Homiio: ['OxyHQ/Homiio#950615787'],
      Clarity: ['OxyHQ/Clarity#1201755585'],
      Allo: ['OxyHQ/Allo#1097863886'],
      Alia: ['OxyHQ/Alia#1134050651'],
      Gemies: ['OxyHQ/Gemies#1455023899'],
      Syra: ['OxyHQ/Syra#1110776513'],
      Peable: ['OxyHQ/Peable#1265522443'],
      Noted: ['OxyHQ/Noted#1275785015'],
      'Commons by Oxy': ['OxyHQ/oxy#973881060'],
      Mercaria: ['OxyHQ/Mercaria#1275951600'],
      'Oxy Move': ['OxyHQ/Move#1387757667'],
      GoWay: ['OxyHQ/GoWay#1365041993'],
      Nilo: ['OxyHQ/Nilo#1249024747'],
      Willo: ['OxyHQ/Willo#1368626201'],
      Atlas: ['OxyHQ/Atlas#1328114802'],
      CrowdSource: ['OxyHQ/CrowdSource#1315214837'],
    });
  });
});

describe('what Oxy services do for people (ADR 0066)', () => {
  const declaring = SEED_APPS.filter((spec) => spec.actsForPeople !== undefined);
  const ids = new Set(SEED_APPS.flatMap((spec) => (spec.id ? [spec.id] : [])));
  /** A receiver is an Oxy area, or another registered application's exact id. */
  const isDeclarableReceiver = (on: string, declaringId: string | undefined) =>
    isPlatformReceiver(on) || (ids.has(on) && on !== declaringId);

  it('only an entry with its exact id declares, each receiver is real, each purpose readable', () => {
    for (const spec of declaring) {
      expect(spec.id).toBeDefined();
      const receivers = (spec.actsForPeople ?? []).map((entry) => entry.on);
      expect(new Set(receivers).size).toBe(receivers.length);
      for (const entry of spec.actsForPeople ?? []) {
        expect(isDeclarableReceiver(entry.on, spec.id)).toBe(true);
        expect(['read', 'write']).toContain(entry.effect);
        expect(entry.purpose.trim().length).toBeGreaterThan(0);
        expect(entry.purpose.length).toBeLessThanOrEqual(DELEGATION_PURPOSE_MAX_LENGTH);
      }
    }
  });

  it('declares exactly what each service does for people', () => {
    expect(
      Object.fromEntries(
        declaring.map((spec) => [
          spec.name,
          (spec.actsForPeople ?? []).map((entry) => `${entry.on} ${entry.effect}`),
        ]),
      ),
    ).toEqual({
      Inbosh: ['oxy:product-access read', '6a6947b30fe72510b411252f write'],
      Mention: [
        'oxy:files write',
        'oxy:follows read',
        'oxy:privacy read',
        'oxy:safety read',
        'oxy:tools read',
        'oxy:product-access read',
        'oxy:mention-boost write',
        '6a2f851751b784a86fd0e958 write',
        'oxy:app-profiles write',
        '6a2f851751b784a86fd0e92b write',
      ],
      Homiio: ['oxy:files write', 'oxy:product-access read'],
      Allo: ['oxy:product-access read', 'oxy:app-profiles write'],
      Alia: [
        'oxy:product-credits write',
        'oxy:files write',
        'oxy:tools write',
        'oxy:credit-packs write',
      ],
      Gemies: ['oxy:product-credits write'],
      Syra: ['oxy:files write'],
      'Oxy Move': ['oxy:files write', 'oxy:linked-accounts read', '6a2f851751b784a86fd0e916 write'],
      CrowdSource: ['oxy:civic read'],
      'Clarity Backend': ['oxy:product-access read'],
    });
  });

  it('accepts Peable as a receiver: a service buying for a person on Peable declares `on: PEABLE_APPLICATION_ID` (ADR 0076)', () => {
    const peable = SEED_APPS.find((spec) => spec.id === PEABLE_APPLICATION_ID);
    expect(peable?.type).toBe('first_party');
    const buyer = {
      id: 'fixture-seller-application',
      name: 'Fixture seller',
      actsForPeople: [
        {
          on: PEABLE_APPLICATION_ID,
          effect: 'write',
          purpose: 'Buys what you choose and spends your credits.',
        },
      ],
    } satisfies DelegatingApplication;
    for (const entry of buyer.actsForPeople) {
      expect(isDeclarableReceiver(entry.on, buyer.id)).toBe(true);
    }
    expect(declaredDelegation([buyer], buyer.id, PEABLE_APPLICATION_ID, 'write')).toBeDefined();
    expect(declaredDelegation([buyer], buyer.id, PEABLE_APPLICATION_ID, 'read')).toBeDefined();
    // Peable itself never acts for a person on Peable.
    expect(isDeclarableReceiver(PEABLE_APPLICATION_ID, PEABLE_APPLICATION_ID)).toBe(false);
  });
});

describe('what Oxy applications sell on Peable (ADR 0076)', () => {
  it('every commerce declaration is valid: first_party, exact id, merchant oxy, a unique lowercase app scope', () => {
    expect(commerceDeclarationProblems(SEED_APPS)).toEqual([]);
  });

  it('declares exactly the applications that sell on the Oxy merchant, and their scopes', () => {
    // Each consumer declares its scope in the migration phase that moves it
    // (Peable ADR 0027); Mention is the first, for its paid Boost.
    expect(
      Object.fromEntries(
        SEED_APPS.flatMap((spec) => (spec.commerce ? [[spec.name, spec.commerce.app]] : [])),
      ),
    ).toEqual({ Mention: 'mention' });
  });

  it('lets Mention open and refund a payment on Peable for the person who asked for it', () => {
    expect(
      declaredDelegation(SEED_APPS, MENTION_APPLICATION_ID, PEABLE_APPLICATION_ID, 'write'),
    ).toBeDefined();
  });
});

/**
 * The canonical registry of official Oxy applications — the declarative half of
 * `scripts/seed-oxy-applications.ts`.
 *
 * It lives here, in `src/`, rather than inside the script, for one reason: a
 * scope grant that nothing gates is a comment. `__tests__/seedOxyApplicationsSpecs.test.ts`
 * holds the decisions in this file — which applications carry privileged scopes,
 * which inference scopes Alia holds, and that a first-party application is never
 * silently handed the internal audience — and it cannot import a module whose
 * top level connects to a database and calls `main()`.
 *
 * Data only. No database, no env access, no side effects.
 */

import type { AvatarCharacter } from '@oxy.so/contracts';
import type { ApplicationCapability } from '../utils/applicationCapabilities';
import {
  AGENCY_COORDINATE_CAPABILITY,
  catalogApplicationCapability,
  IDENTITY_APPROVAL_CAPABILITY,
  KAANA_PROVIDER_CREDENTIAL_VALIDATOR_CAPABILITY,
  organizationImportApplicationCapability,
  PROFILE_EVENTS_APPLICATION_CAPABILITY,
} from '../utils/applicationCapabilities';
import type { AccountRole } from '../utils/accountRoles';
import type { DeclaredTrustedPublisher } from '../services/githubTrustedPublishing.service';
import type { ApplicationScope } from '../utils/applicationScopes';
import { platformReceiver, type FirstPartyDelegation } from '../utils/firstPartyDelegation';
import type { FirstPartyCommerce } from '../utils/firstPartyCommerce';
import {
  CLARITY_APPLICATION_ID,
  CLARITY_BACKEND_APPLICATION_ID,
  CROWDSOURCE_APPLICATION_ID,
} from '../config/firstPartyApplications';
import { INBOX_APPLICATION_ID } from '../config/inboxInference';
export { INBOX_APPLICATION_ID } from '../config/inboxInference';

export type SeedAppType = 'first_party' | 'internal';

/**
 * One operator key of an Oxy application and the owning account's roles that
 * hold it (ADR 0056). The key is what the application's backend checks with
 * `requireAppPermission`; `heldBy` is who may operate it — always including
 * `owner`. Nobody is granted the key per person.
 */
export interface FirstPartyOperatorPermission {
  key: string;
  description: string;
  heldBy: readonly AccountRole[];
}

/** The holder set every operator desk of an Oxy application has today. */
export const OWNING_ORGANIZATION_OWNERS_AND_ADMINS: readonly AccountRole[] = ['owner', 'admin'];

export interface SeedAppSpec {
  /**
   * Exact immutable application id for machine principals whose authority must
   * never depend on a display name or query order. Existing legacy specs omit
   * it to preserve their deployed ids; every new machine-only app should set it.
   */
  id?: string;
  /**
   * The username of the person who registered this application by hand in the
   * Console before it was declared here. The seed takes over THAT one row: the
   * row at {@link id} whose creator is this account becomes the platform
   * owner's, keeping its client id. Any other creator, or a username no account
   * holds, aborts the run. Only valid together with an exact `id`; once adopted
   * the field has no effect.
   */
  adoptFromCreatorUsername?: string;
  name: string;
  /**
   * Previous official seed names that should be migrated in-place when present.
   *
   * The seed remains keyed by name for ordinary idempotency, but official app
   * renames must not leave the old active app/credential trusted forever. If a
   * legacy row exists and the new row does not, it is renamed/reconciled in
   * place so the existing client id is preserved. If both rows already exist,
   * the legacy row is suspended and its credentials are revoked.
   */
  legacyNames?: string[];
  description: string;
  websiteUrl?: string;
  /**
   * Where Oxy pushes account events (`account.deleted`) for this application
   * (docs/identity/account-events.md). Set when declared; a webhook the spec
   * does not declare is left as the Console set it.
   */
  webhookUrl?: string;
  type: SeedAppType;
  redirectUris: string[];
  /**
   * The exact `https://` origins of the application's web client, as a browser
   * sends them in `Origin` (ADR 0045). `POST /apps/assertions` refuses a web
   * proof — `platform_not_registered`, then `origin_not_registered` — for an
   * application that declares none, so a first-party web app that calls it
   * (every `OxyProvider` does, unprompted) needs its origin here. The seed ADDS
   * them to `application_web_origins`; it never removes an origin staff wrote
   * through `PUT /applications/:appId/recognition`, and refuses one that is
   * already another application's.
   */
  webOrigins?: string[];
  /**
   * This application IS a platform that holds the Oxy session (ADR 0058):
   * OxyOS's `oxyos-accountd`, Astro. A sign-in naming its public client id as
   * `platformClient` gets a platform credential. The seed SETS it when
   * declared and never clears it, like `webOrigins`.
   */
  platformHost?: 'oxyos' | 'astro';
  /**
   * The OxyOS desktop entry ids that launch this application (ADR 0058):
   * what `oxyos-accountd` attests when it asks for the application's token.
   * ADDED to `application_oxyos_entries`, never removed; an id that is already
   * another application's aborts the run.
   */
  oxyosDesktopEntryIds?: string[];
  /**
   * Redirect URIs this application no longer has. `redirectUris` is only ever
   * added to (a Console-registered URI survives a re-seed), so a URI the spec
   * drops stays registered until it is named here, which REMOVES it. A URI may
   * not be both declared and retired.
   */
  retiredRedirectUris?: string[];
  /**
   * App-level scopes. Defaults to `['user:read']`. A PRIVILEGED scope (e.g.
   * `federation:write`) is staff-only and is never self-grantable via the API —
   * granting it here (in this canonical seed, run by staff) is the supported way
   * to elevate an official app. The service-token mint intersects a credential's
   * scopes with the app's scopes, so a credential's `federation:write` only
   * survives if the app ALSO carries it. Mention's federation feature therefore
   * requires `federation:write` here.
   */
  scopes?: ApplicationScope[];
  /**
   * Staff-only platform capabilities. UNIONed into an existing record, never
   * stripped. Commons carries `identity:approval` so push delivery of sign-in
   * requests can target its installs without a separate register-commons run.
   */
  capabilities?: ApplicationCapability[];
  /** Machine-only registrars do not create an OAuth public client. Default preserves existing seeds. */
  publicClient?: boolean;
  /**
   * Username of the account this application is owned by, when it is NOT the
   * platform owner itself.
   *
   * Every official application is owned by the root `oxy` account by default,
   * and that is right for almost all of them: they are the platform, and their
   * spend is the platform's. It is wrong for an application whose spend has to
   * be REPORTED separately, because cost-centre attribution walks
   * `applications.owner_account_id` up to the nearest registered centre
   * (`entitlement.service.ts`). Two applications sharing an owner account can
   * never be told apart in that report, so an application that needs its own
   * line in it needs its own owner account.
   *
   * The named account must already exist and be a `project` account under the
   * platform owner — `scripts/seed-internal-cost-centers.ts` mints it. The seed
   * REFUSES rather than falling back to the platform owner if it is missing:
   * silently seeding an application onto the root account is exactly the
   * misattribution this field exists to prevent, and it would be invisible until
   * a month-end report showed one number where five were expected.
   */
  ownerAccountUsername?: string;
  /**
   * The application's operator keys and the roles holding them (ADR 0056).
   * The seed makes the application's vocabulary EXACTLY this list — absent
   * means none — and revokes every per-person grant on it. Declare a key here
   * in the same change that ships the code checking it.
   */
  operatorPermissions?: readonly FirstPartyOperatorPermission[];
  /**
   * The GitHub Actions workflows that publish this application's OTA updates
   * with no stored secret (ADR 0057). The seed makes the application's trusted
   * publishers EXACTLY this list — absent means none — and the API refuses to
   * write them for an Oxy application. Each names GitHub's numeric repository
   * id as well as its name, so a repository deleted and recreated under the
   * same name never matches.
   */
  trustedPublishers?: readonly DeclaredTrustedPublisher[];
  /**
   * What this application's backend does for a person without asking them
   * (ADR 0066): on which receiver (`oxy:<area>`, or another Oxy application's
   * exact id), reading or writing, and why — the purpose the person reads in
   * their account's activity. Read by the API at runtime, never seeded: what an
   * Oxy service may do for people is this diff. Only an entry with its exact
   * `id` may declare. Third-party applications never act for people this way;
   * they use OAuth scopes and the person's consent.
   */
  actsForPeople?: readonly FirstPartyDelegation[];
  /**
   * What this application may do on Peable as itself (ADR 0076, Peable ADR
   * 0027 D3): it sells on the one Peable merchant `oxy`, inside its own app
   * scope `app` (its products, prices, credit types, webhook endpoint and
   * events). Read by Peable through Oxy introspection, never seeded, and no
   * Peable key exists for it. Only a `first_party` entry with its exact `id`
   * declares; app scopes are lowercase slugs, unique across the registry
   * (`commerceDeclarationProblems`). What it does on Peable FOR A PERSON is an
   * `actsForPeople` entry on `PEABLE_APPLICATION_ID`, not this.
   */
  commerce?: FirstPartyCommerce;
  /**
   * The accounts this Oxy application keeps its own content in: organizations
   * the application runs whose files are the product's (Mention Watch's film
   * catalog), not a person's. Their files stay theirs and are metered as any
   * account's, renditions included, against the first-party content tier
   * (`FIRST_PARTY_CONTENT_STORAGE_BYTES`, `storageQuota.service.ts`) instead of
   * a person's free allowance. Read by the API at runtime, never seeded. By
   * account id: an id never passes to another account, as a released handle
   * can. An account id of another environment matches nothing there.
   */
  contentAccountIds?: readonly string[];
  /**
   * The official agents this application runs as its own, the same one for
   * everybody (Gemies' Alia, OxyHQ/Gemies ADR 0034; Oxy's support gemie Oxana):
   * each a `bot` account under the application's owner account
   * (`ownerAccountUsername`) or the one the bot itself names, minted by
   * `scripts/seed-official-bots.ts` and nothing else. Its username is the one
   * kind of bot handle Oxy admits without the `bot` suffix, and that seed is the
   * one path that may create it (`AccountService.createChildAccount`'s
   * `officialBot`); a reserved name stays refused to everybody else. Seeded, never
   * read at runtime.
   */
  officialBots?: readonly FirstPartyOfficialBot[];
}

/** An application's official agent: who its `bot` account is born as. */
export interface FirstPartyOfficialBot {
  /** The handle, as people write it after `@`; no `bot` suffix. */
  readonly username: string;
  readonly displayName: string;
  readonly bio: string;
  /** A colour preset (`USER_PROFILE_COLORS`) or a lowercase hex, as `users.color` stores either. */
  readonly color: string;
  /** The bot's 3D look, as the application draws it. */
  readonly character: AvatarCharacter;
  /**
   * The account the bot lives under, when it is NOT the application's owner
   * account (`ownerAccountUsername`). The bot's parent is its owner: the owning
   * organization's owners and admins hold it through the tree (ADR 0056), and
   * nothing is booked to it (an agent's spend is its caller's). Oxana, Oxy's own
   * support gemie, sits directly under the platform owner, `oxy`
   * ({@link PLATFORM_OWNER_ACCOUNT_USERNAME}), not under a product's project account.
   */
  readonly ownerAccountUsername?: string;
}

/** The caller workflow every Oxy app repository publishes its OTA updates from. */
export const OTA_PUBLISH_WORKFLOW = '.github/workflows/publish-update.yml';

/** A push to `main` of `repository` running {@link OTA_PUBLISH_WORKFLOW}. */
export function otaPublisher(repository: string, repositoryId: string): DeclaredTrustedPublisher {
  return { repository, repositoryId, ref: 'refs/heads/main', workflow: OTA_PUBLISH_WORKFLOW };
}

export type SeedApplicationLookupIdentity =
  | { readonly kind: 'id'; readonly id: string }
  | { readonly kind: 'legacy-name'; readonly name: string; readonly createdByUserId: string };

/**
 * Select the immutable identity the production seed query must use.
 *
 * Keeping this decision pure and shared with its tests prevents a pinned
 * machine application from quietly falling back to display-name lookup when
 * the query is refactored.
 */
export function seedApplicationLookupIdentity(
  spec: SeedAppSpec,
  createdByUserId: string,
): SeedApplicationLookupIdentity {
  return spec.id === undefined
    ? { kind: 'legacy-name', name: spec.name, createdByUserId }
    : { kind: 'id', id: spec.id };
}

/**
 * The scopes the Alia application holds, and the argument for each — issue #972
 * workstream 14, "grant only the inference scopes Alia requires", widened by the
 * service lane that lets Alia act FOR a user and AS a managed account.
 *
 * Alia is a CONSUMER of the inference platform, not an operator of it. That
 * sentence still decides the whole inference half of the list: Alia may spend its
 * owner account's balance, see what it can spend it on, and read back what it
 * spent. It may not change where anyone's traffic goes.
 *
 * The delegation half answers a DIFFERENT question, and running the two together
 * is how a consumer's scope list quietly becomes an operator's. Delegation is not
 * an inference capability spelled differently: it decides WHOSE VOICE a request
 * carries, and it reaches the account graph, which nothing in the `inference:*`
 * family touches. So it is argued on its own terms, separately, below.
 *
 * GRANTED — inference:
 *
 *  - `user:read` — the baseline every official application holds; Alia signs
 *    users in with Oxy.
 *  - `inference:invoke` — Alia serves chat. This is the scope that spends the
 *    OWNING ACCOUNT's balance on a request, which is the point of the
 *    integration. Non-privileged: an application can only ever spend the balance
 *    of the account that owns it, and a delegated end-user id is never the
 *    billing principal (ADR 0007).
 *  - `inference:models:read` — Alia renders a model picker and resolves a model
 *    reference before it invokes one. Reading the catalogue is bounded to what
 *    the caller's audience may see; Alia's own audience comes from its
 *    application `type`, not from this scope.
 *  - `inference:usage:read` — two surfaces need it, and both are Alia's own
 *    records: `GET /billing/accounts/:accountId/entitlements`, which is the
 *    entitlement interface Alia's product plans query and which requires exactly
 *    this scope for a service principal, and the per-application usage reports.
 *    A service credential reaches only its own owner account through it.
 *  - `inference:routing:read` — Alia has to be able to say WHICH routing profile
 *    served a request when a user reports a slow or wrong answer. Describing
 *    where a request would go is not deciding it, and an app that cannot see the
 *    catalogue cannot debug its own latency.
 *  - `capabilities:read` — Alia builds its tool catalogue and service context
 *    from Oxy's capability registry before each agent run. Oxy authorises that
 *    read from the effective credential/application scope intersection, so the
 *    application itself must hold this scope as well as its credential.
 *  - `clarity:search` — Alia's web search tool IS a Clarity search: the
 *    assistant's "search the web" and its research runs query Clarity's index
 *    with the service token. Without the scope Clarity refuses every query
 *    (`The clarity:search scope is required`) and the assistant answers from
 *    memory while reporting "Search failed". Non-privileged.
 *  - `clarity:index` — Alia's page reader IS a Clarity resolve: `webScraper`
 *    and the browser's `goto` call `POST /v1/resolve`, which returns the page
 *    when Clarity has it and otherwise queues its crawl — and queuing a crawl
 *    is `clarity:index`. Without it every page read fails ("Reading web page
 *    failed"). It crawls public URLs on Alia's own account and quota, never
 *    anyone else's. Non-privileged. `clarity:sites:manage` stays withheld:
 *    Alia registers no site of its own.
 *
 * GRANTED — delegation and coordination. ALL THREE ARE STAFF-GATED
 * ({@link PRIVILEGED_APPLICATION_SCOPES}), so none is self-grantable by the
 * application's owner and this canonical seed — run by staff — is the supported
 * way to hold them:
 *
 *  - `acting-as:offline` — Alia's backend does work for a user OUTSIDE a request
 *    that user made: an agent run, a scheduled job, an inbound message to a bot
 *    its owner registered. Without this scope a service token can act only as
 *    Alia ITSELF, so that work is indistinguishable from work Alia did for its
 *    own account. `GET /internal/service-acting-as/verify` is what reads it, and
 *    it answers `authorized: false` for any application that does not hold it —
 *    the capability is unreachable rather than merely unauthorized.
 *
 *    Also CONSENT-REQUIRED ({@link USER_CONSENT_REQUIRED_SCOPES}), and that is
 *    the half that matters to the person on the other end: the user is asked, a
 *    revocable `app_grants` row is written, and Alia lands in "Connected apps"
 *    where they can take it back. Being first-party buys no exemption — a
 *    trusted application records no grant row otherwise, which would leave the
 *    verify endpoint with nothing to read.
 *  - `accounts:act-as-session` — Alia runs agents that ARE accounts rather than
 *    labels. An agent bound to a `bot` account has to speak with that account's
 *    voice everywhere in the ecosystem, and `POST /internal/accounts/:id/service-switch`
 *    mints the session that lets it. Deliberately NOT consent-required, for the
 *    reason recorded on {@link USER_CONSENT_REQUIRED_SCOPES}: that lane never
 *    reads an `app_grants` row for this scope, so a screen would name the wrong
 *    person and authorise nothing.
 *
 *    Holding it authorises NOTHING on its own, which is what makes it safe at
 *    the ceiling: the mint additionally requires a human who holds
 *    `account:act_as` over the target account. Alia can become a managed account
 *    somebody delegated to it, and no other account in the ecosystem.
 *  - `capability-tickets:issue` — Alia is THE coordinator ADR 0018 describes:
 *    "a general request lets Alia select among eligible actors", and each
 *    internal subaction then runs on a short-lived `CapabilityTicket` Oxy
 *    issues. The scope travels with the `agency:coordinate` capability on
 *    Alia's spec below, and neither is any use without the other: every
 *    coordinator route in `routes/capabilities.ts` — `GET /catalogs`,
 *    `POST /capability-map`, `POST /tickets` — asks for a scope AND that
 *    capability, and `evaluateCapabilityAuthority` re-reads both, live, from
 *    the application and credential rows before every ticket. Without them
 *    Alia's tool discovery answers `403 missing_application_capability`, which
 *    is what production has logged since 2026-09-11, and no Oxy app tool
 *    reaches an agent run at all.
 *
 *    What bounds it is that Alia cannot choose what a ticket is FOR. A ticket
 *    is minted only against an execution authorization a signed-in person
 *    created (`POST /execution-authorizations`, a USER route), who holds
 *    `account:act_as` over both the grant owner and the effective account, and
 *    which names this exact coordinator application AND credential. Issuance
 *    then re-checks, live, that the requester still holds that authority, that
 *    the tool is in the app's registered catalog and exposed `internal`, the
 *    resource type, the account's denied capabilities, the delegation grant,
 *    limits and autonomy — any of which revoked in the meantime denies the
 *    step. What comes back lives sixty seconds and is bound to one audience,
 *    resource, actor, effective account, tool, `jti` and `runId`; the
 *    receiving app verifies all of it and introspects before the effect. The
 *    capability map it reads names tools, not content — "coordinating an agent
 *    does not grant Alia read access to content only that agent can access".
 *    Alia can carry out, one bounded step at a time, what a person authorised
 *    it to coordinate, and nothing else.
 *
 * GRANTED — files (ADR 0043). Alia's skill bundles and show covers move out of
 * its own bucket into Oxy Files (rollout stage 4), and a person's uploads to a
 * chat are that PERSON's files. All four write scopes are staff-gated on Oxy's
 * own applications (D11), which is why this canonical seed carries them:
 *
 *  - `files:read` — read back the metadata of a file Alia was handed
 *    (`/assets/service/by-ids`), to check whose it is before attaching it.
 *  - `files:app:write` / `files:app:delete` — store, list, re-publish and
 *    remove files the ALIA APPLICATION owns (a skill bundle, a show cover).
 *    Oxy's own application, so not metered (D2); its files are observed by the
 *    per-application growth alert instead.
 *  - `files:references:write` — record which agent, skill or message uses which
 *    file (D4), so a file nothing uses any more is collected (D5) and a takedown
 *    reaches Alia (D9/D10).
 *  - `files:user-media:write` — store a file as owned by the PERSON it belongs
 *    to (an attachment they sent), never as Alia's.
 *  - `files:linked:read` — read back the bytes of a person's file Alia stored
 *    for them (or one they attached to Alia), private ones included, while
 *    they have not revoked Alia's access (ADR 0043 stage 4c). Not privileged:
 *    the person's consent per file is the bound, not the token.
 *
 * WITHHELD, each for its own reason rather than by omission:
 *
 *  - `inference:routing:write` — STAFF-GATED (`PRIVILEGED_APPLICATION_SCOPES`).
 *    Routing profiles are catalogue objects the platform serves every tenant
 *    from, so holding this would let Alia repoint traffic that is not its own.
 *    Being first-party is not an argument for it: the whole reason the scope is
 *    privileged is that the object is shared, and Alia is one tenant of it.
 *    Routing policy for Alia's traffic is set BY Oxy, on Alia's behalf, through
 *    the staff surface — which is the same answer for every other consumer.
 *  - `inference:providers:write` — STAFF-GATED, and the most consequential scope
 *    in the family: it manages provider connections, BYOK credentials included.
 *    Alia neither holds nor rotates provider secrets under this integration;
 *    that is precisely the responsibility workstream 14 moves OFF Alia ("deprecate
 *    Alia-owned developer keys and provider billing"). Granting it back would
 *    re-create the thing being removed.
 *  - `inference:providers:read` — NOT privileged, and withheld anyway, because
 *    Alia has no use for it. It describes provider and deployment connections;
 *    the one provider fact Alia surfaces is which provider served a given
 *    request, and the edge already returns that on every response as
 *    `X-Oxy-Provider`. A scope granted "in case" is authority nobody re-examines,
 *    and this one is self-grantable — it can be added the day a surface needs it,
 *    by the application's own owner, with no staff round trip.
 *
 * Nothing outside the `inference:*` family, `user:read`, `capabilities:read`,
 * `clarity:search`, `clarity:index`, those three delegation and coordination
 * scopes and the six file scopes is granted. Alia is not a federation peer, does not move ethos,
 * writes no signals, sends no notifications and touches no follow graph.
 *
 * These privileged entries — now eight: `capabilities:read`, the three
 * delegation scopes and the four file write scopes above —
 * are why `__tests__/seedOxyApplicationsSpecs.test.ts` pins the privileged subset
 * BY NAME instead of asserting it is empty. "Alia holds no staff-gated scope of
 * any family" was a real gate, not a formality, so the replacement has to bite in
 * the same place: a FIFTH privileged scope appearing here must fail the suite, and
 * a named one going missing must fail it too. What changed is the decision, not
 * whether one is enforced.
 */
export const ALIA_APPLICATION_SCOPES: readonly ApplicationScope[] = [
  'user:read',
  'inference:invoke',
  'inference:models:read',
  'inference:usage:read',
  'inference:routing:read',
  'capabilities:read',
  'clarity:search',
  'clarity:index',
  'acting-as:offline',
  'accounts:act-as-session',
  'capability-tickets:issue',
  'files:read',
  'files:app:write',
  'files:app:delete',
  'files:references:write',
  'files:user-media:write',
  'files:linked:read',
];

/**
 * The scopes over files an Oxy product owns or uses (ADR 0043 D11), for an
 * application whose own content moves into Oxy Files: read a file's metadata
 * back (`files:read`), store and remove the APPLICATION's own files
 * (`files:app:write`, `files:app:delete` — Oxy's own application, not metered,
 * D2) and record which of its records use which file (`files:references:write`,
 * D4). Every write scope here is staff-granted on a first-party application,
 * which is what this canonical seed is.
 */
const PRODUCT_FILE_SCOPES = [
  'files:read',
  'files:app:write',
  'files:app:delete',
  'files:references:write',
] as const satisfies readonly ApplicationScope[];

/**
 * The username of the project account Alia's application is owned by, and
 * therefore the cost centre its spend books to.
 *
 * Equal to the cost centre's slug by construction — `seed-internal-cost-centers.ts`
 * uses the slug as the account's username, so the two identifiers cannot drift.
 */
export const ALIA_OWNER_ACCOUNT_USERNAME = 'alia-production-chat';

/** New identities: seed these exact entries before provisioning their activity lanes. */
/** GoWay public sign-in identity; registration is an explicit operator step. */
export const GOWAY_APPLICATION_ID = '73176d04c3654667138c23ec';
export const NILO_APPLICATION_ID = 'ed143b1b58d60eab417f7d5c';
export const MEDIA_WORKER_APPLICATION_ID = '71ea45cf97451563762ead13';
/** Astro, Oxy's browser: a public sign-in client, so it can read the person's Nilo calendar. */
export const ASTRO_APPLICATION_ID = 'c08f19e22ae6e86eb1d50361';
/** Dropsea (formerly Stash), photos and files by Oxy at dropsea.net: a public sign-in client. */
export const DROPSEA_APPLICATION_ID = '2610719657aed033b3a5a505';

/**
 * Willo's backend service-activity principal. First credential this
 * application has ever needed — `requireOxyAuth`/`getRequiredOxyUserId`
 * validate end-user bearer tokens against api.oxy.so directly and need no
 * service credential of their own, so this exists solely for ecosystem
 * activity.
 */
export const WILLO_APPLICATION_ID = 'b043569d14d358371cb545b5';

/** Exact opaque identity of the Kaana control/data-plane application. */
export const KAANA_APPLICATION_ID = '68b7c4e19f2a6d0e3c8b5174';

/** Exact opaque identity verified against the active production Alia row. */
export { ALIA_APPLICATION_ID } from '../config/firstPartyApplications';
import { ALIA_APPLICATION_ID } from '../config/firstPartyApplications';

/**
 * Gemies (gemies.ai), the agent platform split out of Alia on 2026-11-12
 * (OxyHQ/Gemies ADR 0034). A new identity, so the seed mints it with this exact
 * id rather than by name.
 */
export const GEMIES_APPLICATION_ID = 'a419815f0a04c0442edebc8a';

/**
 * The operator keys the Gemies backend checks (ADR 0056); Gemies' own constant must
 * stay equal. Declared on both entries: the backend attests and asks as the
 * application registered as Alia (`6a2f…`) until its cut-over, and as Gemies after it.
 */
export const GEMIES_OPERATOR_PERMISSIONS: readonly FirstPartyOperatorPermission[] = [
  {
    key: 'support.operate',
    description: 'Answer and manage customer support tickets',
    heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
  },
];

/**
 * What the Gemies backend does for the people who use their gemies (ADR 0066).
 * Each one hangs off a feature the person can turn off in Gemies (a channel
 * disconnected, email alerts switched off, a reminder deleted).
 */
export const GEMIES_ACTS_FOR_PEOPLE: readonly FirstPartyDelegation[] = [
  {
    on: platformReceiver('product-credits'),
    effect: 'write',
    purpose: 'Uses your shared Oxy One credits when a gemie works for you.',
  },
  {
    on: platformReceiver('files'),
    effect: 'write',
    purpose: 'Keeps what you send to your gemies, and what they make for you, in your files.',
  },
  {
    on: platformReceiver('tools'),
    effect: 'write',
    purpose:
      'Uses your Oxy apps when you ask a gemie to, or when a gemie works for you on its own.',
  },
  {
    on: platformReceiver('credit-packs'),
    effect: 'write',
    purpose: 'Starts the credit purchase you ask for and checks that it was paid.',
  },
];

/** Exact opaque identity already assigned to Homiio in production. */
export const HOMIIO_APPLICATION_ID = '6a2f851751b784a86fd0e922';

/**
 * Clarity's two applications, pinned by id (`config/firstPartyApplications.ts`):
 * Oxy's resource-authority routes and Clarity's API (`clarity-identity.ts`)
 * match the backend's byte for byte.
 */
export { CLARITY_APPLICATION_ID, CLARITY_BACKEND_APPLICATION_ID };
/** Clarity's own project account: both applications' owner and its cost centre. */
export const CLARITY_OWNER_ACCOUNT_USERNAME = 'clarity';

/**
 * The platform owner: the root `oxy` account every official application is owned
 * by unless it declares `ownerAccountUsername` (`seed-oxy-applications.ts` reads
 * it from `OXY_USERNAME`, default this).
 */
export const PLATFORM_OWNER_ACCOUNT_USERNAME = 'oxy';

/** Exact opaque identity read back from the active production Mention row. */
export const MENTION_APPLICATION_ID = '6a2f851751b784a86fd0e916';

/**
 * Exact opaque identity already assigned to Allo in production: the application Allo's backend
 * attests as (OxyHQ/Allo `packages/backend/src/config/oxyApplication.ts`). Pinned so its registry entry can declare what
 * Allo's backend does for people (ADR 0066): only an entry with its exact id may.
 */
export const ALLO_APPLICATION_ID = '6a2f851751b784a86fd0e92b';

/**
 * Mention's backend task identity (its ECS task role's workload binding and the
 * credential materialised from it), read back from production. The scope seed
 * may widen this binding with the application's own scopes.
 */
export const MENTION_TASK_WORKLOAD_IDENTITY = {
  bindingId: '01a0b40a-9739-7703-a154-428dd51d15bb',
  credentialId: 'wl_d61be5cd068abb658ed4d193',
  subject: 'arn:aws:iam::237343248947:role/oxy-mention-task',
} as const;

/**
 * Oxy Move (move.oxy.so) — the first-party migrator. A new identity, so the
 * seed mints it with this exact id rather than by name.
 */
export const OXY_MOVE_APPLICATION_ID = '4bac8f1baed68fd02d65d592';

/** Syra's application (its deployed id, as `GET /auth/oauth/client/:clientId` answers it). */
export const SYRA_APPLICATION_ID = '6a2f851751b784a86fd0e93d';

/** Vibbr's application (vibbr.co), registered in the Console before it was declared here. */
export const VIBBR_APPLICATION_ID = '01a1fab5-34d0-7822-8f7f-3badac2cbbb7';

/** Peable's application, the receiving audience of its payments API (`oxy-service:<id>`). */
export const PEABLE_APPLICATION_ID = '6a2f851751b784a86fd0e958';
/**
 * Oxy Accounts (`accounts.oxy.so`), the production row's id, read back by the
 * dry-run `seed-oxy-applications.yml` run 50400225046 (ONLY_APPS "Oxy Accounts").
 * Pinned so the entry can declare `commerce` (ADR 0076): Oxy One is sold here
 * with the person's own session (Peable ADR 0028), in phase 3.
 */
export const OXY_ACCOUNTS_APPLICATION_ID = '6a2f851651b784a86fd0e8d1';
/**
 * The Oxy Accounts operator key a moderation deletion's operator must hold
 * (`scripts/moderation-delete-accounts.ts`, ADR 0056).
 */
export const ACCOUNTS_MODERATE_PERMISSION = 'accounts.moderate';

/**
 * The official Oxy ecosystem apps that integrate Oxy auth.
 * `name` is the idempotency key (with createdByUserId=oxyId) — DO NOT rename
 * casually, a rename creates a new Application rather than updating one.
 *
 * `redirectUris` are OAuth redirect URIs. Trust derivation
 * (`dynamicOriginRegistry`, FedCM approved clients) keys on the ORIGIN of each
 * URI, so web apps register their apex origin as the redirect surface; native
 * apps register their deep-link schemes.
 */
/** Dedicated central subscription seller identity; never reuse Inbox's base task binding. */
export const OXY_CENTRAL_BILLING_APPLICATION_ID = 'e3d486b7-e529-4ba5-bf2f-63a20c6b948a';
export const OXY_CENTRAL_BILLING_SPEC: SeedAppSpec = {
  id: OXY_CENTRAL_BILLING_APPLICATION_ID,
  // Shown as "Oxy": the seller of Oxy's own subscriptions. Renamed from "Oxy Central
  // Billing" by migration 0282; the id and workload binding are what identify it.
  name: 'Oxy',
  description:
    'Internal Oxy product subscription billing through Peable under its dedicated workload identity.',
  type: 'internal',
  redirectUris: [],
  scopes: [],
  publicClient: false,
};

export const OXY_PROFILE_REGISTRAR_APPLICATION_ID = 'dce95bde-49ef-4f05-83b3-c4d390b322ea';
export const OXY_PROFILE_REGISTRAR_SPEC: SeedAppSpec = {
  id: OXY_PROFILE_REGISTRAR_APPLICATION_ID,
  name: 'Oxy Profile Catalogue Registrar',
  description:
    'Internal canonical profile catalogue registrar; no user sign-in or workload binding.',
  type: 'internal',
  redirectUris: [],
  scopes: ['catalogs:write'],
  capabilities: [catalogApplicationCapability('oxy')],
  publicClient: false,
};

export function requiresPublicSeedCredential(spec: SeedAppSpec): boolean {
  return spec.publicClient !== false;
}

export const SEED_APPS: SeedAppSpec[] = [
  OXY_CENTRAL_BILLING_SPEC,
  OXY_PROFILE_REGISTRAR_SPEC,
  {
    id: KAANA_APPLICATION_ID,
    name: 'Kaana',
    description: 'Official Kaana inference data plane and BYOK credential validator.',
    websiteUrl: 'https://kaana.ai',
    type: 'internal',
    redirectUris: [],
    scopes: ['inference:byok:validate'],
    capabilities: [KAANA_PROVIDER_CREDENTIAL_VALIDATOR_CAPABILITY],
  },
  // ── OxyHQServices first-party web apps (CF Pages) ──
  {
    id: OXY_ACCOUNTS_APPLICATION_ID,
    name: 'Oxy Accounts',
    trustedPublishers: [otaPublisher('OxyHQ/oxy', '973881060')],
    description: 'Official Oxy account management app (My Account).',
    websiteUrl: 'https://accounts.oxy.so',
    webOrigins: ['https://accounts.oxy.so'],
    type: 'first_party',
    redirectUris: ['https://accounts.oxy.so'],
    // Checked by `scripts/moderation-delete-accounts.ts`: the operator a
    // moderation deletion is attributed to must hold it, live, at plan time and
    // before each deletion.
    operatorPermissions: [
      {
        key: ACCOUNTS_MODERATE_PERMISSION,
        description:
          'Delete spam, junk and abusive accounts through the account-deletion workflow (scripts/moderation-delete-accounts.ts).',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
    ],
  },
  {
    name: 'Oxy Console',
    description: 'Official Oxy developer console (Cloud).',
    websiteUrl: 'https://console.oxy.so',
    webOrigins: ['https://console.oxy.so'],
    type: 'first_party',
    redirectUris: ['https://console.oxy.so'],
  },
  {
    id: INBOX_APPLICATION_ID,
    // The product's name in production (the row at this id is named "Inbosh"); the seed refuses a spec whose
    // name differs from the row at its exact id, so the spec follows production.
    name: 'Inbosh',
    actsForPeople: [
      {
        on: platformReceiver('product-access'),
        effect: 'read',
        purpose: 'Checks whether your Oxy One plan includes Inbox Plus.',
      },
      // oxy-api attests as this application (its task role's workload
      // binding), so the aid reviews it opens are declared here (ADR 0072).
      {
        on: CROWDSOURCE_APPLICATION_ID,
        effect: 'write',
        purpose: 'Sends the aid review you ask for to a jury and brings back its answer.',
      },
    ],
    trustedPublishers: [otaPublisher('OxyHQ/Inbox', '1329784826')],
    description: 'Official Oxy email app.',
    websiteUrl: 'https://inbo.sh',
    // Inbosh moves to inbo.sh; inbox.oxy.so stays registered while it redirects there.
    // TEMPORARY: beta.inbo.sh is the beta host of the new Bloom web app (OxyHQ/Inbox `bloom`,
    // deploy-web-beta.yml); remove it from both lists when the app moves to inbo.sh and the
    // beta host is retired (the cutover).
    webOrigins: ['https://inbox.oxy.so', 'https://inbo.sh', 'https://beta.inbo.sh'],
    oxyosDesktopEntryIds: ['so.oxy.inbox'],
    type: 'first_party',
    redirectUris: ['https://inbox.oxy.so', 'https://inbo.sh', 'https://beta.inbo.sh'],
    scopes: ['user:read', 'inference:invoke', 'catalogs:write', 'capability-events:publish'],
    capabilities: [catalogApplicationCapability('inbox')],
  },
  {
    name: 'Oxy Auth',
    description: 'Official Oxy authentication app and third-party OAuth Identity Provider.',
    websiteUrl: 'https://auth.oxy.so',
    webOrigins: ['https://auth.oxy.so'],
    type: 'first_party',
    // The auth app is the third-party OAuth IdP, the browser bridge and the
    // page an email sign-in link opens (ADR 0030), and it consumes
    // Sign-in-with-Oxy as its own Relying Party, so it registers its own origin
    // as the redirect surface.
    redirectUris: ['https://auth.oxy.so'],
  },
  // ── Ecosystem first-party apps ──
  {
    id: MENTION_APPLICATION_ID,
    name: 'Mention',
    // ADR 0076: Mention sells its paid Boost on the Oxy merchant, in its own scope.
    commerce: { merchant: 'oxy', app: 'mention' },
    // ADR 0066: what Mention's backend does for the people who use it.
    actsForPeople: [
      {
        on: platformReceiver('files'),
        effect: 'write',
        purpose: 'Keeps the media you post, and what you import, in your files.',
      },
      {
        on: platformReceiver('follows'),
        effect: 'read',
        purpose: 'Reads the topics you follow to shape what Mention shows you.',
      },
      {
        on: platformReceiver('privacy'),
        effect: 'read',
        purpose: 'Hides the people you blocked or restricted from what Mention shows you.',
      },
      {
        on: platformReceiver('safety'),
        effect: 'read',
        purpose:
          'Checks your privacy and safety settings before showing or publishing posts for you.',
      },
      {
        on: platformReceiver('tools'),
        effect: 'read',
        purpose: 'Reads your Oxy profile graph to recommend people you may know.',
      },
      {
        on: platformReceiver('product-access'),
        effect: 'read',
        purpose: 'Checks Mention Plus for your insights and ethos badge appearance.',
      },
      {
        on: platformReceiver('mention-boost'),
        effect: 'write',
        purpose: 'Reads your Business Boost credit and spends it on the posts you boost.',
      },
      {
        on: PEABLE_APPLICATION_ID,
        effect: 'write',
        purpose:
          'Opens, checks and refunds the Boost and tip payments you ask for, links your wallet to receive tips, and reads your membership receipts.',
      },
      {
        on: platformReceiver('app-profiles'),
        effect: 'write',
        purpose: 'Saves the name, picture, bio and links you set for your Mention profile.',
      },
      {
        // The one-shot move of a Mention channel to Allo (Allo ADR 0004 §8): Mention finds or
        // creates the account's Allo channel and publishes its posts there, acting for the
        // channel account with the person who operates it as the requester; then it follows
        // that Allo channel for each person who followed the channel on Mention, acting for
        // that person themselves (Allo takes it on its follow route for the person alone).
        on: ALLO_APPLICATION_ID,
        effect: 'write',
        purpose:
          'Moves a Mention channel you run to Allo, and follows it on Allo for you if you followed it on Mention.',
      },
    ],
    // @mention, the organization Mention Watch's film catalog is stored in (its posts and files).
    contentAccountIds: ['6a4341961ad60df36c187337'],
    trustedPublishers: [otaPublisher('OxyHQ/Mention', '899773466')],
    description: 'Official Oxy social media app with fediverse support.',
    websiteUrl: 'https://mention.org',
    // mention.org is Mention's primary domain (live since 2026-12-11); mention.earth stays registered
    // forever (it also authorises Mention's federation signing, see
    // credentialDomainCache), so it is never removed or retired.
    webOrigins: ['https://mention.earth', 'https://mention.org'],
    // Mention erases a deleted Oxy account's data on this push (OxyHQ/Mention#1169),
    // and reconciles from GET /account-events when it misses one.
    webhookUrl: 'https://api.mention.earth/webhooks/oxy/account-events',
    type: 'first_party',
    redirectUris: ['https://mention.earth', 'https://mention.org'],
    // The Bloom web app's beta host, retired once the app ran on mention.org (2026-12-11).
    retiredRedirectUris: ['https://beta.mention.org'],
    // Mention federates: its service credential signs HTTP-Signatures and
    // resolves federated users. The mint intersects credential scopes with these
    // app scopes, so the app MUST carry federation:write for the credential's
    // federation:write to survive. files:write is needed for federated-media S3
    // caching (POST /assets/service/cache); files:read for reading cached assets
    // back (GET /assets/service/*). signals:write lets Mention push cross-app
    // recommendation signals (interest + interaction-affinity edges) — the
    // credential already carries it, so the app MUST declare it or the mint's
    // intersection drops it.
    scopes: [
      'user:read',
      // Own bounded classifier authority; no internal trust/funding or routing administration.
      'inference:invoke',
      'inference:usage:read',
      'files:read',
      'files:write',
      'federation:write',
      'signals:write',
      'catalogs:write',
      'capabilities:read',
      'capability-audit:write',
      // Mention publishes its own job listings to Clarity's index
      // (`clarity.jobs.ingest`) and resolves shared links through it
      // (`/v1/resolve`), which are `clarity:index`; the employer's place picker
      // and job discovery read `clarity:search`. The credential carried
      // neither, so every one of those calls has been failing closed — job
      // sync, link previews and the place lookup alike.
      'clarity:search',
      'clarity:index',
      // Clarity only indexes a listing whose host is a site the account has
      // verified, so Mention registers mention.earth as its own Clarity site
      // (`POST /v1/sites`) against the Oxy-verified domain. Without it every
      // job ingest is refused with `The listing host is not a verified Clarity
      // site owned by this account`.
      'clarity:sites:manage',
      // I05 foreground only: requester session and read-only tools remain independently checked.
      'capability-tickets:issue',
      // ADR 0043: the GIF library moves out of the evictable federation cache
      // into files the MENTION APPLICATION owns (`files:app:write`; Oxy's own,
      // so not metered — D2), and every post records the media it shows
      // (`files:references:write`, D4) so a takedown or a deletion reaches
      // Mention (D9) and a file no post uses is collected (D5).
      'files:app:write',
      'files:references:write',
    ],
    capabilities: [
      catalogApplicationCapability('mention'),
      AGENCY_COORDINATE_CAPABILITY,
      // `profile.updated` account events (OxyHQ/oxy#2602): Mention's webhook verifies with `verifyEvent`, acknowledges (2xx)
      // an event it does not know and drops its cached profile on this one.
      PROFILE_EVENTS_APPLICATION_CAPABILITY,
    ],
  },
  {
    // Vibbr (events and tickets, vibbr.co). The id of the application already registered in the
    // Console (`GET /auth/oauth/client/<its public client id>` answers it). It was registered there
    // by a person, so `adoptFromCreatorUsername` lets the seed take over that row, keeping the
    // client id Vibbr ships, instead of refusing it or minting a second one.
    id: VIBBR_APPLICATION_ID,
    adoptFromCreatorUsername: 'nate',
    name: 'Vibbr',
    // ADR 0066: what Vibbr's backend does for the people who use it. Nothing is declared until
    // a feature needs it; federation (organizers as their Oxy accounts, ADR 0002 in OxyHQ/Vibbr)
    // adds its entry in the change that ships the code using it.
    description: 'Events and tickets: discover, buy, resell and organize.',
    websiteUrl: 'https://vibbr.co',
    webOrigins: ['https://vibbr.co'],
    type: 'first_party',
    redirectUris: [
      'https://vibbr.co/__oxy/sso-callback',
      'https://www.vibbr.co/__oxy/sso-callback',
      'http://localhost:8081/__oxy/sso-callback',
    ],
    scopes: ['user:read'],
  },
  {
    id: HOMIIO_APPLICATION_ID,
    name: 'Homiio',
    // ADR 0066.
    actsForPeople: [
      {
        on: platformReceiver('files'),
        effect: 'write',
        purpose:
          'Keeps the photos and documents of your homes, leases and applications in your files.',
      },
      {
        on: platformReceiver('product-access'),
        effect: 'read',
        purpose: 'Checks whether your Oxy One plan includes Homiio Plus.',
      },
    ],
    trustedPublishers: [otaPublisher('OxyHQ/Homiio', '950615787')],
    description: 'Official Oxy real estate platform.',
    websiteUrl: 'https://homiio.com',
    webOrigins: ['https://homiio.com'],
    type: 'first_party',
    // Web and native explicit re-consent callbacks. The custom scheme is
    // intentionally exact: PKCE + state bind the native return, and neither the
    // seed nor the SDK accepts a wildcard, whitespace-normalized or substitute
    // scheme.
    redirectUris: ['https://homiio.com', 'homiio://oauth/consent'],
    // Homiio awards Oxy Trust on lease lifecycle events via its service credential.
    // `ethos:write` is staff-gated — the seed script grants it to official apps.
    // - The `homiio` capability catalog (Alia ADR 0020, Homiio docs/sindi.md):
    //   Homiio's API registers it at startup (`catalogs:write`, `catalog:homiio`)
    //   and serves its internal MCP to Alia, re-authorising and auditing each
    //   ticket (`capabilities:read`, `capability-audit:write`); its public OAuth
    //   MCP is mcp.homiio.com. Sindi is an ordinary Alia agent that reaches
    //   Homiio through that catalogue, so Homiio holds no inference or
    //   acting-as authority of its own (ADR 0042 retired the native lane).
    // - Neutral company ingestion (docs/identity/organization-directory.md): the
    //   Homiio WORKER's attested role imports source-stable companies into the
    //   `homiio` namespace (`organizations:import`, `organizations:import:homiio`).
    // ADR 0043: Homiio's own bucket (and its ~950 orphans) ends — listing
    // photos a person uploads are THAT person's (`files:user-media:write`),
    // platform artwork is the Homiio application's own (PRODUCT_FILE_SCOPES),
    // and every listing records the files it shows (references). Stage 4c: a
    // person's private documents Homiio stored for them are read back with
    // `files:linked:read`, bounded by that person's per-file consent.
    scopes: [
      'user:read',
      'ethos:write',
      'organizations:import',
      'catalogs:write',
      'capabilities:read',
      'capability-audit:write',
      ...PRODUCT_FILE_SCOPES,
      'files:user-media:write',
      'files:linked:read',
    ],
    capabilities: [
      catalogApplicationCapability('homiio'),
      organizationImportApplicationCapability('homiio'),
    ],
    operatorPermissions: [
      {
        key: 'homiio.scraper.operate',
        description:
          'Run, inspect and clean up the external listing ingestion tooling (/api/scraper).',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
    ],
  },
  {
    id: CLARITY_APPLICATION_ID,
    name: 'Clarity',
    trustedPublishers: [otaPublisher('OxyHQ/Clarity', '1201755585')],
    description: 'Official Clarity product client',
    websiteUrl: 'https://clarity.surf',
    webOrigins: ['https://clarity.surf', 'https://clarity.oxy.so'],
    type: 'first_party',
    redirectUris: ['https://clarity.surf', 'https://clarity.oxy.so', 'clarity://'],
    scopes: ['user:read'],
    // Clarity's spend is reported on its own line (`internalCostCenterSpecs.ts`).
    ownerAccountUsername: CLARITY_OWNER_ACCOUNT_USERNAME,
  },
  {
    id: ALLO_APPLICATION_ID,
    name: 'Allo',
    // ADR 0066: what Allo's backend does for the people who use it.
    actsForPeople: [
      {
        on: platformReceiver('product-access'),
        effect: 'read',
        purpose: 'Checks Allo Plus for the original-quality photos and videos you send in chats.',
      },
      {
        on: platformReceiver('app-profiles'),
        effect: 'write',
        purpose: 'Saves the bio you set for your Allo profile.',
      },
    ],
    trustedPublishers: [otaPublisher('OxyHQ/Allo', '1097863886')],
    description: 'Official Oxy encrypted messaging app.',
    websiteUrl: 'https://allo.you',
    webOrigins: ['https://allo.you'],
    oxyosDesktopEntryIds: ['so.oxy.allo'],
    type: 'first_party',
    // One redirect URI, because Allo has one hostname. `https://allo.oxy.so`
    // was the second until that alias was retired (Allo #128): its DNS record is
    // deleted and it no longer resolves, so leaving it registered would keep a
    // redirect target that can never be reached but is still accepted here.
    redirectUris: ['https://allo.you'],
  },
  {
    id: ALIA_APPLICATION_ID,
    name: 'Alia',
    trustedPublishers: [otaPublisher('OxyHQ/Alia', '1134050651')],
    description: 'Official Oxy AI platform (chat app, console, gateway).',
    websiteUrl: 'https://alia.onl',
    webOrigins: ['https://alia.onl'],
    // Alia remains `internal` because rollout/canary gates distinguish the agent
    // runtime from customer-facing official products. Catalogue availability no
    // longer carries an Alia-specific identity: both `first_party` and `internal`
    // applications may consume reviewed `platform_internal` Kaana routes.
    // `computeSeedApplicationPlan` derives `isInternal` from this field, so the
    // flag follows without a second declaration.
    type: 'internal',
    redirectUris: ['https://alia.onl'],
    // See ALIA_APPLICATION_SCOPES for the grant and, more importantly, for the
    // argument against each scope NOT granted.
    scopes: [...ALIA_APPLICATION_SCOPES],
    // ADR 0018's coordinator. Paired with `capability-tickets:issue` above —
    // the coordinator routes require both, and the argument for holding them
    // is recorded there, once. Capabilities are UNIONed, never stripped.
    capabilities: [AGENCY_COORDINATE_CAPABILITY],
    // ADR 0066. The Gemies backend attests as this application (role
    // `oxy-alia-task`) until its cut-over: what gemies do for the person who
    // uses them, in the foreground and in the background, with no task.
    actsForPeople: GEMIES_ACTS_FOR_PEOPLE,
    operatorPermissions: GEMIES_OPERATOR_PERMISSIONS,
    // Alia's spend has to appear on its own line in the cost-centre report, so
    // it is owned by its own project account rather than by the platform owner
    // every other official app shares. See `ownerAccountUsername`.
    ownerAccountUsername: ALIA_OWNER_ACCOUNT_USERNAME,
  },
  {
    // Gemies (OxyHQ/Gemies ADR 0034): the agent platform split out of Alia — the
    // same backend and database, renamed, with its API at api.gemies.ai. Alia
    // becomes one official gemie and the Alia app a client of this API. This
    // entry only ADDS the identity; Alia's entry above keeps every authority it
    // has until the cut-over moves it (coordinator lane, billable product).
    id: GEMIES_APPLICATION_ID,
    name: 'Gemies',
    trustedPublishers: [otaPublisher('OxyHQ/Gemies', '1455023899')],
    description: 'Official Oxy agent platform: create your Gemies and let them work together.',
    websiteUrl: 'https://gemies.ai',
    // TEMPORARY: beta.gemies.ai is the beta host of the new Bloom web app; remove it from both
    // lists when the app moves to gemies.ai and the beta host is retired.
    webOrigins: ['https://gemies.ai', 'https://beta.gemies.ai'],
    // The agent runtime, so the same internal rollout tier as Alia (see there).
    type: 'internal',
    redirectUris: ['https://gemies.ai', 'https://beta.gemies.ai'],
    // The same backend under a new name holds exactly Alia's argued set; the
    // argument for each scope, and against each one withheld, is
    // ALIA_APPLICATION_SCOPES's.
    scopes: [...ALIA_APPLICATION_SCOPES],
    // One product, one line in the cost-centre report: Gemies's spend is the
    // spend Alia's backend books today, so it is owned by the same project
    // account until the billable product is renamed (as Clarity's client and
    // backend share theirs).
    ownerAccountUsername: ALIA_OWNER_ACCOUNT_USERNAME,
    // ADR 0056: Gemies's operator keys are declared here, held by the owning
    // organization's roles.
    operatorPermissions: GEMIES_OPERATOR_PERMISSIONS,
    actsForPeople: GEMIES_ACTS_FOR_PEOPLE.filter(
      (declaration) => declaration.on === platformReceiver('product-credits'),
    ),
    // Alia, the official gemie everybody uses (Gemies ADR 0034 §2): `@alia`, the
    // account Gemies' `agents` row for her points at. Her look is the row's
    // (`blue_beret`, Gemies' `ALIA_AVATAR`), and her colour the orchid she is
    // drawn in (Bloom's `orchid`, #dd6adc), stored as the hex it is.
    officialBots: [
      {
        username: 'alia',
        displayName: 'Alia',
        bio: "Oxy's assistant, the same one for everybody.",
        color: '#dd6adc',
        character: { preset: 'blue_beret', accessory: 'none' },
      },
      // Oxana, Oxy's support gemie (OxyHQ/Gemies `OXANA_GEMIE_ID`, `lib/support`): the
      // account Gemies' `agents` row for her points at. Unlike Alia she is not a
      // product's agent but Oxy's own, so she lives under the platform owner
      // itself (`oxy`), the account that owns every official application, and
      // not under Gemies' cost-centre project. Her look is the character
      // Gemies' `avatarCharacterFor` gives her row's id (`@oxy.so/contracts`;
      // the look comes from it and her colour, never an uploaded image); her
      // colour is violet, as `#7c3aed`, stored as the hex it is.
      {
        username: 'oxana',
        displayName: 'Oxana',
        bio: "Oxy's support assistant.",
        color: '#7c3aed',
        character: { shape: 'capsule', eyes: 'oval', eyewear: 'none', accessory: 'none' },
        ownerAccountUsername: PLATFORM_OWNER_ACCOUNT_USERNAME,
      },
    ],
  },
  {
    id: SYRA_APPLICATION_ID,
    name: 'Syra',
    // ADR 0066: also when an MCP client asked Syra to generate an episode.
    actsForPeople: [
      {
        on: platformReceiver('files'),
        effect: 'write',
        purpose: 'Keeps your uploads, covers and the episodes Syra makes for you in your files.',
      },
    ],
    trustedPublishers: [otaPublisher('OxyHQ/Syra', '1110776513')],
    description: 'Official Oxy app.',
    websiteUrl: 'https://syra.fm',
    // studio.syra.fm is Syra Studio (packages/studio), which signs in with this
    // same client so one Oxy session covers both surfaces.
    webOrigins: ['https://syra.fm', 'https://studio.syra.fm'],
    type: 'first_party',
    redirectUris: ['https://syra.fm', 'https://studio.syra.fm'],
    // ADR 0043 rollout stage 4: Syra's catalogue artwork moves out of its own
    // bucket into files the SYRA APPLICATION owns, and what a person uploads
    // (a playlist cover) is that person's (`files:user-media:write`). Stage 4c:
    // Syra plays a person's private audio it stored for them through play
    // sessions and reads it back (`files:linked:read`, bounded by the person's
    // per-file consent).
    // - The `syra` capability catalog: Syra's public MCP server
    //   (api.syra.fm/mcp, Syra docs/mcp.md) signs people in through Oxy's MCP
    //   OAuth, and its API registers that catalog at startup (`catalogs:write`,
    //   `catalog:syra`) so Oxy can resolve the resource.
    scopes: [
      'user:read',
      'catalogs:write',
      ...PRODUCT_FILE_SCOPES,
      'files:user-media:write',
      'files:linked:read',
    ],
    capabilities: [catalogApplicationCapability('syra')],
    operatorPermissions: [
      {
        key: 'compliance.review',
        description:
          'Resolve copyright reports and artist claims: takedowns, strikes and handing over contributed artist profiles.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
    ],
  },
  {
    name: 'TNP',
    description: 'Official Oxy alternative DNS/namespace system.',
    websiteUrl: 'https://tnp.network',
    webOrigins: ['https://tnp.network'],
    type: 'first_party',
    redirectUris: ['https://tnp.network'],
  },
  {
    name: 'Oxy Website',
    description: 'Official Oxy / FairCoin marketing website.',
    websiteUrl: 'https://oxy.so',
    type: 'first_party',
    redirectUris: ['https://oxy.so', 'https://fairco.in'],
    // The website's MCP server (website-api.oxy.so/mcp) signs people in through
    // Oxy's MCP OAuth. Its service credential registers the website catalog so
    // Oxy can resolve that resource; introspection needs no further scope.
    // `clarity:search` is what the careers page reads Oxy's open roles with:
    // they are authored in Mention and indexed by Clarity, and the website
    // stores none of them. The mint intersects credential scopes with these, so
    // without it Clarity answers `scope_missing` for every job search.
    // ADR 0043 rollout stage 4: the website's media (post covers, team photos)
    // leaves its own bucket and `storage_cleanups` for files the WEBSITE
    // application owns, referenced by the post or page that shows them.
    scopes: ['user:read', 'catalogs:write', 'clarity:search', ...PRODUCT_FILE_SCOPES],
    capabilities: [catalogApplicationCapability('website')],
    operatorPermissions: [
      {
        key: 'website.content.manage',
        description:
          'Manage the website: newsroom, courses, resources, help, comments, backups, uploads and sales inquiries.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
    ],
  },
  {
    id: PEABLE_APPLICATION_ID,
    name: 'Peable',
    trustedPublishers: [otaPublisher('OxyHQ/Peable', '1265522443')],
    description: 'Official Peable payments app.',
    websiteUrl: 'https://peable.to',
    // Orbit (orbit.peable.to) is Peable's merchant dashboard: a separate web
    // app that signs merchants in with this same application.
    webOrigins: ['https://peable.to', 'https://orbit.peable.to'],
    type: 'first_party',
    redirectUris: ['https://peable.to', 'https://orbit.peable.to'],
    // ADR 0043 D4: Peable records which of its records (a receipt, a
    // merchant logo) use a person's file and reads its metadata back; it owns
    // no files of its own.
    scopes: [
      'user:read',
      'payments:read',
      'payments:write',
      'files:read',
      'files:references:write',
    ],
  },
  {
    name: 'Noted',
    trustedPublishers: [otaPublisher('OxyHQ/Noted', '1275785015')],
    description: 'Official Oxy notes app.',
    websiteUrl: 'https://noted.oxy.so',
    webOrigins: ['https://noted.oxy.so'],
    type: 'first_party',
    redirectUris: ['https://noted.oxy.so'],
    scopes: [
      'user:read',
      'catalogs:write',
      'capabilities:read',
      'capability-audit:write',
      'capability-events:publish',
    ],
    capabilities: [catalogApplicationCapability('noted')],
  },
  {
    name: 'OxyOS',
    description: 'Official Oxy desktop shell for Linux.',
    websiteUrl: 'https://oxy.so/os',
    type: 'first_party',
    // OxyOS holds the person's Oxy session itself (ADR 0058): `oxyos-accountd`
    // signs in naming this public client id and gets the platform credential
    // every OxyOS application's token is minted from. Its own Settings and
    // shell are this application (`self`). No redirect: the sign-in is the
    // login screen's own dialog, native, with no web origin.
    platformHost: 'oxyos',
    redirectUris: [],
    // The retired Tauri WebKit shell's transport origin (OxyOS retired the
    // shell; docs/auth/desktop-public-clients.md).
    retiredRedirectUris: ['tauri://localhost'],
    scopes: [],
  },
  {
    name: 'Authenticator by Oxy',
    description:
      'Official Oxy authenticator app — local TOTP accounts with account-bound cloud sync.',
    type: 'first_party',
    // Authenticator/app.config.js declares this native deep-link scheme. There
    // is no deployed web origin to register or a backend workload to create.
    redirectUris: ['oxyauthenticator://'],
    scopes: [],
  },
  {
    name: 'Commons by Oxy',
    trustedPublishers: [otaPublisher('OxyHQ/oxy', '973881060')],
    description:
      'Official Oxy Commons app — self-sovereign identity wallet and Sign-in-with-Oxy approvals (native).',
    type: 'first_party',
    // Commons is native-only (no web). Its public client id (the credential
    // publicKey) wires into OxyProvider; the redirect surface is the app's two
    // deep-link schemes from packages/commons/app.json, so both are listed.
    redirectUris: ['commons://', 'oxycommons://'],
    capabilities: [IDENTITY_APPROVAL_CAPABILITY],
  },
  {
    name: 'Mercaria',
    trustedPublishers: [otaPublisher('OxyHQ/Mercaria', '1275951600')],
    legacyNames: ['Marketplace'],
    description: 'Official Oxy marketplace app — buy and sell new and secondhand items.',
    websiteUrl: 'https://mercaria.co',
    webOrigins: ['https://mercaria.co'],
    type: 'first_party',
    // Storefront (mercaria.co) + the two first-party admin surfaces that share
    // this client: the store/merchant dashboard and the point-of-sale app.
    // Trust derivation matches the RP by the origin of an approved redirect
    // URI, so each subdomain's origin is listed here.
    redirectUris: [
      'https://mercaria.co',
      'https://dashboard.mercaria.co',
      'https://pos.mercaria.co',
    ],
    // Mercaria owns one canonical capability catalog. Its service credential
    // registers that catalog, validates live capability tickets and records
    // their execution audit; it receives no coordinator or ticket-mint scope.
    // Staff-approved media import stores durable public product photos for the
    // persisted store owner. Ordinary files:write does not authorize that act-as.
    // Platform artwork that belongs to no store (category tiles) is Mercaria's
    // own: `files:app:*` stores, lists, re-publishes and removes files the
    // APPLICATION owns — not metered, Mercaria is Oxy's (ADR 0043 D2) — and
    // `files:references:write` records which listings use which files (D4).
    scopes: [
      'user:read',
      'catalogs:write',
      'capabilities:read',
      'capability-audit:write',
      // Peable BillingProvider: merchant lookup/retrieve + the four mutations.
      'payments:read',
      'payments:write',
      'files:user-media:write',
      // Digital goods (Mercaria ADR 0010 D17): a creator's asset files are
      // private Oxy files the creator links to Mercaria; Mercaria decides who
      // bought what, then mints short-lived download URLs for them through
      // `/assets/service/linked-url`. Only files their own owners linked here.
      'files:linked:read',
      'files:app:write',
      'files:app:delete',
      'files:references:write',
    ],
    capabilities: [catalogApplicationCapability('mercaria')],
    operatorPermissions: [
      {
        key: 'payments.operate',
        description:
          'Run the payments desk: fee schedules, retail-pricing policies, customer remedies and affiliate payouts.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
      {
        key: 'catalog.operate',
        description:
          'Operate the catalogue: commerce graph, canonical catalogue, offers, matching, ingestion, taxonomy, SEO and governance.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
      {
        key: 'guest.operate',
        description: 'Operate guest commerce.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
      {
        key: 'analytics.operate',
        description: 'Read commerce analytics and discovery, and run merchant-demand acquisition.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
      {
        key: 'retail.operate',
        description: 'Decide retail eligibility.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
      {
        key: 'procurement.operate',
        description:
          'Run supplier preflight, procurement, the retail pilot and retail reconciliation.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
      {
        key: 'referrals.operate',
        description: 'Operate referrals, including payout-batch approval.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
    ],
  },
  {
    name: 'Moovo',
    description: 'Official Oxy courier/transport app — send packages, food, and moves.',
    websiteUrl: 'https://moovo.now',
    webOrigins: ['https://moovo.now', 'https://tracker.moovo.now'],
    type: 'first_party',
    redirectUris: [
      'https://moovo.now',
      'https://go.moovo.now',
      'https://hub.moovo.now',
      'https://tracker.moovo.now',
    ],
    // ADR 0043: category art is the MOOVO APPLICATION's own file
    // (`files:app:write`; no hotlinked supplier URLs), and every record that
    // shows a file — Moovo's own or a person's — references it (D4).
    scopes: ['user:read', 'files:read', 'files:references:write', 'files:app:write'],
  },
  {
    id: MEDIA_WORKER_APPLICATION_ID,
    name: 'Oxy Media Worker',
    description: 'Internal image and video variant worker activity principal.',
    type: 'internal',
    redirectUris: [],
    scopes: ['user:read'],
  },
  {
    id: OXY_MOVE_APPLICATION_ID,
    name: 'Oxy Move',
    // ADR 0066: a move you start runs in the background until it is done.
    actsForPeople: [
      {
        on: platformReceiver('files'),
        effect: 'write',
        purpose: 'Stores the media of the posts you move into your files.',
      },
      {
        on: platformReceiver('linked-accounts'),
        effect: 'read',
        purpose: 'Reads the accounts you linked to know where you are moving from.',
      },
      {
        on: MENTION_APPLICATION_ID,
        effect: 'write',
        purpose: 'Publishes the posts you move into your Mention account.',
      },
    ],
    trustedPublishers: [otaPublisher('OxyHQ/Move', '1387757667')],
    description:
      'Bring your account to Oxy: connect Mastodon, Bluesky and more, and your profile, follows and posts come with you.',
    websiteUrl: 'https://move.oxy.so',
    webOrigins: ['https://move.oxy.so'],
    // `first_party` makes it trusted (`isTrustedApplication`), which is what
    // mints its service tokens with `tier: 'internal'`.
    type: 'first_party',
    // The apex origin and native scheme for sign-in, plus the two EXACT return
    // URIs of the linked-accounts flow: `isAllowedRedirectUri` matches exactly
    // (only a bare `https://host/` is folded to its origin), so `…/linked`
    // must be registered on its own for `returnTo` to be accepted.
    redirectUris: [
      'https://move.oxy.so',
      'oxymove://',
      'https://move.oxy.so/linked',
      'oxymove://linked',
    ],
    // `linked-accounts:read` reads which external accounts a user proved they
    // own (the import source). `files:user-media:write` uploads imported media
    // as files OWNED BY that user (`POST /assets/service/user-media`) without
    // `federation:write`; `files:write` covers Move's own files.
    // `federation:identities:resolve` maps the accounts a user followed
    // elsewhere to Oxy user ids (`/federation/identities/lookup|resolve`)
    // without `federation:write`'s signing authority. `notifications:write`
    // tells the user the migration finished (`system` notification).
    // `federation:instance-fetch` has Oxy's instance actor sign Move's GETs of
    // a Mastodon outbox or `following` when the instance runs authorized fetch
    // (`POST /federation/instance-fetch/sign`): GET only, the instance key only,
    // so Move holds no key and can speak as nobody. The privileged ones are why
    // this is a staff-run seed and not a self-service registration.
    scopes: [
      'user:read',
      'linked-accounts:read',
      'files:write',
      'files:user-media:write',
      'federation:identities:resolve',
      'notifications:write',
      'federation:instance-fetch',
    ],
  },
  {
    id: GOWAY_APPLICATION_ID,
    name: 'GoWay',
    trustedPublishers: [otaPublisher('OxyHQ/GoWay', '1365041993')],
    description: 'Official Oxy maps and navigation app.',
    websiteUrl: 'https://goway.to',
    webOrigins: ['https://goway.to'],
    type: 'first_party',
    redirectUris: ['https://goway.to'],
    // `files:references:write`: GoWay records and withdraws its own uses of
    // files (a contributor's photo on a place) with its service token — the
    // claim withdrawal a business's session can no longer perform (ADR 0043
    // D12) — and reconciles them (D6). Staff-granted: GoWay is Oxy's (D11).
    scopes: ['user:read', 'files:references:write'],
    operatorPermissions: [
      {
        key: 'moderation.operate',
        description: 'Decide moderation reports.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
      {
        key: 'capture.pilot',
        description: 'Contribute to the Street 3D capture pilot.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
    ],
  },
  {
    id: NILO_APPLICATION_ID,
    name: 'Nilo',
    trustedPublishers: [otaPublisher('OxyHQ/Nilo', '1249024747')],
    description: 'Official Oxy workspace app.',
    websiteUrl: 'https://nilo.so',
    webOrigins: ['https://nilo.so'],
    type: 'first_party',
    redirectUris: ['https://nilo.so'],
    // - `inference:invoke`: Nilo's one-shot AI actions on a member's own text
    //   (rewrite, summarize, translate) go app -> Oxy edge -> Kaana with the
    //   member's session, naming a power level. It spends the balance of the
    //   account that owns Nilo, never the member's (ADR 0007); the owner chose
    //   that. Not an internal catalogue audience: Nilo stays first_party.
    // - `files:linked:read`: Nilo's attachments live in Oxy's file manager
    //   (ADR 0021), linked to the page they belong to. Nilo decides who may
    //   read a page (private pages, teamspaces, guests), then mints short-lived
    //   URLs for files linked to it through `/assets/service/linked-url`.
    // - The `noted` capability catalog: Noted's notes are rows of the owner's
    //   personal Nilo workspace, and Nilo's API serves the notes tools Alia
    //   and MCP clients call. Nilo registers that catalog (`catalogs:write`,
    //   `catalog:noted`), re-authorises and audits each ticket
    //   (`capabilities:read`, `capability-audit:write`) and publishes its
    //   events to Alia (`capability-events:publish`). The namespace moved from
    //   the Noted application with `scripts/transfer-capability-catalog.ts`.
    scopes: [
      'user:read',
      'inference:invoke',
      'files:linked:read',
      'catalogs:write',
      'capabilities:read',
      'capability-audit:write',
      'capability-events:publish',
      // ADR 0043 D4: Nilo registers and removes the page→attachment
      // references with its OWN token (it did through the person's session),
      // and reconciles them (D6).
      'files:references:write',
      // A member invites an address with no Oxy account into a workspace:
      // Oxy sends the one invitation template, its link on https://nilo.so
      // (`POST /apps/invitations/email`).
      'invitations:email',
    ],
    // Nilo's own workspace catalog (`mcp.nilo.so`): its pages, read by MCP clients.
    capabilities: [catalogApplicationCapability('noted'), catalogApplicationCapability('nilo')],
  },
  {
    id: ASTRO_APPLICATION_ID,
    name: 'Astro',
    description: "Official Oxy web browser. Signs in with Oxy to show the person's Nilo calendar.",
    websiteUrl: 'https://astro.oxy.so',
    type: 'first_party',
    // Native on every platform: react-native-macos on macOS, and on Windows and
    // Linux an interface whose requests the browser process sends, with no
    // Origin or Sec-Fetch-Site, as a native app's. No web origin to prove, no
    // deep-link scheme and no OAuth redirect: sign-in is the in-app dialog.
    redirectUris: [],
    // Ordinary first-party sign-in only. Nilo's /calendar takes the person's
    // own session, so Astro needs no feature-write or inference authority.
    scopes: ['user:read'],
  },
  {
    id: WILLO_APPLICATION_ID,
    name: 'Willo',
    trustedPublishers: [otaPublisher('OxyHQ/Willo', '1368626201')],
    description: 'Official Oxy smart home control app.',
    websiteUrl: 'https://willo.sh',
    // Frame by Willo (`frame.willo.sh`) is a Willo sub-app, not an application
    // of its own: a frame signs in as Willo, so its frames and settings belong
    // to the same Willo account data the app edits.
    webOrigins: ['https://willo.sh', 'https://frame.willo.sh'],
    type: 'first_party',
    redirectUris: ['https://willo.sh', 'https://frame.willo.sh'],
    // Isolated activity-only principal: no feature-write or inference
    // authority.
    scopes: ['user:read'],
  },
  {
    name: 'Atlas',
    trustedPublishers: [otaPublisher('OxyHQ/Atlas', '1328114802')],
    description:
      'The Oxy App Store — the storefront people browse before they choose an app, and where they review one afterwards.',
    websiteUrl: 'https://atlas.oxy.so',
    webOrigins: ['https://atlas.oxy.so'],
    oxyosDesktopEntryIds: ['so.oxy.atlas'],
    type: 'first_party',
    // The storefront is readable signed out, so this client exists for exactly
    // one thing: signing somebody in to write a review. Only the app's own
    // origin is listed; there is no second surface.
    redirectUris: ['https://atlas.oxy.so'],
  },
  {
    id: DROPSEA_APPLICATION_ID,
    name: 'Dropsea',
    description: 'Photos and files by Oxy: albums of what a person keeps in Oxy Files.',
    websiteUrl: 'https://dropsea.net',
    webOrigins: ['https://dropsea.net'],
    oxyosDesktopEntryIds: ['so.oxy.dropsea'],
    type: 'first_party',
    // The web app is the one surface that ships. Its native builds (iOS and
    // Android `so.oxy.dropsea`) have never been published, so the Expo
    // `dropsea://` scheme is registered when one does: an unused redirect
    // surface is authority nobody asked for.
    redirectUris: ['https://dropsea.net'],
    // Ordinary first-party sign-in. A person links their own photos to an
    // album with their own session; Dropsea's backend, which will read them
    // (`files:linked:read`, ADR 0021), is not deployed and gets its service
    // authority when it is.
    scopes: ['user:read'],
  },
  {
    id: CROWDSOURCE_APPLICATION_ID,
    name: 'CrowdSource',
    actsForPeople: [
      {
        on: platformReceiver('civic'),
        effect: 'read',
        purpose: 'Checks that you are a verified adult before you serve on a jury.',
      },
    ],
    trustedPublishers: [otaPublisher('OxyHQ/CrowdSource', '1315214837')],
    description:
      'Official Oxy participatory moderation platform — reviewers are assigned cases by the server and review them blind.',
    websiteUrl: 'https://crowdsource.oxy.so',
    webOrigins: ['https://crowdsource.oxy.so'],
    // CrowdSource erases or anonymises a deleted Oxy account's reviewer profile,
    // reports and community notes on this push (OxyHQ/Mention#1178), and
    // reconciles from GET /account-events when it misses one.
    webhookUrl: 'https://api.crowdsource.oxy.so/webhooks/oxy/account-events',
    type: 'first_party',
    // Two web surfaces share this client, so each origin is listed: the
    // reviewer app, and the Trust & Safety / developer console. Trust
    // derivation (`dynamicOriginRegistry`) keys on the ORIGIN of each redirect
    // URI, and the console is a distinct origin — without its own entry it
    // gets neither the credentialed CORS lane nor an exact-match redirect,
    // however official the parent application is.
    //
    // The console origin is registered ahead of its first deploy on purpose:
    // it is already built and merged, and a redirect surface that only exists
    // after a second round trip blocks the deploy rather than the reverse.
    //
    // Both frontends ship to the web only today. The Expo `crowdsource://`
    // deep-link scheme is registered here when a native build actually ships —
    // an unused redirect surface is authority nobody asked for.
    redirectUris: ['https://crowdsource.oxy.so', 'https://console.crowdsource.oxy.so'],
    // CrowdSource must never carry `ethos:write`: it never moves an Oxy
    // Trust figure itself, it emits a decision and Oxy Trust's own consequence
    // engine decides the effect. Granting it here would also widen every
    // device sign-in grant, because a device sign-in's granted scopes ARE the
    // application's scopes (`routes/auth.ts` — `scopes = appScopes` when there
    // is no OAuth request).
    //
    // The two file scopes are SERVICE-token scopes only (`/assets/service/*`
    // checks them on the verified service token), so a session carrying them
    // gains nothing: CrowdSource reads the metadata of the evidence a case
    // shows (`files:read`) and records that a case uses it
    // (`files:references:write`, ADR 0043 D4), so evidence is not collected
    // under a case and a takedown of it reaches CrowdSource (D9).
    scopes: ['user:read', 'files:read', 'files:references:write'],
    operatorPermissions: [
      {
        key: 'trust_safety.policy',
        description:
          'Trust & Safety policy desk: read integrator applications, escalated cases and metrics.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
      {
        key: 'trust_safety.appeals',
        description: 'Trust & Safety appeals desk: read escalated cases.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
      {
        key: 'trust_safety.evidence',
        description: 'Trust & Safety evidence desk.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
      {
        key: 'trust_safety.security',
        description:
          'Trust & Safety security desk: change an integrator application’s standing, read dead-lettered deliveries, escalated cases and metrics.',
        heldBy: OWNING_ORGANIZATION_OWNERS_AND_ADMINS,
      },
    ],
  },
  {
    // Clarity's backend service identity, owned by Clarity's own project account.
    // Its ECS task role (`oxy-clarity-task`) attests as this application
    // (ADR 0026); there is no public client.
    //
    // - `user:read`: Oxy account and organization reads (Experience, billing).
    // - `inference:invoke`: search embeddings on kaana.ai. Clarity's assistant
    //   is an ordinary Alia agent (Alia ADR 0020), so this backend runs no chat.
    // - `safety:decide`: the profile and content safety decisions Experience asks
    //   for.
    // - The `clarity` capability catalogue (Alia ADR 0020): Clarity's API
    //   registers it at startup (`catalogs:write`, `catalog:clarity`) and serves
    //   its internal MCP to Alia, re-authorising and auditing each ticket
    //   (`capabilities:read`, `capability-audit:write`). Its public OAuth MCP is
    //   mcp.clarity.surf.
    // - ADR 0043 (OxyHQ/Clarity#118): the crawler's document images, employer
    //   logos and favicons are files the CLARITY BACKEND APPLICATION owns —
    //   imported by URL or uploaded as rendered bytes (`files:app:write`, which
    //   also polls a pending import; Oxy's own, so not metered, D2) — and every
    //   search document, job posting and host that shows one references it
    //   (`files:references:write`, D4, including the import's inline reference
    //   and the reconcile), so a takedown reaches Clarity (D9) and an image
    //   nothing shows is collected (D5). Clarity serves them by public URL and
    //   never reads metadata back (`files:read`) or deletes a file itself
    //   (`files:app:delete`): Oxy's lifecycle does. Both are SERVICE-token
    //   scopes, and Clarity mints its declared-tuple token as an exact subset
    //   (oxy #1718), so they reach only its Oxy Files adapter. The
    //   `oxy-clarity-task` workload binding must name them too.
    id: CLARITY_BACKEND_APPLICATION_ID,
    name: 'Clarity Backend',
    actsForPeople: [
      {
        on: platformReceiver('product-access'),
        effect: 'read',
        purpose: 'Checks whether your Oxy One plan includes Clarity Plus.',
      },
    ],
    description: "Clarity's backend: search, Experience and its capability catalogue.",
    webhookUrl: 'https://api.clarity.surf/webhooks/oxy/account-events',
    type: 'internal',
    redirectUris: [],
    publicClient: false,
    scopes: [
      'user:read',
      'inference:invoke',
      'safety:decide',
      'catalogs:write',
      'capabilities:read',
      'capability-audit:write',
      'files:app:write',
      'files:references:write',
    ],
    capabilities: [catalogApplicationCapability('clarity')],
    ownerAccountUsername: CLARITY_OWNER_ACCOUNT_USERNAME,
  },
];

/**
 * `users` — the account. Every other table in this schema ultimately hangs off it.
 *
 * The table is designed relationally, so several shapes deliberately do NOT
 * live on this row:
 *
 * - **`following[]` / `followers[]` are DELETED.** They duplicated the `Follow`
 *   collection, which is the single authority. An embedded id array cannot be
 *   joined or constrained; the junction table already exists.
 * - **`_count.followers` / `_count.following` are DELETED.** Cached counters
 *   are not stored: `count(*)` over `follows` with its index answers it — a
 *   counter comes back only against a measurement.
 * - **`locations` / `linksMetadata` / `authMethods` / `verifiedDomains` /
 *   `ancestors` are child tables**, not arrays. Seven indexes hung off
 *   `locations.*` alone.
 * - **`federation.*` and `automation.*` are columns**, not `jsonb`: their inner
 *   paths carried sparse indexes, which `jsonb` cannot serve without a
 *   hand-written expression index per path.
 * - The `id` virtual (`publicKey ?? _id`) does not travel. The `toJSON`
 *   transform overwrote `ret.id` with `_id` unconditionally, so the publicKey
 *   branch was already dead on every serialized path.
 * - `name.full`, `name.displayName` and `did` were VIRTUALS. They stay derived —
 *   `composeDisplayName` / `buildUserDid` at the serializer.
 *
 * ## One column exists in the database and NOT in this file
 *
 * `organization_category` — the single-valued predecessor of
 * `account_categories` — is still a nullable column in Postgres. Migration
 * `0013` adds `account_categories` and COPIES the value across; it deliberately
 * does not drop the old column, because a migration is applied BEFORE the image
 * that stops reading it is deployed, and drizzle selects columns by name, so
 * dropping it in the same step 500s every user read served by the running
 * image. The drop is its own migration, dispatched after the deploy, and it is
 * exactly what `bun run db:generate` emits from this file today. Until then the
 * column sits unreferenced and NULL-filling — nothing reads or writes it, and a
 * `text` column that is NULL satisfies its own `is null or in (…)` CHECK.
 *
 * ## Case-insensitive unique on the two identifiers; email is not one
 *
 * `public_key` is stored lower-cased, so a unique index on `lower(...)` is
 * equivalent on existing data — but it also survives a call site that forgets
 * to normalize, which Postgres has no setter to cover.
 *
 * `email` is NOT unique: one address may hold several accounts
 * (`EMAIL_ACCOUNTS_MAX`). Signing in with the address proves the mailbox and
 * then asks which of its accounts (`services/emailSignIn.service.ts`); a
 * username always names exactly one.
 *
 * `username` is matched case-insensitively by every lookup, so `Nate` and
 * `nate` must not be able to coexist, and `lower(username)` is also what lets
 * that lookup use a b-tree index. If two accounts differed only by case, this
 * index would refuse the second — the correct outcome, since the application
 * cannot tell them apart.
 *
 * Every lookup must therefore be written `where lower(username) = lower($1)`.
 * A plain `username = $1` is correct-looking, case-sensitive, and will not use
 * the index.
 *
 * ## Contact hashes are GENERATED, not application code
 *
 * `hashed_email` / `hashed_phone` were maintained by a `pre('validate')` hook
 * whose own doc comment called it the single source of truth "precisely because
 * bypassing it is the known failure mode". A generated column closes that
 * properly: no write path — route, service, backfill, or `psql` — can produce a
 * row whose hash disagrees with its source. See `contactHash.ts` for the
 * canonicalization these expressions reproduce, and
 * `__tests__/users.test.ts` for the test that pins the two implementations
 * together.
 */

import { sql } from '@oxy.so/db/drizzle';
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  smallint,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from '@oxy.so/db/drizzle/pg-core';
import {
  ACCOUNT_CATEGORY_IDS as CONTRACT_ACCOUNT_CATEGORY_IDS,
  ACCOUNT_CATEGORY_KINDS as CONTRACT_ACCOUNT_CATEGORY_KINDS,
  ACCOUNT_KINDS as CONTRACT_ACCOUNT_KINDS,
  MAX_ACCOUNT_CATEGORIES,
  PRONOUNS,
  TRUST_TIERS as CONTRACT_TRUST_TIERS,
  USER_PROFILE_COLOR_PRESETS,
  FREE_USER_PROFILE_COLOR_PRESETS,
  type AccountCategoryId,
  type AccountCategoryKind,
  type AccountKind as ContractAccountKind,
  type AvatarCharacter,
  type TrustTier,
} from '@oxy.so/contracts';
import { createdAt, generatedId, textArrayLiteral, timestamptz, updatedAt } from '@oxy.so/db';

/**
 * Named color presets a user may pick. `oxy` is handle-owned and `mono` is benefit-gated at the service
 * layer; the constraint only declares valid stored preset identities.
 *
 * The shared contract tuple is the SINGLE declaration. It renders the CHECK
 * below, and `check-drizzle-snapshot-sync` holds that rendering against the
 * migration the database was actually built from, so editing it without
 * regenerating a migration fails CI.
 */
export const USER_COLOR_PRESETS = USER_PROFILE_COLOR_PRESETS;

/** A preset key the catalogue above still contains. */
export type UserColorPreset = (typeof USER_COLOR_PRESETS)[number];

/**
 * A colour of an account's own: 3- or 6-digit hex, case-insensitive.
 *
 * `users.color` is a named preset OR any hex colour, both first-class: a bot's
 * owner picks any colour for it (Bloom's free picker), and Bloom draws an account
 * in either form. The match is case-INSENSITIVE (`~*`) even though new values are
 * lower-cased on write: a row stored with upper-case hex would otherwise be
 * rejected, turning a cosmetic field into a failed migration.
 */
export const USER_COLOR_HEX_PATTERN = '^#([0-9a-f]{3}|[0-9a-f]{6})$';

/** Federation/automation flavour of the account. Orthogonal to `kind`. */
export const USER_TYPES = ['local', 'federated', 'agent', 'automated'] as const;

/**
 * Account-graph classification. `personal` is the only kind that may
 * authenticate directly; the rest are operated through `account_members`.
 *
 * Derived from `@oxy.so/contracts`, which owns the vocabulary. `satisfies` proves
 * every value here is a valid contract kind; the `Gap` type below proves the
 * reverse, so adding a kind in contracts fails THIS file's typecheck — and
 * therefore the `users_kind_check` CHECK constraint built from this list — rather
 * than silently accepting a value the database would reject.
 */
export const ACCOUNT_KINDS = [
  ...CONTRACT_ACCOUNT_KINDS,
] as const satisfies readonly ContractAccountKind[];

export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/** `never` while `ACCOUNT_KINDS` covers the contract union. */
export type AccountKindGap = Exclude<ContractAccountKind, (typeof ACCOUNT_KINDS)[number]>;

/** Account-graph lifecycle. `archived` accounts keep their tree edges. */
export const ACCOUNT_STATUSES = ['active', 'archived'] as const;

/** Light/dark/system, shared by `preference_theme` and `theme_preference_mode`. */
export const THEME_MODES = ['light', 'dark', 'system'] as const;

/**
 * What a non-personal account is about. `satisfies` proves every value is a
 * valid contract id; the `Gap` type below proves the reverse, so adding one in
 * contracts fails THIS file's typecheck rather than silently producing a value
 * the CHECK rejects.
 *
 * **This list is APPEND-ONLY, and removing an id here is a data-loss bug, not a
 * cleanup.** A CHECK constraint is re-evaluated on every UPDATE of a row, not
 * only on writes that touch the constrained column — so narrowing it makes
 * `update users set bio = … where id = …` fail on any account that had picked
 * the removed value, forever, with an error naming a column the caller never
 * mentioned. Measured on a real Postgres 17, `NOT VALID` included (which exempts
 * the initial scan and nothing else). Withdrawing a category is
 * `RETIRED_ACCOUNT_CATEGORY_IDS` in `@oxy.so/contracts`; it never touches this.
 */
export const ACCOUNT_CATEGORY_IDS = [
  ...CONTRACT_ACCOUNT_CATEGORY_IDS,
] as const satisfies readonly AccountCategoryId[];

/** `never` while `ACCOUNT_CATEGORY_IDS` covers the contract union. */
export type AccountCategoryIdGap = Exclude<
  AccountCategoryId,
  (typeof ACCOUNT_CATEGORY_IDS)[number]
>;

/** Kinds allowed to carry categories — every kind except `personal`. */
export const ACCOUNT_CATEGORY_KINDS = [
  ...CONTRACT_ACCOUNT_CATEGORY_KINDS,
] as const satisfies readonly AccountCategoryKind[];

/** `never` while `ACCOUNT_CATEGORY_KINDS` covers the contract union. */
export type AccountCategoryKindGap = Exclude<
  AccountCategoryKind,
  (typeof ACCOUNT_CATEGORY_KINDS)[number]
>;

/** Denormalized mirror of `EthosBalance.trustTier`. Same `satisfies` guard. */
export const TRUST_TIERS = [...CONTRACT_TRUST_TIERS] as const satisfies readonly TrustTier[];

/** `never` while `TRUST_TIERS` covers the contract union. */
export type TrustTierGap = Exclude<TrustTier, (typeof TRUST_TIERS)[number]>;

/** Inactivity windows an account may choose. `null` means "never expire". */
export const ACCOUNT_EXPIRY_DAYS = [30, 90, 180, 365] as const;

/** The influence floor (`INFLUENCE_MIN`), the default ranking weight. */
const DEFAULT_ETHOS_RANK_WEIGHT = 0.1;

/** Applied to a new account that declares no locale. */
export const DEFAULT_USER_LANGUAGES = ['en-US'] as const;

/**
 * The graded platform-staff capabilities (#972 section 12, "least-privilege
 * admin roles").
 *
 * `is_staff` alone used to open every staff surface this API has: the metrics
 * endpoint, the whole inference admin router, cost centres, platform statistics,
 * promotional grants, invoice closure, ethos moderation, store publishing,
 * topic resolution and the location cache. One boolean, and the two most
 * expensive things on that list — publishing what Oxy sells, and creating
 * customer balance out of nothing — sat behind the same flag as reading a
 * dashboard.
 *
 * ## A CLOSED tuple, and not derived from route names
 *
 * Declared here the way `TRUST_TIERS` and `ACCOUNT_KINDS` are, so
 * `Record<StaffCapability, …>` can be made total and the database can refuse an
 * unknown element. Deriving the set from route paths would make the grant
 * surface change whenever somebody renames a URL, and would silently widen the
 * moment a route moved.
 *
 * ## What each one admits
 *
 * - `inference:catalogue:publish` — recording a contract/legal review and
 *   approving, restricting, suspending or retiring a catalogue route. An
 *   approval asserts Oxy has the right to resell somebody else's model.
 * - `billing:adjust` — writes that MOVE MONEY on a customer's ledger: a
 *   promotional grant (balance out of nothing) and closing an invoice period
 *   (which books a rounding entry).
 * - `billing:cost_centers` — registering and retiring the internal cost centres
 *   Oxy books its own first-party spend against.
 * - `content:claims` — the content-claim queue (ADR 0043 D10): reading claims
 *   and acting on them — blocking a file's bytes for every owner, rejecting,
 *   recording a counter-notice, reinstating. Reading is graded too, the one
 *   exception below: a claim carries the claimant's name, email and
 *   statement, personal data only the people who review claims may see.
 *
 * READ-ONLY staff surfaces are otherwise deliberately NOT graded: a capability
 * that only gates a dashboard buys nothing and makes the grant list long
 * enough that nobody reads it.
 *
 * ## `is_staff` is still required, and is still not grantable
 *
 * A capability is a NARROWING of `is_staff`, never an alternative to it — see
 * `middleware/requireStaff.ts`. Both columns are administrator-set; there is no
 * self-service route to either.
 */
export const STAFF_CAPABILITIES = [
  'inference:catalogue:publish',
  'billing:adjust',
  'billing:cost_centers',
  'content:claims',
] as const;

export type StaffCapability = (typeof STAFF_CAPABILITIES)[number];

/** Renders a `const` tuple as a SQL `in (...)` list. */
function inList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(', ');
}

/**
 * The UTF-8 bytes of a text value, as an IMMUTABLE expression.
 *
 * `convert_to(x, 'UTF8')` is the obvious spelling and Postgres rejects it in a
 * generated column: it is marked STABLE, because in principle the source
 * encoding is a server setting. `decode(x, 'escape')` IS immutable and reads
 * the same bytes, but it also interprets backslash sequences — so doubling
 * every backslash first makes it an exact inverse. Verified byte-for-byte
 * against `convert_to` over ASCII, multibyte UTF-8, literal backslashes and
 * octal-looking sequences; the equality is re-asserted in
 * `__tests__/users.test.ts`.
 *
 * This is why no `CREATE EXTENSION` and no helper function are needed: the
 * expression is pure core Postgres and drizzle-kit can emit it from this file.
 */
function utf8Bytes(expression: string): string {
  return `decode(replace(${expression}, '\\', '\\\\'), 'escape')`;
}

/** `encode(sha256(<utf8 bytes of expression>), 'hex')` — lowercase hex, always. */
function sha256Hex(expression: string): string {
  return `encode(sha256(${utf8Bytes(expression)}), 'hex')`;
}

/**
 * `hashEmail`'s canonicalization: trim, lowercase, SHA-256, hex. A value that is
 * blank after trimming hashes to NULL, matching `maybeHashEmail`'s `undefined`.
 */
const HASHED_EMAIL_EXPRESSION = sql.raw(
  `case when btrim(coalesce(email, '')) = '' then null ` +
    `else ${sha256Hex('lower(btrim(email))')} end`,
);

/**
 * `hashPhone`'s canonicalization: strip every non-digit, prepend `+`, SHA-256,
 * hex. A value with no digits hashes to NULL, matching `maybeHashPhone`.
 *
 * No backslash-doubling concern of its own — the hashed form is `+` followed by
 * digits, so `utf8Bytes`' `replace` is provably a no-op here. It is applied
 * anyway rather than special-cased, because one derivation used by both columns
 * cannot drift and a "provably unnecessary" branch is exactly what rots.
 */
const HASHED_PHONE_EXPRESSION = sql.raw(
  `case when regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') = '' then null ` +
    `else ${sha256Hex(`'+' || regexp_replace(phone, '[^0-9]', '', 'g')`)} end`,
);

/**
 * The text `peopleSearchMatch` searches, as ONE expression.
 *
 * Shared verbatim between `users_people_search_trgm_idx` (below) and the query
 * predicate in `utils/profileQuery.ts`. Holding it in one place is the whole
 * point: an index and a predicate that merely LOOK alike drift, and the failure
 * is silent — the index stops being used and the query goes back to scanning
 * the table with nothing to notice but latency.
 *
 * `sql.raw` with snake_case names, following `contacts.ts`'s
 * `SEARCH_VECTOR_EXPRESSION`: an index expression is built before the table
 * object exists, so there are no columns to interpolate. `coalesce` and `||`
 * are both IMMUTABLE, which is what makes the expression legal in an index.
 *
 * Separators are single spaces, so a term containing one can match ACROSS two
 * fields in the coarse filter (`"alice bob"` against first name `alice` and
 * last name `bob`). That is a false positive by design and the exact `ILIKE`
 * recheck removes it — pinned by a test, because the tempting "simplification"
 * is to drop the recheck and trust the index.
 */
export const PEOPLE_SEARCH_TRGM_EXPRESSION = sql.raw(
  "(coalesce(username, '') || ' ' || coalesce(name_first, '') || ' ' || " +
    "coalesce(name_last, '') || ' ' || coalesce(name_display, '') || ' ' || " +
    "coalesce(description, ''))",
);

export const users = pgTable(
  'users',
  {
    id: generatedId(),

    // ---- identifiers -------------------------------------------------------
    /** Unique case-insensitively — see the header. Absent for key-only accounts. */
    username: text(),
    /**
     * Not unique: one address holds up to `EMAIL_ACCOUNTS_MAX` accounts (ADR
     * 0040). Absent for key-only and federated accounts, and for an account that
     * removed it (it then signs in with its password).
     */
    email: text(),
    /**
     * E.164-style phone, raw. PROTECTED: never in a default select — see
     * `protectedColumns.ts`.
     */
    phone: text(),
    /**
     * SHA-256 hex of the canonical email. GENERATED — not writable, and it can
     * never disagree with `email`. PROTECTED.
     */
    hashedEmail: text().generatedAlwaysAs(HASHED_EMAIL_EXPRESSION),
    /** SHA-256 hex of the canonical phone. GENERATED. PROTECTED. */
    hashedPhone: text().generatedAlwaysAs(HASHED_PHONE_EXPRESSION),
    /** Uncompressed secp256k1 public key, hex. Unique case-insensitively. */
    publicKey: text(),
    /**
     * PROTECTED. Retained because the column still exists on live documents;
     * the zero-cookie cutover left the session's own refresh token on
     * `sessions`, and nothing writes this one any more. Whether the column
     * travels past the backfill is a call for whoever ports `Session`.
     */
    refreshToken: text(),

    // ---- name --------------------------------------------------------------
    // Absent is NULL, never `''`: `''` is a value, and
    // `composeDisplayName` already treats blank and absent identically.
    nameFirst: text(),
    nameLast: text(),
    /**
     * EXPLICIT display name, when the account has one. `name.displayName` was
     * always a derived virtual composed from `nameFirst`/`nameLast`, and
     * `composeDisplayName` already preferred an explicit value — there was just
     * nowhere to put one. A non-personal account has a TITLE rather than a given
     * and family name, so without this column naming a channel meant writing its
     * whole title into `nameFirst`. NULL falls back to the composed pair.
     */
    nameDisplay: text(),
    /**
     * When the account's first and last name were VERIFIED (OxyHQ/oxy#2602). The
     * name is public and the default name in every Oxy app, and editable for now;
     * once this is set, `nameFirst`/`nameLast` can no longer be edited by the
     * account (`NAME_VERIFIED_LOCKED`) until a re-verification clears it. NULL: not
     * verified, editable. Oxy has no verification flow yet: the column and its lock
     * ship first so nothing that later sets it has to touch the edit path.
     */
    nameVerifiedAt: timestamptz(),

    // ---- account graph -----------------------------------------------------
    kind: text({ enum: ACCOUNT_KINDS }).notNull().default('personal'),
    /**
     * What this account is about — ORDERED, and the FIRST element is the
     * primary category.
     *
     * A native array rather than a child table, for the same reason
     * `applications.redirect_uris` is one and a stronger one besides: it is
     * short, read whole, never filtered by element, and ORDER-SENSITIVE. A child
     * table would need an explicit ordinal column purely to preserve what the
     * array gives for free — and here that ordinal would BE the primary marker,
     * so an ordering bug would silently change which category an account leads
     * with rather than merely shuffling a list.
     *
     * Elements are stable opaque ids; the visible label lives in each client's
     * locales, keyed by the id, and never in this column (see
     * `@oxy.so/contracts` `accountGraph.ts`).
     *
     * NOT NULL with an empty default: absent and "chose none" are the same
     * state, and `<@` is satisfied by `{}` trivially, so a nullable column would
     * add a third case for every reader with nothing to say.
     *
     * DUPLICATES ARE NOT CONSTRAINED HERE and cannot be: a CHECK may not contain
     * a subquery (`cannot use subquery in check constraint`, measured), and
     * every distinctness expression over an array needs one. `cardinality`
     * counts duplicates, so the cap below does not catch them either. The write
     * path validates it — `accountCategoriesSchema`.
     */
    accountCategories: text({ enum: ACCOUNT_CATEGORY_IDS }).array().notNull().default([]),
    /**
     * The 3D avatar character of a `bot` account (`avatarCharacterSchema` in
     * `@oxy.so/contracts`), stored whole and drawn by Bloom's `Avatar`.
     *
     * Nullable for every other kind, and `users_character_kind_check` makes a
     * non-bot with one unrepresentable. A bot gets one at creation
     * (`createChildAccount` seeds it when the caller names none). The column is
     * NOT `NOT NULL`-for-bots at the database yet only because bots minted
     * before it existed have none; that CHECK follows the backfill.
     *
     * `jsonb` and not columns: it is read and written whole, never filtered by
     * part, and the vocabulary inside it belongs to Bloom, not to this schema.
     */
    character: jsonb().$type<AvatarCharacter>(),
    /**
     * Immediate parent in the ownership tree; NULL means "root".
     *
     * `SET NULL` rather than `CASCADE`: `parent_account_id` defaults to the
     * creator's own personal account (`routes/accounts.ts:489`), so CASCADE
     * would make one human's GDPR erasure delete an organization other people
     * belong to, and then its projects, recursively. Promoting an orphan to a
     * root is the state NULL already means, and the organization survives its
     * founder.
     */
    parentAccountId: text().references((): AnyPgColumn => users.id, {
      onDelete: 'set null',
    }),
    /**
     * Root of this account's tree. NULL means "this row is its own root", which
     * is exactly how the application already reads it (`rootAccountId ?? _id`,
     * `routes/accounts.ts:212`). `SET NULL` for the same reason as the parent.
     */
    rootAccountId: text().references((): AnyPgColumn => users.id, {
      onDelete: 'set null',
    }),
    accountStatus: text({ enum: ACCOUNT_STATUSES }).notNull().default('active'),

    // ---- federation / automation ------------------------------------------
    type: text({ enum: USER_TYPES }).notNull().default('local'),
    /** ActivityPub actor URI — globally unique across the fediverse. */
    federationActorUri: text(),
    federationDomain: text(),
    /** `FederatedActor._id` in the consuming app's database. Never resolved here. */
    federationActorId: text(),
    /** Advances even on a 304, so the refresh throttle survives a restart. */
    federationLastAvatarFetchedAt: timestamptz(),
    federationAvatarETag: text(),
    federationAvatarLastModified: text(),
    /**
     * When a failed avatar mirror is owed another attempt; NULL = nothing owed.
     * Set by `persistFederatedAvatar` whenever a mirror fails and leaves the user
     * WITHOUT a stored file (a previous mirror stays, and is not retried early);
     * the federated-avatar retry sweep re-derives the source picture from the
     * source profile and mirrors it. Backs off per attempt.
     */
    federationAvatarRetryAt: timestamptz(),
    /** Consecutive failed mirror attempts; reset by a successful mirror. */
    federationAvatarAttempts: integer().notNull().default(0),
    /** The last failure reason (`AvatarFailureReason`), for the repair report. */
    federationAvatarFailure: text(),
    federationLastResolvedAt: timestamptz(),
    /** Set when the remote actor stops resolving and leaves discovery surfaces. */
    federationUnavailableAt: timestamptz(),
    federationUnavailableReason: text(),
    /**
     * The human who owns an automated account.
     *
     * `SET NULL`, not `CASCADE`: NULL already means "not owned", and an
     * ownerless bot is a state moderation can see and act on. CASCADE would
     * delete a whole separate account, and everything referencing it, as a side
     * effect of an unrelated erasure.
     */
    automationOwnerId: text().references((): AnyPgColumn => users.id, {
      onDelete: 'set null',
    }),

    // ---- standing ----------------------------------------------------------
    verified: boolean().notNull().default(false),
    /** Mirror of `EthosBalance.influence.rankingFeedbackWeight`. */
    ethosRankWeight: doublePrecision().notNull().default(DEFAULT_ETHOS_RANK_WEIGHT),
    /** Mirror of `EthosBalance.trustTier`. */
    ethosTier: text({ enum: TRUST_TIERS }).notNull().default('new'),
    /**
     * Mirror of the ethos-derived trust level (`deriveTrustLevel`, 0–4).
     * Written only by `ethosService.recalculateBalance`; ethos is its
     * sole input, so no role, payment or verification can set it.
     */
    trustLevel: smallint().notNull().default(0),
    /** Administrator-set only — never via a self-service route. */
    isStaff: boolean().notNull().default(false),
    /**
     * Which graded staff surfaces this account may WRITE to — see
     * {@link STAFF_CAPABILITIES}.
     *
     * Empty by default, including for existing staff: a migration that granted
     * every capability to everyone who already had `is_staff` would produce
     * exactly the state this column exists to end, while reporting that a
     * least-privilege model had been adopted. So the graded surfaces start
     * refusing every staff member, and each grant is a deliberate administrative
     * act with a row to point at.
     *
     * No index. Every read asks "does THIS account hold X", answered from the
     * account's own row by primary key; nothing queries by element, so a GIN
     * index — the one `applications.capabilities` has, because the push-delivery
     * sweep really does scan by element — would be dead weight here.
     */
    staffCapabilities: text().array().notNull().default(sql`'{}'::text[]`),
    /** Proof-of-personhood genesis node. Administrator-set only. */
    isSeedVerifier: boolean().notNull().default(false),
    /** Account-level NSFW flag (moderation-set). Distinct from the VIEWER's preference. */
    isSensitive: boolean().notNull().default(false),
    /**
     * Ordered BCP-47 locales, primary first. A handful of short values never
     * queried by element, so a native array rather than a child table.
     */
    languages: text()
      .array()
      .notNull()
      .default([...DEFAULT_USER_LANGUAGES]),

    // ---- profile -----------------------------------------------------------
    /** File id in the assets collection. */
    avatar: text(),
    /**
     * A named preset or any hex colour. Generated in the APPLICATION — the default
     * picks a random preset per row, which a SQL `DEFAULT` would
     * have to reimplement.
     */
    color: text()
      .notNull()
      .$defaultFn(() => randomUserColor()),
    bio: text(),
    /** How the account names its pronouns: one of a closed list (see `PRONOUNS`). */
    pronouns: text().notNull().default('unspecified'),
    description: text(),
    address: text(),
    /** Free-form legacy date string, stored verbatim. Never parsed here. */
    birthday: text(),
    /**
     * The structured date of birth, `date` — no time-of-day component, which
     * is the correct semantic for a birthdate (a person is born on a DAY, not
     * an instant; see `inferenceModels.knowledgeCutoff` for the same
     * `date`-not-`timestamptz` reasoning applied to a different column).
     *
     * ADDITIVE next to `birthday`, not a replacement for it. `birthday` is
     * legacy free text with no guaranteed shape — see its own
     * comment — so it cannot be parsed with confidence for every row, and a
     * WRONG parse (picking March 4 for the ambiguous `03/04/2005`) is worse
     * than leaving this column NULL for the user to fill in themselves. A
     * clean cut, not a backfill: existing rows start NULL, and the account
     * holder sets it themselves through the Accounts app. Going forward this
     * is the field every write path should set; `birthday` is kept only for
     * backward compatibility with existing readers (see `user.service.ts`'s
     * `updateUserProfile`).
     *
     * A protected column (`protectedColumns.ts`) — raw PII, owner-only, never
     * echoed on another account's profile. Apps read the derived `isAdult`
     * signal instead of this value wherever possible.
     */
    dateOfBirth: date(),
    /** Profile links. A short scalar array, never queried by element. */
    links: text().array(),
    /**
     * 30/90/180/365 or NULL (never expire). An ordinary nullable integer with
     * a CHECK — not `jsonb`.
     */
    accountExpiresAfterInactivityDays: integer(),

    // ---- privacy settings --------------------------------------------------
    // A nested object with a fully known shape: real columns, not `jsonb`. Kept
    // on `users` rather than a 1:1 child table — every row would have exactly
    // one child with every column NOT NULL, so the table would buy a join on
    // every profile read and a second insert on every signup, for nothing.
    privacyIsPrivateAccount: boolean().notNull().default(false),
    privacyHideOnlineStatus: boolean().notNull().default(false),
    privacyHideLastSeen: boolean().notNull().default(false),
    privacyProfileVisibility: boolean().notNull().default(true),
    privacyLoginAlerts: boolean().notNull().default(true),
    privacyBlockScreenshots: boolean().notNull().default(false),
    privacyLogin: boolean().notNull().default(true),
    privacyBiometricLogin: boolean().notNull().default(false),
    privacyShowActivity: boolean().notNull().default(true),
    privacyAllowTagging: boolean().notNull().default(true),
    privacyAllowMentions: boolean().notNull().default(true),
    privacyHideReadReceipts: boolean().notNull().default(false),
    privacyAllowDirectMessages: boolean().notNull().default(true),
    privacyDataSharing: boolean().notNull().default(true),
    privacyLocationSharing: boolean().notNull().default(false),
    privacyAnalyticsSharing: boolean().notNull().default(true),
    privacySensitiveContent: boolean().notNull().default(false),
    privacyAutoFilter: boolean().notNull().default(true),
    privacyMuteKeywords: boolean().notNull().default(false),
    /** Opt-in: the stored hashes must not become an enumeration oracle. */
    privacyDiscoverableByEmail: boolean().notNull().default(false),
    privacyDiscoverableByPhone: boolean().notNull().default(false),
    privacyFediverseSharing: boolean().notNull().default(true),

    // ---- email settings ----------------------------------------------------
    /** PROTECTED. Absent is NULL, never `''`. */
    emailSignature: text(),
    autoReplyEnabled: boolean().notNull().default(false),
    autoReplySubject: text(),
    autoReplyBody: text(),
    autoReplyStartDate: timestamptz(),
    autoReplyEndDate: timestamptz(),
    /**
     * Forward ALL incoming mail here. PROTECTED. Absent is NULL, never `''`,
     * so the read is `auto_forward_to is not null`.
     */
    autoForwardTo: text(),
    /** PROTECTED — it is only meaningful alongside `auto_forward_to`. */
    autoForwardKeepCopy: boolean().notNull().default(true),

    // ---- notification channels --------------------------------------------
    notificationPushEnabled: boolean().notNull().default(true),
    notificationEmailDigest: boolean().notNull().default(true),
    notificationSecurityAlerts: boolean().notNull().default(true),
    notificationMarketingEmails: boolean().notNull().default(false),

    // ---- app-wide preferences ---------------------------------------------
    /** Absent is NULL, never `''`. */
    preferenceLanguage: text(),
    preferenceTheme: text({ enum: THEME_MODES }).notNull().default('system'),
    preferenceReduceMotion: boolean().notNull().default(false),
    /** Absent is NULL, never `''`. */
    preferenceTimezone: text(),
    /** Display only; settlement currency and catalogue prices are unchanged. */
    preferenceDisplayCurrency: text({ enum: ['USD', 'EUR', 'FAIR'] }),

    // ---- portable theme preference ----------------------------------------
    /**
     * Both columns are NULL until the user chooses a theme, and the CHECK below
     * makes "half a preference" unrepresentable. That absence is load-bearing:
     * consumers keep their own default until a real choice exists, which is
     * exactly what `toThemePreference` (`utils/userTransform.ts:71`) enforces at
     * the serializer today. Moving it into the schema is the point — a partial
     * subdocument can no longer be created for the serializer to discard.
     */
    themePreferenceMode: text({ enum: THEME_MODES }),
    themePreferenceColorPreset: text(),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'users_display_currency_check',
      sql`${t.preferenceDisplayCurrency} IN ('USD', 'EUR', 'FAIR')`,
    ),
    // ---- identity uniqueness (trimmed, case-insensitive) ------------------
    // `lower(btrim(...))` and not `lower(...)`: the stored values are ALREADY
    // trimmed and lower-cased, so the two are equivalent on existing data —
    // but only this one keeps `' nate'` from becoming a second `nate`.
    //
    // The cost is real and belongs at every call site: a lookup must be written
    // `where lower(btrim(username)) = lower(btrim($1))`. A plain
    // `username = $1` is correct-looking, case-sensitive, and will not use this
    // index.
    uniqueIndex('users_lower_username_key').on(sql`lower(btrim(${t.username}))`),
    // Every username is lowercase (ADR 0074). The application refuses a capital with a
    // 400 (`USERNAME_NOT_LOWERCASE`); this is the backstop for a write path that forgot,
    // so a mistake is a refused write and never a name that two spellings can reach. It is
    // what makes the index above mean "unique username": a lookup spelled
    // `lower(btrim(username)) = lower(btrim($1))` finds the one row, whatever case the URL
    // or the typed handle arrived in. NULL passes (key-only accounts have no username).
    check('users_username_lowercase_check', sql`${t.username} = lower(${t.username})`),
    // Not unique: an address may hold several accounts. The lookup a sign-in by
    // email runs, written the same way.
    index('users_lower_email_idx').on(sql`lower(btrim(${t.email}))`),
    uniqueIndex('users_lower_public_key_key').on(sql`lower(btrim(${t.publicKey}))`),
    uniqueIndex('users_federation_actor_uri_key').on(t.federationActorUri),

    // ---- contact discovery ------------------------------------------------
    // Partial: the vast majority of rows have no phone, and many federated rows
    // have neither.
    index('users_hashed_email_idx').on(t.hashedEmail).where(sql`${t.hashedEmail} is not null`),
    index('users_hashed_phone_idx').on(t.hashedPhone).where(sql`${t.hashedPhone} is not null`),

    // ---- account graph traversal -----------------------------------------
    // "This parent's children, of this kind". No standalone `(kind)` index: a
    // btree serves any leading prefix.
    index('users_kind_parent_account_id_idx').on(t.kind, t.parentAccountId),
    // `countDocuments({ parentAccountId, accountStatus })` (`accounts.ts:223`)
    // leads with the parent, which the compound above cannot serve.
    index('users_parent_account_id_idx')
      .on(t.parentAccountId)
      .where(sql`${t.parentAccountId} is not null`),
    index('users_root_account_id_idx')
      .on(t.rootAccountId)
      .where(sql`${t.rootAccountId} is not null`),

    // ---- federation -------------------------------------------------------
    index('users_type_idx').on(t.type),
    index('users_federation_domain_idx')
      .on(t.federationDomain)
      .where(sql`${t.federationDomain} is not null`),
    index('users_federation_last_resolved_at_idx')
      .on(t.federationLastResolvedAt)
      .where(sql`${t.federationLastResolvedAt} is not null`),
    index('users_federation_unavailable_at_idx')
      .on(t.federationUnavailableAt)
      .where(sql`${t.federationUnavailableAt} is not null`),
    // The federated-avatar retry sweep claims due rows by this column.
    index('users_federation_avatar_retry_at_idx')
      .on(t.federationAvatarRetryAt)
      .where(sql`${t.federationAvatarRetryAt} is not null`),
    // No index on `federation_actor_id`: no query in the codebase filters on it.
    index('users_automation_owner_id_idx')
      .on(t.automationOwnerId)
      .where(sql`${t.automationOwnerId} is not null`),

    // ---- recommendation surface -------------------------------------------
    // `account_categories` gets NO index, and the omission is a decision.
    // Nothing filters by category today — the column is written by the owner and
    // read whole on a profile, never searched. The moment a discovery query
    // exists ("organizations in real estate"), it is `account_categories @>
    // array['real_estate']`, which wants exactly one line —
    // `index('users_account_categories_idx').using('gin', t.accountCategories)`
    // — in its own migration, the same way `applications.capabilities` earned
    // its GIN index by having a query that reads it by element. Adding it now
    // would be an index maintained for a query nobody wrote.
    // ---- people search ----------------------------------------------------
    // The ONLY index that can serve `peopleSearchMatch`. Its predicate is five
    // OR-ed leading-wildcard `ILIKE '%term%'` tests (`name_display` holds a
    // non-personal account's title, the only name it has), which is a SUBSTRING
    // question — no b-tree and no `tsvector` can answer it, so every people
    // search read this whole table sequentially.
    //
    // An EXPRESSION index over the concatenation, not five separate indexes and
    // not a stored `search_text` column:
    //
    //   * One concatenated expression is a strict SUPERSET filter, because a
    //     substring of any part is a substring of the whole. So the five exact
    //     `ILIKE`s stay in the WHERE as the recheck and the semantics are
    //     unchanged, including the LIKE-escaping of the term. The only false
    //     positives are matches spanning a separator, which the recheck drops.
    //     One bitmap scan and one index to maintain per write, instead of a
    //     `BitmapOr` over five and five lots of write amplification.
    //   * An expression index rather than a generated column avoids adding a
    //     column to `users` (which would force a `protectedColumns.ts`
    //     decision) and stores nothing twice. Expression indexes are already
    //     this table's idiom — see `users_lower_username_key` below.
    //
    // `PEOPLE_SEARCH_TRGM_EXPRESSION` is shared with `utils/profileQuery.ts` so
    // the index and the predicate cannot drift; `peopleSearchIndexes.test.ts`
    // asserts the catalogue's `indexdef` still contains it, which is what stops
    // a sixth searched column silently restoring the sequential scan.
    index('users_people_search_trgm_idx').using(
      'gin',
      sql`${PEOPLE_SEARCH_TRGM_EXPRESSION} gin_trgm_ops`,
    ),
    // `pg_trgm` extracts no trigrams from a pattern whose wildcard-free run is
    // shorter than three characters, so `%ab%` cannot use the GIN index at all.
    // `peopleSearchMatch` therefore switches to an anchored PREFIX match below
    // that length, and these are what serve it. `text_pattern_ops` is required:
    // under a non-C collation a plain b-tree cannot answer `LIKE 'ab%'`, which
    // is why the existing `users_lower_username_key` cannot do this job.
    index('users_lower_username_prefix_idx').on(sql`lower(btrim(${t.username})) text_pattern_ops`),
    index('users_lower_name_first_prefix_idx').on(sql`lower(${t.nameFirst}) text_pattern_ops`),
    index('users_lower_name_last_prefix_idx').on(sql`lower(${t.nameLast}) text_pattern_ops`),
    index('users_lower_name_display_prefix_idx').on(sql`lower(${t.nameDisplay}) text_pattern_ops`),

    index('users_ethos_rank_weight_idx').on(t.ethosRankWeight),
    index('users_ethos_tier_idx').on(t.ethosTier),
    index('users_is_sensitive_idx').on(t.isSensitive),

    // ---- closed value sets ------------------------------------------------
    // Columns are INTERPOLATED, never spelled out: `sql.raw('kind in ...')`
    // would hard-code a SQL name this file never chose (drizzle derives it from
    // the casing setting), so only the value lists are raw.
    check('users_kind_check', sql`${t.kind} in (${sql.raw(inList(ACCOUNT_KINDS))})`),
    check('users_pronouns_check', sql`${t.pronouns} in (${sql.raw(inList(PRONOUNS))})`),
    // Pronouns name a person. An organization, channel, bot, project or community has none.
    check(
      'users_pronouns_person_check',
      sql`${t.pronouns} = 'unspecified' or ${t.kind} = 'personal'`,
    ),
    // The array analogue of a closed value set. `<@` is containment, so `{}`
    // satisfies it trivially — and a NULL ELEMENT does not, which is how
    // `{news,NULL}` is refused without a clause of its own (measured).
    check(
      'users_account_categories_check',
      sql`${t.accountCategories} <@ ${sql.raw(textArrayLiteral(ACCOUNT_CATEGORY_IDS))}`,
    ),
    // `cardinality`, not `array_length`: the latter returns NULL for an empty
    // array, and `NULL <= 4` is NULL, which a CHECK accepts — so the two agree
    // on every row that matters and disagree on nothing, but only one of them
    // says what it means.
    check(
      'users_account_categories_max_check',
      sql`cardinality(${t.accountCategories}) <= ${sql.raw(String(MAX_ACCOUNT_CATEGORIES))}`,
    ),
    // A person has interests, not a sector. Stated here rather than left to the
    // service so it is UNREPRESENTABLE — a backfill, a psql session and a route
    // that forgets the check all hit the same wall. Derived from the same
    // contract tuple the API's `kindAcceptsAccountCategories` reads.
    check(
      'users_account_categories_kind_check',
      sql`${t.kind} in (${sql.raw(inList(ACCOUNT_CATEGORY_KINDS))}) or cardinality(${t.accountCategories}) = 0`,
    ),
    // Only a bot has a character. A CHECK that every bot HAS one waits for the
    // backfill of the bots that predate the column.
    check('users_character_kind_check', sql`${t.character} is null or ${t.kind} = 'bot'`),
    check(
      'users_account_status_check',
      sql`${t.accountStatus} in (${sql.raw(inList(ACCOUNT_STATUSES))})`,
    ),
    check('users_type_check', sql`${t.type} in (${sql.raw(inList(USER_TYPES))})`),
    check('users_ethos_tier_check', sql`${t.ethosTier} in (${sql.raw(inList(TRUST_TIERS))})`),
    check('users_trust_level_check', sql`${t.trustLevel} between 0 and 4`),
    check(
      'users_preference_theme_check',
      sql`${t.preferenceTheme} in (${sql.raw(inList(THEME_MODES))})`,
    ),

    // ---- value constraints ------------------------------------------------
    check(
      'users_color_check',
      sql`${t.color} in (${sql.raw(inList(USER_COLOR_PRESETS))}) or ${t.color} ~* ${sql.raw(`'${USER_COLOR_HEX_PATTERN}'`)}`,
    ),
    check(
      'users_account_expires_after_inactivity_days_check',
      sql`${t.accountExpiresAfterInactivityDays} is null or ${t.accountExpiresAfterInactivityDays} in (${sql.raw(ACCOUNT_EXPIRY_DAYS.join(', '))})`,
    ),
    // A theme preference is whole or absent. `''` counts as absent, matching
    // `toThemePreference`'s `colorPreset.length > 0`, so the backfill maps any
    // partial subdocument to (NULL, NULL) — the same value the serializer
    // already produces for one.
    check(
      'users_theme_preference_check',
      sql`(${t.themePreferenceMode} is null and ${t.themePreferenceColorPreset} is null) or (${t.themePreferenceMode} is not null and ${t.themePreferenceColorPreset} is not null and length(${t.themePreferenceColorPreset}) > 0)`,
    ),
    // A row cannot be its own parent. Deeper cycles are the application's
    // problem (`account.service.ts` `wouldCreateCycle`); the one-hop case is
    // free to state here and is the shape a bad write actually produces.
    check('users_parent_account_id_not_self_check', sql`${t.parentAccountId} <> ${t.id}`),
    // The array analogue of a closed value set, as `applications.scopes` has:
    // every element must be a known capability. `<@` is containment, so the
    // default empty array trivially satisfies it. Without this a typo in a grant
    // — `billing:adjustment` — would be stored happily and would gate nothing,
    // which reads from the database exactly like a granted capability.
    check(
      'users_staff_capabilities_check',
      sql`${t.staffCapabilities} <@ ${sql.raw(textArrayLiteral(STAFF_CAPABILITIES))}`,
    ),
  ],
);

/** A random non-premium preset — the default applied to a new account. */
export function randomUserColor(): string {
  return FREE_USER_PROFILE_COLOR_PRESETS[
    Math.floor(Math.random() * FREE_USER_PROFILE_COLOR_PRESETS.length)
  ];
}

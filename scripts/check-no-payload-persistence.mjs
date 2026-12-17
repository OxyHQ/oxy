#!/usr/bin/env bun

/**
 * Refuse a schema in which a prompt, a completion, a chat message body or a tool
 * argument could be stored.
 *
 * ADR 0016 is the decision this enforces: **Oxy persists no inference payload,
 * and the four properties #972 section 12 asks for — explicit opt-in,
 * time-limited, encrypted with a key Oxy does not hold in PostgreSQL, audited and
 * PII-redacted — are PRECONDITIONS on introducing one, not aspirations to add
 * afterwards.** The state today is not "the feature is unbuilt": it is that the
 * feature is refused, and this file is what makes the refusal survive the next
 * person who has a reason.
 *
 * ## WHY A SCHEMA CENSUS RATHER THAN A CODE REVIEW
 *
 * A payload cannot be retained without somewhere to put it. Every table Oxy has
 * is declared in `packages/api/src/db/schema/`, re-exported from that
 * directory's barrel, and `drizzle.config.ts` generates migrations from THAT
 * BARREL — so a table missing from it gets no migration and no typed query, and a
 * census over the barrel covers exactly the set of tables that can exist. That is
 * why the table list is not written down here and is not derived from file names:
 * it is read out of the same module the migration generator reads.
 *
 * ## WHAT IS CHECKED
 *
 * The census runs over columns that could physically hold a payload — `text`,
 * `varchar`, `text[]`, `jsonb`, `json`, `bytea`, `tsvector`. A `boolean` or an
 * `integer` cannot, and that filter is structural rather than a name heuristic:
 * it is why `inference_models.supports_prompt_caching` (a capability flag) and
 * `inference_providers.retains_payloads` (a policy flag) do not have to be
 * excused by name.
 *
 * Among those columns, two things fail:
 *
 *   1. **A payload-shaped NAME** — `prompt`, `completion`, `payload`,
 *      `messageBody`, `toolArguments`, `rawResponse`, `modelOutput`, and the rest
 *      of {@link BANNED_NAME_PATTERNS}.
 *   2. **An OPEN SHAPE with no declared purpose** — every `jsonb`, `json` and
 *      `bytea` column must appear in {@link DECLARED_FREE_SHAPED_COLUMNS} saying
 *      what it holds. This is the half that a name ban cannot do: a payload
 *      column called `capture`, `blob` or `d` matches no pattern, and `jsonb` is
 *      the only shape that can hold a whole request without anyone choosing to
 *      make it possible.
 *
 * The allow-list is exact in both directions. A column that needs an entry and
 * has none fails; an entry naming a column that no longer exists fails, so it
 * cannot outlive what it described.
 *
 * ## THE RESIDUE, NAMED
 *
 * A `text` column with an innocuous name — `note`, `detail`, `value` — could hold
 * a prompt, and no static census can see that. `text` columns number over a
 * thousand here, so requiring a declaration for each would be a list nobody
 * maintains, which is worse than a named gap. What this gate guarantees is that
 * storing a payload cannot happen by ACCIDENT or by increment: it takes either a
 * name that says what it is, or a new open-shaped column, and both are refused
 * until someone edits this file and says why.
 *
 * ## HOW IT CANNOT PASS VACUOUSLY
 *
 * Three ways, and the third is the one that matters:
 *
 *   - Floors on tables and columns inspected. A schema import that resolved to an
 *     empty module reports a clean census, and "I found less" and "there is less"
 *     look identical.
 *   - REQUIRED_TABLES: the census must have REACHED the tables this policy is
 *     about — the two an inference request writes, the BYOK audit trail, and the
 *     email table that proves the traversal sees free-shaped content at all.
 *   - The allow-list's exactness: 36 declared columns must each still exist, so a
 *     traversal that stopped seeing columns fails on all 36 at once.
 *
 * `scripts/test-check-no-payload-persistence.mjs` plants a payload column in a
 * fixture schema and requires this to flag it — the positive control that a
 * clean run is a real absence.
 *
 * Needs `@oxy.so/db` and `@oxy.so/contracts` BUILT, because the schema modules
 * import them. That is why this runs in the `api-test` job after the workspace
 * builds rather than in a job of its own.
 *
 * Usage:  bun scripts/check-no-payload-persistence.mjs
 */

import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// drizzle as the schema sees it: through @oxy.so/db, resolved from the API (scripts/check-drizzle-owner.mjs).
const fromApi = createRequire(resolve(repositoryRoot, 'packages/api/package.json'));
const { getTableColumns, getTableName, is } = await import(
  pathToFileURL(fromApi.resolve('@oxy.so/db/drizzle')).href
);
const { PgTable } = await import(pathToFileURL(fromApi.resolve('@oxy.so/db/drizzle/pg-core')).href);

/**
 * The schema module. Overridable so the fixture test can run the REAL census
 * against a schema holding a planted payload column.
 */
const schemaModulePath = process.env.PAYLOAD_PERSISTENCE_SCHEMA
  ? resolve(process.env.PAYLOAD_PERSISTENCE_SCHEMA)
  : resolve(repositoryRoot, 'packages/api/src/db/schema/index.ts');

/** Fixture schemas hold a handful of tables, so the real floors are lowered — never removed. */
const fixtureFloors = process.env.PAYLOAD_PERSISTENCE_FIXTURE_FLOORS === '1';

/**
 * SQL types a payload could physically live in. Anything else is excluded
 * structurally: a `boolean` cannot hold a prompt however it is named.
 *
 * Matched on the LEADING word of `getSQLType()` with any array dimensions
 * stripped, so `character varying(255)`, `numeric(30, 12)` and `text[]` all
 * classify correctly. The stripping is not cosmetic: drizzle renders an array as
 * `<base>[]`, so a classification keyed on the raw leading word skipped every
 * array column — 38 of them here — while this file claimed to cover `text[]`.
 * Found in review of PR #1029.
 */
const FREE_SHAPED_TYPES = new Set([
  'text',
  'character',
  'varchar',
  'jsonb',
  'json',
  'bytea',
  'tsvector',
]);

/** The subset that can hold an arbitrary STRUCTURE, and therefore a whole request. */
const OPEN_SHAPED_TYPES = new Set(['jsonb', 'json', 'bytea']);

/**
 * Names that say the column holds an inference payload.
 *
 * Matched against the column name with separators removed and lowercased, so
 * `prompt_text`, `promptText` and `PROMPTTEXT` are one pattern. Deliberately
 * specific: a bare `body` or `content` ban would fire on an email body, an app
 * review and a reminder, and a gate that fires on the product gets deleted.
 */
const BANNED_NAME_PATTERNS = [
  { pattern: /prompt/, holds: 'a prompt' },
  { pattern: /completion/, holds: 'a completion' },
  { pattern: /payload/, holds: 'a request or response payload' },
  { pattern: /transcript|chatlog/, holds: 'a conversation transcript' },
  { pattern: /toolarg|toolcall|toolinput|tooloutput/, holds: "a tool call's arguments or result" },
  { pattern: /rawrequest|requestbody|requestjson|requesttext/, holds: 'a raw request' },
  { pattern: /rawresponse|responsebody|responsejson|responsetext/, holds: 'a raw response' },
  { pattern: /messagebody|messagetext|messagecontent|^messages$/, holds: 'chat message content' },
  {
    pattern: /modeloutput|generatedtext|generationtext|inputtext|outputtext/,
    holds: 'model output',
  },
  {
    pattern: /debugcapture|debugpayload|debugtrace|capturedbody|capturedpayload/,
    holds: 'a debug capture',
  },
];

/**
 * Every open-shaped column in the schema, and every column whose NAME matches a
 * banned pattern, with what it actually holds.
 *
 * This list is the schema's own answer to "where could a payload go", written
 * down once so the next open-shaped column is a decision rather than a diff
 * nobody reads. It is exact in both directions — see the header.
 *
 * Nothing here is an inference payload. Where a column holds a customer's own
 * content (an email, a review, an app's key/value entry) the entry says so: that
 * content is the product, and the epic's invariant is about prompts and
 * completions Oxy would be storing on its own initiative.
 */
const DECLARED_FREE_SHAPED_COLUMNS = [
  // ---- saved colours' palettes (migration 0299) ------------------------------------
  {
    table: 'color_palettes',
    column: 'palette',
    holds:
      "the palette Bloom's paint engine solves a saved colour (a preset name or a hex) to: its recipe and each scheme's CSS " +
      'variables and theme colours, every value a colour string. Derived from the colour alone, never from a request.',
  },
  // ---- per-application profiles (OxyHQ/oxy#2602) --------------------------------
  {
    table: 'app_profiles',
    column: 'links',
    holds:
      'the profile links one person chose to show in one application: an array of at most 10 `{ url, title? }` entries (https URL, title cut at 40 characters) the person wrote, enforced by a CHECK; no inference payload.',
  },
  // ---- aid reviews (ADR 0072) ---------------------------------------------------
  {
    table: 'aid_reviews',
    column: 'activity',
    holds:
      'the activity an applicant chose to show a review jury (at most 10 entries of 1000 characters they wrote), cleared 30 days after the final decision; no inference payload.',
  },
  {
    table: 'aid_reviews',
    column: 'jury',
    holds:
      'each jury round’s outcome, vote counts and per-rule finding (closed values and rule keys), no free text; no inference payload.',
  },
  // ---- aid decisions (ADR 0071) -------------------------------------------------
  {
    table: 'aid_decisions',
    column: 'rules',
    holds:
      'the need criteria an aid decision applied, as `{ id, text }` entries a staff person wrote (at most 20, 500 characters each), parsed with the strict contract schema; no inference payload.',
  },
  // ---- the Oxy Keychain (ADR 0063) ----------------------------------------------
  {
    table: 'keychain_roster_entries',
    column: 'signatures',
    holds:
      'one or two `{ signer, signature }` pairs (a member uuid or `recovery`, a 64-byte Ed25519 signature as base64url) over the roster entry, parsed with the contract schema before storage; no inference payload.',
  },
  {
    table: 'keychain_enrollments',
    column: 'member',
    holds:
      'the enrolling device’s roster member `{ id, name, platform, signingKey, boxKey }` (a uuid, a display name of at most 64 characters, a closed platform, two 32-byte public keys), parsed strictly with the contract schema; no inference payload.',
  },
  {
    table: 'organization_profiles',
    column: 'aliases',
    holds:
      'Bounded organizationAliasSchema entries (alias, closed kind, optional language), canonical public directory identity facts; no inference payload or authority evidence.',
  },
  // ---- the shared topic catalogue (ADR 0060) -----------------------------------
  {
    table: 'topic_merges',
    column: 'evidence',
    holds:
      'what an automatic topic merge rested on: `{ sharedNeighbours, volumes: { source, target }, thresholds: { merge, unmerge, margin }, aliasAdded? }`, numbers and one topic name written by the merge service; no content, no inference request or response.',
  },
  // ---- external account identity evidence ------------------------------------
  {
    table: 'external_identities',
    column: 'evidenceLinks',
    holds:
      'at most 32 unique source-asserted Instagram/Threads HTTPS profile URI strings, each at most 2048 characters; no actor document, biography, inference request or response',
  },
  {
    table: 'users',
    column: 'character',
    holds:
      "a bot account's 3D avatar look: the closed avatarCharacterSchema from @oxy.so/contracts, a handful of short catalogue ids (preset, accessory, colour and the like) chosen by the owner or generated from the username; a CHECK allows it on kind = 'bot' rows only, and the API rejects any other key; no text, prompt, completion, tool argument or credential",
  },
  {
    table: 'linked_account_oauth_challenges',
    column: 'providerState',
    holds:
      "the atproto OAuth client library's per-flow state for one linking attempt: authorization " +
      'server issuer, client auth method, PKCE verifier and ephemeral DPoP JWK. No token, no ' +
      'request body; wiped when the challenge is spent and the row lives at most ten minutes',
  },
  {
    table: 'external_identity_actors',
    column: 'evidenceLinks',
    holds:
      'at most 32 unique source-asserted Instagram/Threads HTTPS profile URI strings for this transport, each at most 2048 characters; no source payload or inference content',
  },
  // ---- OTA updates ------------------------------------------------------------
  {
    table: 'app_updates',
    column: 'extra',
    holds: 'the Expo manifest `extra` block, embedded verbatim in the signed manifest',
  },
  {
    table: 'app_updates',
    column: 'metadata',
    holds: 'the string->string Expo manifest metadata dictionary',
  },

  // ---- audit trails -----------------------------------------------------------
  {
    table: 'application_credential_audit_events',
    column: 'metadata',
    holds: 'per-event credential audit detail (which field changed, which grace window)',
  },
  {
    table: 'inference_provider_connection_audit_events',
    column: 'metadata',
    holds:
      'per-event BYOK connection audit detail. The only open-shaped column in the BYOK feature, ' +
      'and therefore the one place a credential leak would land — asserted against a real ' +
      'plaintext in inferenceProviderConnection.service.test.ts',
  },
  {
    table: 'security_activities',
    column: 'metadata',
    holds: 'per-event security detail; carries no IP in any form, per the platform invariant',
  },
  {
    table: 'ethos_transactions',
    column: 'metadata',
    holds: 'the reason and source of a ethos award or correction',
  },
  // ---- delegated agency -------------------------------------------------------
  {
    table: 'app_capability_catalog_registrations',
    column: 'catalog',
    holds:
      'a schema-validated app capability catalog: tool metadata and JSON Schemas, never an invocation or its data',
  },
  {
    table: 'capability_audit_events',
    column: 'event',
    holds:
      'a schema-validated authority decision and bounded result status with hashed idempotency correlation; no tool input or output field',
  },
  {
    table: 'capability_execution_authorizations',
    column: 'limits',
    holds:
      'catalog-declared numeric maxima and exact booleans for one authorized tool; no strings, arrays or tool arguments',
  },
  {
    table: 'agent_requester_ceilings',
    column: 'limits',
    holds:
      "catalog-declared numeric maxima and exact booleans an agent owner's ceiling sets per tool (ADR 0042); no strings, arrays or tool arguments",
  },
  {
    table: 'agent_requester_ceilings',
    column: 'toolOverrides',
    holds:
      "a ceiling's per-tool allow/deny decisions: objects of exactly a catalogue tool name and 'allow' | 'deny', never a tool argument",
  },
  {
    table: 'delegation_limits',
    column: 'value',
    holds:
      'one catalog-declared finite numeric maximum or exact boolean, never a string, list or tool argument',
  },
  {
    table: 'normalized_app_event_outbox',
    column: 'event',
    holds:
      'a schema-validated normalized Inbox event: stable ids, exact account/mailbox resource, ' +
      'event type/time and minimal routing metadata (message id, mailbox id, sender, subject or ' +
      'response classification); never the message body, headers, prompt, completion or tool data',
  },

  // ---- email: the customer's own mailbox --------------------------------------
  {
    table: 'email_outbox',
    column: 'payload',
    holds: 'a queued outbound email the USER composed — their mail, not an inference payload',
  },
  {
    table: 'email_saved_searches',
    column: 'filters',
    holds: 'a saved mailbox search: labels, senders, date bounds',
  },
  {
    table: 'messages',
    column: 'headers',
    holds: 'the RFC 5322 headers of a received email, as received',
  },
  {
    table: 'messages',
    column: 'cardData',
    holds:
      'the extracted rich card for an email (flight, order, event); shape differs per card type',
  },
  {
    table: 'messages',
    column: 'highlights',
    holds: 'display-only search highlight chips for an email',
  },

  // ---- files ------------------------------------------------------------------
  {
    table: 'files',
    column: 'metadata',
    holds: 'uploaded-file metadata: dimensions, duration, checksum',
  },
  // ---- ADR 0043: the file lifecycle, reconciliation and file events -----------
  {
    table: 'file_lifecycle_sweeps',
    column: 'counts',
    holds:
      'per sweep step, integer counters (due, acted, failed, withObject) of files the lifecycle sweep matched; no file content, no request',
  },
  {
    table: 'file_lifecycle_sweeps',
    column: 'samples',
    holds:
      'per sweep step, at most 100 file ids with their owner id, size and clock timestamp — the report an operator reviews; no file content, no request',
  },
  {
    table: 'file_reference_reconciliations',
    column: 'result',
    holds:
      "a committed reconciliation's integer counts (added, removed, unchanged, refused) and dryRun flag; no inventory item, no request",
  },
  {
    table: 'content_claim_events',
    column: 'details',
    holds:
      "the shape of one action on a content claim (ADR 0043 D10), composed by Oxy: target ids, counts of hashes, files and accounts a block reached, whether a claim is an erasure request — never the claimant's identity or statement (sealed in content_claim_claimants), no file content, no prompt, completion or credential",
  },
  {
    table: 'statements_of_reasons',
    column: 'contentRef',
    holds:
      'what a statement of reasons says was restricted (DSA art. 17): the application, an entity type and id in its own namespace and Oxy file ids; no content, no prompt, completion or credential',
  },
  {
    table: 'statements_of_reasons',
    column: 'contest',
    holds:
      'how a statement says the decision can be contested: closed kind and handler, a deep link Oxy builds, a deadline, and an opaque reference of short strings (CrowdSource case and decision ids) the writing application stored; no content, no prompt, completion or credential',
  },
  {
    table: 'statements_of_reasons',
    column: 'redress',
    holds:
      'the routes of redress a statement lists (DSA art. 17(3)(f)): a closed kind, fixed or Oxy-composed text, a link and the name of an authority and its member state; no content, no prompt, completion or credential',
  },
  {
    table: 'statement_of_reasons_events',
    column: 'data',
    holds:
      'what happened to a statement afterwards: a contest outcome from a closed set and a short summary of the reasons; no content, no prompt, completion or credential',
  },
  {
    table: 'moderation_directives',
    column: 'ack',
    holds:
      "an application's answer to a directive: a closed outcome, a time, the account id of the author of a page and the Oxy file ids it showed; no content, no prompt, completion or credential",
  },
  {
    table: 'file_event_deliveries',
    column: 'payload',
    holds:
      "the file event Oxy itself composes for an application (ADR 0043 D9): event id, closed type, timestamp, file id, owner KIND, visibility and status, and that application's own (entityType, entityId) references — nothing a caller sent, no file content, no prompt, completion or credential",
  },
  {
    table: 'file_upload_sessions',
    column: 'metadata',
    holds:
      "a large upload's uploaded-file metadata (ADR 0043 stage 4b), copied to files.metadata when the session becomes a file — the same shape as that column; no file content, no prompt, completion or credential",
  },
  {
    table: 'file_upload_sessions',
    column: 'reference',
    holds:
      'the one (entityType ≤128 chars, entityId ≤256 chars) reference a large upload registers for its application once it is a file (ADR 0043 D4); strict schema, nothing else',
  },
  {
    table: 'file_variants',
    column: 'metadata',
    holds: 'per-variant metadata of a derived image, video or audio rendition',
  },
  // ---- ADR 0043 stages 4b and 4c: large uploads, imports and recordings -------
  {
    table: 'file_upload_sessions',
    column: 'metadata',
    holds:
      "the file metadata a large upload's file will carry (the same object `files.metadata` holds: dimensions, duration, the caller's descriptive keys) — never the bytes, no prompt, completion or credential",
  },
  {
    table: 'file_upload_sessions',
    column: 'reference',
    holds:
      'the one (entityType, entityId) reference the uploading application registers for itself once the upload is a file',
  },
  {
    table: 'file_ingests',
    column: 'metadata',
    holds:
      "the file metadata a large import's or recording's file will carry (the same object `files.metadata` holds, with the server-owned `audioOptions`) — never the bytes, no prompt, completion or credential",
  },
  {
    table: 'file_ingests',
    column: 'reference',
    holds:
      'the one (entityType, entityId) reference the creating application registers for itself once the ingest is a file',
  },

  // ---- the follow graph -------------------------------------------------------
  {
    table: 'follow_events',
    column: 'payload',
    holds: 'bounded extra detail on a follow event; never required to interpret the event',
  },
  {
    table: 'follow_targets',
    column: 'capabilities',
    holds: 'what a follow target supports (notifications, contexts)',
  },
  {
    table: 'follow_target_kinds',
    column: 'capabilities',
    holds: 'the capability template for a kind of follow target',
  },
  {
    table: 'follow_targets',
    column: 'metadataSnapshot',
    holds: 'bounded display metadata of a target: name, handle, icon, deep link',
  },

  // ---- ethos and civic validation ---------------------------------------
  {
    table: 'reporter_ethos_profiles',
    column: 'confirmedByFamily',
    holds: 'per-report-family confirmation counts',
  },
  {
    table: 'reporter_ethos_profiles',
    column: 'rejectedByFamily',
    holds: 'per-report-family rejection counts',
  },
  {
    table: 'reviewer_ethos_profiles',
    column: 'categoryReliability',
    holds: 'per-category reviewer reliability scores',
  },
  {
    table: 'reviewer_ethos_profiles',
    column: 'languageReliability',
    holds: 'per-language reviewer reliability scores',
  },
  {
    table: 'validation_requests',
    column: 'payload',
    holds: 'the civic claim body jurors inspect — a DNI validation claim, not a model request',
  },
  {
    table: 'validation_requests',
    column: 'payloadHash',
    holds: 'the SHA-256 the signed juror verdict binds to; a hash cannot hold what it hashes',
  },
  {
    table: 'validation_requests',
    column: 'candidateSnapshot',
    holds: 'the `{userId, weight}` juror pool at selection time; audit only',
  },
  {
    table: 'validation_votes',
    column: 'envelope',
    holds: "a juror's signed vote envelope, verbatim",
  },

  // ---- identity ---------------------------------------------------------------
  {
    table: 'signed_records',
    column: 'envelope',
    holds: 'a signed identity record envelope, verbatim',
  },
  {
    table: 'identity_link_requests',
    column: 'proof',
    holds:
      'the `link_identity` root proof Commons posted, as `identityProofSchema` validated it: `{ v, challenge, expiresAt, signature }` — a signature over fixed claims, never a request or response',
  },
  {
    table: 'verifiable_credentials',
    column: 'claims',
    holds: 'the claims of a verifiable credential',
  },

  // ---- misc -------------------------------------------------------------------
  {
    table: 'access_provider_periods',
    column: 'payload',
    holds:
      'strict whitelisted normalized paid-line access projection: provider/account/live/environment, invoice/line/price IDs, subscription/source/segment IDs, payer/beneficiary, offer/version/origin, quantity one and period; no raw provider event, inference content or financial balance',
  },
  {
    table: 'access_provider_periods',
    column: 'payloadSha256',
    holds:
      'SHA-256 of that canonical normalized paid-line access projection, never its raw provider payload',
  },
  {
    table: 'access_provider_events',
    column: 'payload',
    holds:
      'strict normalized delivery mapping: schema version, provider/account/live/environment, event ID/time, source/evidence IDs and paid-line projection SHA-256; no raw provider event, inference content or financial balance',
  },
  {
    table: 'access_provider_events',
    column: 'payloadSha256',
    holds: 'SHA-256 of that canonical normalized delivery mapping, never raw provider content',
  },
  { table: 'topics', column: 'translations', holds: 'per-locale topic labels' },
  {
    table: 'user_analytics',
    column: 'demographicsCountries',
    holds: 'aggregate audience counts per country; no per-user location and no IP',
  },
  {
    table: 'user_analytics',
    column: 'demographicsLanguages',
    holds: 'aggregate audience counts per language',
  },
  {
    table: 'user_app_data',
    column: 'value',
    holds:
      'whatever an application stored under its own namespace and key. Shape-less by design and ' +
      'the application is its controller; no Oxy inference path writes here, which is what keeps ' +
      'it out of this policy',
  },
];

/**
 * Tables the census must have REACHED. This is the positive control: the floors
 * below catch a traversal that found nothing, and these catch one that found
 * plenty while missing the part the policy is about.
 *
 * Not the table list — the table list comes from the module. These four are named
 * because each proves something different: the two an inference request writes,
 * the BYOK audit trail, and `messages`, which is where free-shaped customer
 * content actually lives.
 */
const REQUIRED_TABLES = [
  'inference_usage_events',
  'usage_receipts',
  'inference_provider_connection_audit_events',
  'messages',
];

const MINIMUM_TABLES = fixtureFloors ? 1 : 140;
const MINIMUM_COLUMNS = fixtureFloors ? 1 : 1700;

/**
 * The fixture test builds its planted-column cases from the same patterns and the
 * same declared list, so a pattern added here is covered automatically.
 */
if (process.env.PAYLOAD_PERSISTENCE_EMIT_POLICY === '1') {
  console.log(
    JSON.stringify({
      banned: BANNED_NAME_PATTERNS.map((entry) => ({
        source: entry.pattern.source,
        holds: entry.holds,
      })),
      declared: DECLARED_FREE_SHAPED_COLUMNS.map((entry) => ({
        table: entry.table,
        column: entry.column,
      })),
      requiredTables: REQUIRED_TABLES,
    }),
  );
  process.exit(0);
}

let schema;
try {
  schema = await import(pathToFileURL(schemaModulePath).href);
} catch (error) {
  console.error(
    `The schema module ${schemaModulePath} could not be imported, so no column was inspected:\n${error.message}\n\nIt imports @oxy.so/db and @oxy.so/contracts, which resolve into their built \`dist/\`. Run\n\`bun run --filter @oxy.so/contracts build\` and \`bun run --filter @oxy.so/db build\` first.`,
  );
  process.exit(1);
}

const problems = [];
const findings = [];

/** Separators removed and lowercased, so one pattern covers every spelling. */
const normalise = (name) => name.replace(/[^A-Za-z0-9]/g, '').toLowerCase();

const seenTables = new Set();
const seenColumns = new Set();
let columnsInspected = 0;
let freeShapedInspected = 0;

for (const exported of Object.values(schema)) {
  if (!is(exported, PgTable)) continue;
  const table = getTableName(exported);
  seenTables.add(table);

  for (const column of Object.values(getTableColumns(exported))) {
    columnsInspected += 1;
    const sqlType = column.getSQLType();
    // Array dimensions stripped before the lookup — see FREE_SHAPED_TYPES. An
    // array of prompts is a list of prompts, and `jsonb[]` can hold an entire
    // request just as `jsonb` can.
    const leadingType = sqlType.split(/[\s(]/)[0].replace(/(?:\[\])+$/, '');
    if (!FREE_SHAPED_TYPES.has(leadingType)) continue;
    freeShapedInspected += 1;

    const normalised = normalise(column.name);
    const key = `${table}.${column.name}`;
    const openShaped = OPEN_SHAPED_TYPES.has(leadingType);
    const banned = BANNED_NAME_PATTERNS.find((entry) => entry.pattern.test(normalised));

    if (openShaped || banned !== undefined) {
      seenColumns.add(key);
      const declared = DECLARED_FREE_SHAPED_COLUMNS.some(
        (entry) => entry.table === table && entry.column === column.name,
      );
      if (!declared) {
        findings.push({
          key,
          sqlType,
          why:
            banned !== undefined
              ? `its name says it holds ${banned.holds}`
              : `it is \`${sqlType}\`, which can hold an entire request`,
        });
      }
    }
  }
}

// ── The allow-list is exact in the other direction too ─────────────────────
for (const entry of DECLARED_FREE_SHAPED_COLUMNS) {
  const key = `${entry.table}.${entry.column}`;
  if (seenColumns.has(key)) continue;
  problems.push(
    `DECLARED_FREE_SHAPED_COLUMNS names ${key}, which this census did not find as an open-shaped or payload-named column. The column was dropped, renamed, or narrowed to a closed type — delete the entry, so the list keeps describing the schema.`,
  );
}

// ── Vacuity floors and the positive control ───────────────────────────────
if (seenTables.size < MINIMUM_TABLES) {
  problems.push(
    `${seenTables.size} table(s) inspected is below the ${MINIMUM_TABLES} floor. The barrel or the traversal is broken, and a census that inspected nothing reports exactly what a clean schema reports.`,
  );
}
if (columnsInspected < MINIMUM_COLUMNS) {
  problems.push(
    `${columnsInspected} column(s) inspected is below the ${MINIMUM_COLUMNS} floor. Tables were found but their columns were not being read.`,
  );
}
for (const table of REQUIRED_TABLES) {
  if (seenTables.has(table)) continue;
  problems.push(
    `${table} was not among the tables inspected. It is one of the tables this policy is ABOUT, so a census that misses it can report a clean result while never looking at the place a payload would go.`,
  );
}

// ── Verdict ───────────────────────────────────────────────────────────────
if (findings.length > 0 || problems.length > 0) {
  console.error('Payload-persistence guard FAILED:\n');
  for (const finding of findings) {
    console.error(`  ${finding.key} (${finding.sqlType}) — ${finding.why}\n`);
  }
  for (const problem of problems) console.error(`  ${problem}\n`);
  if (findings.length > 0) {
    console.error(
      '  Oxy persists no prompt, completion, chat message body or tool argument. That is ADR\n' +
        '  0016 and docs/inference/data-policy.md, and #972 section 12 requires any future debug\n' +
        '  capture to be explicit opt-in, time-limited, encrypted with a key Oxy does not hold in\n' +
        '  PostgreSQL, audited and PII-redacted BEFORE it exists — not afterwards. No secret\n' +
        '  backend is wired in this deployment (ADR 0013), so the encryption precondition cannot\n' +
        '  be met today and a capture table cannot honestly land.\n\n' +
        '  If the column above holds something else, add a DECLARED_FREE_SHAPED_COLUMNS entry in\n' +
        '  scripts/check-no-payload-persistence.mjs saying what it holds, in the same commit as\n' +
        '  the column.\n',
    );
  }
  process.exit(1);
}

console.log(
  `Payload-persistence guard passed — ${seenTables.size} tables / ${columnsInspected} columns ` +
    `inspected, ${freeShapedInspected} of them free-shaped; ` +
    `${DECLARED_FREE_SHAPED_COLUMNS.length} declared open-shaped or payload-named columns all still ` +
    `present; ${REQUIRED_TABLES.length} required tables reached.`,
);

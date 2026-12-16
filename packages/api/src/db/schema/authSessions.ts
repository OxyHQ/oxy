/**
 * `auth_sessions` — one cross-app authorization REQUEST, from QR to approval.
 *
 * Ported from `models/AuthSession.ts`. One request model, one state machine
 * (`pending → authorized → consumed`, plus `cancelled` / `expired`), every
 * delivery surface (popup / push / QR / deep link) converging on it.
 *
 * ## Progress is timestamps, never statuses
 *
 * `push_sent_at` and `opened_at` ride BESIDE `status`, never inside it, so a
 * delivery signal can never be mistaken for an authorization. That is a schema
 * property here, not a convention: `status` has a CHECK listing five values and
 * neither "pushed" nor "opened" is among them.
 *
 * ## `oauth` stays NULL as a WHOLE
 *
 * The OAuth binding is absent on a device-sign-in row, never an empty object
 * that reads as truthy. Flattened to columns, that is stated as a constraint:
 *
 *   - `auth_sessions_oauth_binding_check` — every `oauth_*` column is NULL
 *     together or present together. There is no half-bound request.
 *   - `auth_sessions_oauth_purpose_check` — the binding is present if and only
 *     if `purpose = 'oauth_authorization'`, which is what
 *     `resolveOAuthContext` (`authSession.service.ts:64`) already refuses to
 *     read otherwise, and what the single write site
 *     (`routes/auth.ts:759`) already writes as a pair.
 *
 * `oauth_subject_account_id` is OUTSIDE the all-or-nothing group: it is optional
 * even within a bound request (`subjectAccountId` defaults to null), so folding
 * it in would forbid an ordinary non-delegated OAuth
 * request.
 *
 * ## Expiry
 *
 * A one-hour grace past the deadline so a late poll gets "expired" rather than
 * "never existed". Registered in `db/expiry.ts` with `retentionSeconds: 3600`.
 * `authSession.service.ts:280` filters `expiresAt > now` itself, so the sweep
 * is housekeeping.
 */

import { sql } from '@oxy.so/db/drizzle';
import { boolean, check, index, integer, pgTable, text, unique } from '@oxy.so/db/drizzle/pg-core';
import { COMMONS_DENY_REASONS } from '@oxy.so/contracts';
import { applications } from './applications';
import { createdAt, generatedId, timestamptz, updatedAt } from '@oxy.so/db';
import { users } from './users';
import { sessions } from './sessions';
import { deviceCredentials } from './deviceCredentials';
import { deviceSessions } from './deviceSessions';

/** The authoritative state machine. Delivery progress is never one of these. */
export const AUTH_SESSION_STATUSES = [
  'pending',
  'authorized',
  'consumed',
  'expired',
  'cancelled',
] as const;

/** What the request authorizes: a device sign-in, or an OAuth code. */
export const AUTH_SESSION_PURPOSES = ['device_sign_in', 'oauth_authorization'] as const;

/** PKCE transform accepted on a bound request. `plain` is refused at bind time. */
export const AUTH_SESSION_CHALLENGE_METHODS = ['S256'] as const;

/**
 * Longest `requester_label` the approval screen will store.
 *
 * A fail-CLOSED guard, not formatting: every
 * derived label is a handful of characters ("Chrome on Windows"), so a future
 * writer that tried to persist a full User-Agent here fails instead of quietly
 * turning this column into a fingerprint. Enforced as a CHECK.
 */
export const AUTH_SESSION_REQUESTER_LABEL_MAX_LENGTH = 64;

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: generatedId(),
    /**
     * The 128-bit SECRET held only by the originating client; presenting it
     * claims the result. PROTECTED (`protectedColumns.ts`) — `POST
     * /auth/session/claim` takes no bearer, so disclosing this column is
     * account takeover.
     */
    sessionToken: text().notNull(),
    /**
     * The PUBLIC single-use approval handle carried in the QR / deep link. Safe
     * to display by construction — approving with it is key-signed.
     *
     * Nullable + plain `UNIQUE`. Postgres treats NULLs as DISTINCT, so absent
     * handles never collide; absent must NOT become `''`, which would collide
     * for real.
     */
    authorizeCode: text(),
    /**
     * The SHORT public approval handle a person types (`BCDF2345`, shown
     * `BCDF-2345`; `@oxy.so/contracts`' `deviceUserCode`): eight characters
     * drawn by the server from 28 unambiguous symbols. It names the same request
     * as `authorizeCode` and resolves only while the request is pending and
     * unexpired (`resolveDeviceUserCode`), behind a per-client lookup rate and a
     * lockout after repeated misses. Stored canonical (upper case, no hyphen).
     *
     * Nullable + plain `UNIQUE`, like `authorize_code`: rows created before it
     * existed hold NULL, and a collision at create is drawn again.
     */
    userCode: text(),
    /** Browser Origin the request was started from; shown on the approval screen. */
    boundOrigin: text(),
    /**
     * Anti-phishing signal: a platform-trusted Application proved it was running
     * on one of its OWN registered redirect origins. Never a gate by itself.
     */
    originVerified: boolean().notNull().default(false),
    /**
     * COARSE, display-only client label ("Chrome on Windows"), derived
     * SERVER-side from the request's own User-Agent. This is the WHOLE requester
     * descriptor: no raw User-Agent, no IP, no geolocation, no country is stored
     * anywhere on this path (platform-wide no-IP-at-rest invariant). NULL for a
     * native caller. See the length CHECK below.
     */
    requesterLabel: text(),
    /** Random nonce echoed in the QR payload. Audit only; not a binding check. */
    challengeNonce: text(),
    /**
     * The application asking. `CASCADE`, as the deferred-FK ledger decided
     * before `applications` landed: the whole approval screen — name, icon,
     * scopes — is resolved from it, so a request that can no longer name who is
     * asking must not be approvable.
     */
    applicationId: text()
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    /** Central device id of the browser that STARTED the request. Not a row id. */
    deviceId: text(),
    status: text({ enum: AUTH_SESSION_STATUSES }).notNull().default('pending'),
    purpose: text({ enum: AUTH_SESSION_PURPOSES }).notNull().default('device_sign_in'),

    // ---- the OAuth binding (all-or-nothing; see the header) ----------------
    /** Exact redirect URI, validated against the Application allowlist at bind time. */
    oauthRedirectUri: text(),
    oauthCodeChallenge: text(),
    oauthCodeChallengeMethod: text({ enum: AUTH_SESSION_CHALLENGE_METHODS }),
    /** `NOT NULL` only in the sense the group CHECK enforces; `{}` means "no scopes". */
    oauthScopes: text().array(),
    /** Application lane at request creation; changing classification requires a fresh request. */
    oauthAuthority: text({ enum: ['first_party', 'external'] }),
    /**
     * OPTIONAL delegated subject — the account the app will act AS. `CASCADE`:
     * a request to act as a deleted account can never be finalized, and `SET
     * NULL` would convert a delegated request into a plain self-grant, dropping
     * the `account:act_as` re-check that runs at both approval and finalize.
     */
    oauthSubjectAccountId: text().references(() => users.id, { onDelete: 'cascade' }),

    /**
     * The `auth_codes.id` RESERVED for this request's one and only code.
     *
     * Deliberately carries NO foreign key. `finalizeCommonsOAuth`
     * (`authSession.service.ts:581`) mints the id and writes it in the SAME
     * atomic update that spends the request — BEFORE `issueAuthCode` inserts the
     * row, and the mint may then fail, leaving an id that will never become one.
     * A constraint would reject that write and destroy the single-use guarantee
     * it exists to provide; `SET NULL` would be worse still, resurrecting a
     * spent request as un-finalized the moment the code's own 5-minute sweep ran
     * and letting it mint a SECOND authorization code. Recorded in
     * `ID_COLUMNS_WITHOUT_FOREIGN_KEY`.
     */
    finalizedAuthCodeId: text(),
    /**
     * Why a pending request was denied, from a closed set. `'not_me'` marks a
     * denial the approver reported as one they never started; an ordinary cancel
     * is `'declined'` or absent.
     */
    deniedReason: text({ enum: COMMONS_DENY_REASONS }),
    /** Public key of the identity that approved. */
    authorizedBy: text(),
    /**
     * The approving identity. `CASCADE`: an approval by a deleted account must
     * not stay claimable, and `SET NULL` would leave an `authorized` row whose
     * approver is unknown.
     */
    authorizedUserId: text().references(() => users.id, { onDelete: 'cascade' }),
    /** `sessions.session_id` of the minted session. No constraint — see the ledger. */
    authorizedSessionId: text(),
    /** OAuth bearer approver, never the result session. Deleting it cancels the approval. */
    approvedBySessionId: text().references(() => sessions.sessionId, { onDelete: 'cascade' }),
    /** DELIVERY PROGRESS — when the request was pushed to capable installs. */
    pushSentAt: timestamptz(),
    /** DELIVERY PROGRESS — when an approval surface first opened it. Written once. */
    openedAt: timestamptz(),
    consumedAt: timestamptz(),
    /**
     * The holder credential the claim issued to the claiming device (a device
     * sign-in's `POST /auth/session/claim`). It is the device proof a platform
     * redeems once, within minutes of the claim, for its platform credential
     * (`POST /session/device/platform`, ADR 0058 2.1, amended 2026-11-08): the
     * QR approval is what authenticates, and this binds the proof to the request
     * and to the application that started it. `SET NULL`: a credential retired
     * (redeemed, revoked, evicted) leaves nothing to redeem.
     */
    claimedCredentialId: text().references(() => deviceCredentials.id, { onDelete: 'set null' }),
    /**
     * The REDEMPTION of that proof (ADR 0058 R7). Redeeming deletes the proof's
     * credential, so the setup client holds nothing that works; what makes the
     * redemption repeatable lives here instead, on the claim, for the claim's
     * own ten minutes:
     *
     * - `redeemedProofHash`: sha256 (hex) of the redeemed proof's secret;
     * - `redeemedDeviceSessionId`: the device it was redeemed on. `SET NULL`:
     *   a device deleted leaves nothing to repeat;
     * - `redemptionKeyHash`: sha256 (hex) of the key the platform SERVICE sent
     *   with the first redemption (never shown to its setup client). NULL when
     *   it sent none: that redemption is never repeated;
     * - `redemptionAttempt`: the latest redemption of the proof (1, then one
     *   more per repetition). Only the latest issues: an earlier one still in
     *   flight is superseded and issues nothing;
     * - `redemptionCredentialId`: the platform credential the latest redemption
     *   issued, revoked when a repetition issues the next. `SET NULL`: a
     *   credential revoked otherwise leaves nothing to revoke.
     *
     * A repetition needs the same proof AND the same key, on the same device,
     * by the same application, within ten minutes of the claim
     * (`services/platformPromotion.service.ts`).
     */
    redeemedProofHash: text(),
    redeemedDeviceSessionId: text().references(() => deviceSessions.id, {
      onDelete: 'set null',
    }),
    redemptionKeyHash: text(),
    redemptionAttempt: integer().notNull().default(0),
    redemptionCredentialId: text().references(() => deviceCredentials.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamptz().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('auth_sessions_session_token_key').on(t.sessionToken),
    unique('auth_sessions_authorize_code_key').on(t.authorizeCode),
    unique('auth_sessions_user_code_key').on(t.userCode),
    index('auth_sessions_application_id_idx').on(t.applicationId),
    // Supports the expiry sweep in `db/expiry.ts`.
    index('auth_sessions_expires_at_idx').on(t.expiresAt),
    // The platform promotion finds the claim by the credential its proof names.
    index('auth_sessions_claimed_credential_id_idx').on(t.claimedCredentialId),
    // A repetition finds the redemption by the proof it presents (R7).
    index('auth_sessions_redeemed_proof_hash_idx')
      .on(t.redeemedProofHash)
      .where(sql`${t.redeemedProofHash} is not null`),
    // The foreign keys' own indexes: deleting a device or a credential finds
    // the claims that name it.
    index('auth_sessions_redeemed_device_session_id_idx')
      .on(t.redeemedDeviceSessionId)
      .where(sql`${t.redeemedDeviceSessionId} is not null`),
    index('auth_sessions_redemption_credential_id_idx')
      .on(t.redemptionCredentialId)
      .where(sql`${t.redemptionCredentialId} is not null`),
    // No `(session_token, status)` index: it would be redundant.
    // `auth_sessions_session_token_key` is UNIQUE, so the lookup already lands
    // on one row and `status` is a free check on it.

    check(
      'auth_sessions_oauth_authority_check',
      sql`${t.oauthAuthority} in ('first_party', 'external')`,
    ),
    check(
      'auth_sessions_status_check',
      sql`${t.status} in (${sql.raw(AUTH_SESSION_STATUSES.map((value) => `'${value}'`).join(', '))})`,
    ),
    index('auth_sessions_approved_by_session_idx')
      .on(t.approvedBySessionId)
      .where(sql`${t.approvedBySessionId} is not null`),
    check(
      'auth_sessions_approved_by_purpose_check',
      sql`${t.approvedBySessionId} is null or ${t.purpose} = 'oauth_authorization'`,
    ),
    check(
      'auth_sessions_purpose_check',
      sql`${t.purpose} in (${sql.raw(AUTH_SESSION_PURPOSES.map((value) => `'${value}'`).join(', '))})`,
    ),
    check(
      'auth_sessions_denied_reason_check',
      sql`${t.deniedReason} in (${sql.raw(COMMONS_DENY_REASONS.map((value) => `'${value}'`).join(', '))})`,
    ),
    check(
      'auth_sessions_oauth_code_challenge_method_check',
      sql`${t.oauthCodeChallengeMethod} in (${sql.raw(AUTH_SESSION_CHALLENGE_METHODS.map((value) => `'${value}'`).join(', '))})`,
    ),
    // The binding is present as a WHOLE or absent as a whole.
    check(
      'auth_sessions_oauth_binding_check',
      sql`(${t.oauthRedirectUri} is null and ${t.oauthCodeChallenge} is null and ${t.oauthCodeChallengeMethod} is null and ${t.oauthScopes} is null)
        or (${t.oauthRedirectUri} is not null and ${t.oauthCodeChallenge} is not null and ${t.oauthCodeChallengeMethod} is not null and ${t.oauthScopes} is not null)`,
    ),
    // …and it belongs to exactly one purpose. A device-sign-in row carrying an
    // OAuth binding, or an `oauth_authorization` row carrying none, is a request
    // no path can finalize — `resolveOAuthContext` refuses both.
    check(
      'auth_sessions_oauth_purpose_check',
      sql`(${t.purpose} = 'oauth_authorization') = (${t.oauthRedirectUri} is not null)`,
    ),
    // A delegated subject only means something inside a bound request.
    check(
      'auth_sessions_oauth_subject_requires_binding_check',
      sql`${t.oauthSubjectAccountId} is null or ${t.oauthRedirectUri} is not null`,
    ),
    // The fail-closed length guard on `requester_label`.
    check(
      'auth_sessions_requester_label_length_check',
      sql`${t.requesterLabel} is null or char_length(${t.requesterLabel}) <= ${sql.raw(String(AUTH_SESSION_REQUESTER_LABEL_MAX_LENGTH))}`,
    ),
  ],
);

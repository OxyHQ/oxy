import { accountInvitations } from './schema/accountInvitations';
import { firstPartyTasks, FIRST_PARTY_TASK_RETENTION_SECONDS } from './schema/agency';
import {
  firstPartyDelegationActivity,
  FIRST_PARTY_DELEGATION_ACTIVITY_RETENTION_SECONDS,
} from './schema/firstPartyDelegationActivity';
import {
  updateCheckCounts,
  UPDATE_CHECK_COUNT_RETENTION_SECONDS,
} from './schema/updateCheckCounts';
/**
 * Expiry Sweep Registry — row expiry for this schema
 *
 * Postgres has no TTL index. Fourteen tables need their rows expired, so every
 * table that needs it adds an entry here rather than growing its own cleanup path.
 * The mechanism that reads this registry (`sweepExpiredRows`,
 * `sweepAllExpiredRows`) lives in `@oxy.so/db/expiry` — shared plumbing with no
 * opinion on which tables to sweep. This registry is this schema's own data.
 *
 * ## The shape
 *
 * An entry says: delete a row once `<column>` is more than N seconds in the
 * past.
 *
 *   { table, column, retentionSeconds }  →  delete where column <= now() - N
 *
 * Three uses collapse into it:
 *
 *   - `retentionSeconds: 0` on `expiresAt` — the column IS the deadline.
 *   - `retentionSeconds: N` on `createdAt`/`timestamp` — a retention window
 *     on a birth column.
 *   - `retentionSeconds: N` on `expiresAt` — a deliberate GRACE window: the
 *     row outlives its own deadline by N seconds so a read can still answer
 *     "expired" rather than "never existed". Same entry, different column.
 *
 * ## Coexistence with read paths — the part that must not be lost
 *
 * A sweep runs on an interval, so an expired row stays readable until the next
 * pass. Two classes of read
 * path exist today and they are NOT interchangeable:
 *
 *   (A) Reads that filter on expiry themselves — `expiresAt: { $gt: new Date() }`
 *       in `session.controller.ts:297`, `authSession.service.ts:280`,
 *       `authLinking.ts:303`. For these the sweep is pure housekeeping;
 *       correctness never depends on it. **Port every one of those filters
 *       verbatim.** Dropping one because "the sweep handles it" turns a bounded
 *       lag into a live credential.
 *
 *   (B) Reads that do NOT filter and rely on the row already being gone —
 *       `senderAvatar.service.ts:179` and `:208` return the cached row with no
 *       expiry predicate and no application-side check. For those the sweep is
 *       a CORRECTNESS mechanism, not housekeeping, and the interval is how
 *       stale a served value can be. The right fix on port is to add the
 *       read-side filter and move them into class (A) — then the sweep is
 *       housekeeping everywhere and no table's correctness depends on a job
 *       running.
 *
 * ## Scheduling
 *
 * `sweepExpiredRows` / `sweepAllExpiredRows` (`@oxy.so/db/expiry`) are the
 * mechanism; `server.ts` is what runs them, on
 * {@link EXPIRY_SWEEP_INTERVAL_MS}, alongside the other unref'd sweeps in
 * `bootstrap()`. A registry with no caller is the failure this module is most
 * exposed to — every entry below reads as a retention that is enforced, and an
 * unscheduled sweep makes every one of them false at once, silently and with no
 * symptom until disk. `__tests__/scheduledSweeps.test.ts` asserts the
 * registration against the real entrypoint for exactly that reason.
 */

import type { ExpirySweepTarget } from '@oxy.so/db/expiry';
import { AFFINITY_EVENT_SEEN_TTL_SECONDS } from '../utils/recommendationWeights';
import { ACCOUNT_EVENT_RETENTION_SECONDS, accountEvents } from './schema/accountEvents';
import { appAffinitySeenEvents } from './schema/appAffinitySeenEvents';
import {
  STORAGE_OBJECT_DELETION_RETENTION_SECONDS,
  storageObjectDeletions,
} from './schema/storageObjectDeletions';
import {
  FILE_EVENT_DELIVERY_RETENTION_SECONDS,
  fileEventDeliveries,
} from './schema/fileEventDeliveries';
import {
  APP_INVITATION_EMAIL_RETENTION_SECONDS,
  applicationInvitationEmails,
} from './schema/applicationInvitationEmails';
import {
  FILE_UPLOAD_SESSION_RETENTION_SECONDS,
  fileUploadSessions,
} from './schema/fileUploadSessions';
import { FILE_INGEST_RETENTION_SECONDS, fileIngests } from './schema/fileIngests';
import { PLAY_SESSION_RETENTION_SECONDS, filePlaySessions } from './schema/filePlaySessions';
import {
  CONTENT_CLAIM_NOTIFICATION_RETENTION_SECONDS,
  contentClaimClaimants,
  contentClaimCounterNotices,
  contentClaimNotifications,
  contentClaimSuitNotices,
} from './schema/contentClaims';
import {
  MODERATION_MAIL_RETENTION_SECONDS,
  moderationMailOutbox,
} from './schema/moderationMailOutbox';
import {
  FILE_LIFECYCLE_SWEEP_RETENTION_SECONDS,
  fileLifecycleSweeps,
} from './schema/fileLifecycleSweeps';
import {
  FILE_REFERENCE_RECONCILIATION_RETENTION_SECONDS,
  fileReferenceReconciliations,
} from './schema/fileReferenceReconciliations';
import {
  CREDENTIAL_AUDIT_RETENTION_SECONDS,
  applicationCredentialAuditEvents,
} from './schema/applicationCredentialAuditEvents';
import { authChallenges } from './schema/authChallenges';
import { authCodes } from './schema/authCodes';
import { authSessions } from './schema/authSessions';
import { civicNonces } from './schema/civicNonces';
import { deviceJoinCodes } from './schema/deviceJoinCodes';
import {
  PROVIDER_CONNECTION_AUDIT_RETENTION_SECONDS,
  inferenceProviderConnectionAuditEvents,
} from './schema/inferenceProviderConnectionAuditEvents';
import { identityProofChallenges } from './schema/identityProofChallenges';
import { KEYCHAIN_ENROLLMENT_GRACE_SECONDS, keychainEnrollments } from './schema/keychain';
import { appAssertionChallenges } from './schema/appAssertionChallenges';
import { APP_ATTEST_KEY_RETENTION_SECONDS, appAttestKeys } from './schema/appAttestKeys';
import { emailVerifications } from './schema/emailVerifications';
import { emailSignInRequests } from './schema/emailSignInRequests';
import { signInSecondFactorChallenges } from './schema/signInChallenges';
import { identityLinkRequests } from './schema/identityLinkRequests';
import { linkedAccountOauthChallenges } from './schema/userLinkedAccounts';
import { domainVerifications } from './schema/domainVerifications';
import {
  mcpOauthAccessTokens,
  mcpOauthAccountLinkIntents,
  mcpOauthAuthorizationCodes,
  mcpOauthRefreshTokens,
} from './schema/mcpOAuth';
import {
  SECURITY_ACTIVITY_RETENTION_SECONDS,
  securityActivities,
} from './schema/securityActivities';
import { senderAvatars } from './schema/senderAvatars';
import { sessions } from './schema/sessions';

import { API_KEY_USAGE_RETENTION_SECONDS, apiKeyUsageEvents } from './schema/apiKeyUsageEvents';
import {
  INFERENCE_USAGE_RETENTION_SECONDS,
  inferenceUsageEvents,
} from './schema/inferenceUsageEvents';

/**
 * How often `server.ts` sweeps every target below.
 *
 * One hour. The interval is chosen against the SHORTEST-lived thing the sweep
 * can affect, not the longest: the retentions here run from ninety days down to
 * zero seconds, and no reader's correctness depends on a row already being gone
 * (that is the class-(A) rule above), so the ninety-day entries are indifferent
 * to anything under a day.
 *
 * What is not indifferent is `auth_sessions` and `identity_link_requests`,
 * whose entries keep an hour of grace so a late poll is told "expired" rather than "unknown".
 * Shortening this interval is therefore not a free "sweep more promptly"; it
 * spends that grace.
 *
 * The batch ceiling (`@oxy.so/db/expiry`) bounds one run, not the backlog: a
 * table with more expired rows than the ceiling reports `truncated` and is
 * picked up next hour, which the caller logs rather than swallows.
 */
export const EXPIRY_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Every table whose rows expire. A table with an expiry column but no
 * entry here is never swept.
 */
export const EXPIRY_SWEEP_TARGETS: readonly ExpirySweepTarget[] = [
  {
    table: updateCheckCounts,
    column: updateCheckCounts.lastAt,
    retentionSeconds: UPDATE_CHECK_COUNT_RETENTION_SECONDS,
    reason:
      'Oxy Updates manifest checks per app, runtime, update and day: kept 90 days to follow a rollout to its end; a day still being counted is never this old.',
  },
  {
    table: firstPartyDelegationActivity,
    column: firstPartyDelegationActivity.lastAt,
    retentionSeconds: FIRST_PARTY_DELEGATION_ACTIVITY_RETENTION_SECONDS,
    reason:
      'What Oxy services did for a person (ADR 0066), kept 400 days so the person can look back over a year; a day still being counted is never this old.',
  },
  {
    table: firstPartyTasks,
    column: firstPartyTasks.expiresAt,
    retentionSeconds: FIRST_PARTY_TASK_RETENTION_SECONDS,
    reason:
      'Thirty days after expiry to inspect the original requester context. Derived execution authority cascades; capability audit events, idempotency receipts and product history are independent and remain. Every use checks expiry before the sweep.',
  },
  {
    table: firstPartyTasks,
    column: firstPartyTasks.revokedAt,
    retentionSeconds: FIRST_PARTY_TASK_RETENTION_SECONDS,
    reason:
      'Cancelled roots keep the same thirty-day inspection window, even when their original expiry is later. NULL live roots never match. Derived execution authority cascades without deleting audit events or product history.',
  },
  {
    table: authChallenges,
    column: authChallenges.expiresAt,
    retentionSeconds: 0,
    reason:
      'Housekeeping only — every read already filters `expires_at > now()`, ' +
      'so a challenge is unspendable the instant it expires.',
  },
  {
    table: appAffinitySeenEvents,
    column: appAffinitySeenEvents.createdAt,
    retentionSeconds: AFFINITY_EVENT_SEEN_TTL_SECONDS,
    reason:
      'Bounds the idempotency ledger. Deleting a marker reopens the dedup ' +
      'window for an event nobody is still retrying.',
  },
  {
    table: sessions,
    column: sessions.expiresAt,
    retentionSeconds: 0,
    reason:
      'Housekeeping only — every session lookup already filters ' +
      '`is_active` plus `expires_at > now()`, so an expired session is ' +
      'unusable the instant it expires rather than when the sweep runs.',
  },
  {
    table: authCodes,
    column: authCodes.expiresAt,
    retentionSeconds: 300,
    reason:
      'The 5-minute pad is DELIBERATE, not slack: the row outlives its own ' +
      'deadline so a replay of a just-expired code is still recognised as a ' +
      'replay (`used_at` is set) instead of answering "no such code". ' +
      'Lowering it to 0 converts a detected replay into an indistinguishable ' +
      'miss.',
  },
  {
    table: deviceJoinCodes,
    column: deviceJoinCodes.expiresAt,
    retentionSeconds: 300,
    reason:
      'Same pad as `auth_codes`: a just-expired bridge code is still ' +
      'recognised as a replay (`used_at` is set) rather than a miss. Every ' +
      'redemption filters `expires_at` itself.',
  },
  {
    table: mcpOauthAuthorizationCodes,
    column: mcpOauthAuthorizationCodes.expiresAt,
    retentionSeconds: 300,
    reason:
      'Five-minute replay-detection grace after the code deadline. Every exchange ' +
      'filters expiry and atomically marks the row used before issuing tokens.',
  },
  {
    table: mcpOauthAccountLinkIntents,
    column: mcpOauthAccountLinkIntents.expiresAt,
    retentionSeconds: 300,
    reason:
      'Five-minute replay-detection grace after the link deadline, matching the ' +
      'authorization codes: approval filters expiry and atomically stamps ' +
      '`used_at`, so a spent invitation is recognised as spent rather than as ' +
      'an unknown link.',
  },
  {
    table: mcpOauthAccessTokens,
    column: mcpOauthAccessTokens.expiresAt,
    retentionSeconds: 300,
    reason:
      'Housekeeping only. Signature, expiry, grant state and this live jti row are ' +
      'checked before an external MCP action is accepted.',
  },
  {
    table: mcpOauthRefreshTokens,
    column: mcpOauthRefreshTokens.expiresAt,
    retentionSeconds: 604800,
    reason:
      'A seven-day replay-detection window retains spent refresh-token family ' +
      'members after expiry while every refresh request checks the deadline itself.',
  },
  {
    table: authSessions,
    column: authSessions.expiresAt,
    retentionSeconds: 3600,
    reason:
      'Grace window — the request outlives its deadline for an hour so a late ' +
      'poll is told "expired" rather than "never existed". Every read filters ' +
      'expiry itself, so nothing depends on the sweep for correctness.',
  },
  {
    table: keychainEnrollments,
    column: keychainEnrollments.expiresAt,
    retentionSeconds: KEYCHAIN_ENROLLMENT_GRACE_SECONDS,
    reason:
      'Deadline plus grace: a keychain enrollment lives ten minutes, and every ' +
      'route that acts on one checks `expires_at` itself (an expired pending ' +
      'enrollment is answered 410). The day after lets the enrolling device read ' +
      'the outcome (approved, denied, expired) instead of a 404.',
  },
  {
    table: identityProofChallenges,
    column: identityProofChallenges.expiresAt,
    retentionSeconds: 0,
    reason:
      'Housekeeping only — the proof verifier burns `used_at` with an ' +
      '`expires_at > now()` predicate in the same UPDATE, so a challenge is ' +
      'unspendable at its deadline whether or not the sweep has run.',
  },
  {
    table: appAssertionChallenges,
    column: appAssertionChallenges.expiresAt,
    retentionSeconds: 0,
    reason:
      'Housekeeping only — the app assertion service burns `used_at` with an ' +
      '`expires_at > now()` predicate in the same UPDATE, so a challenge is ' +
      'unspendable at its deadline whether or not the sweep has run.',
  },
  {
    table: appAttestKeys,
    column: appAttestKeys.lastUsedAt,
    retentionSeconds: APP_ATTEST_KEY_RETENTION_SECONDS,
    reason:
      'Retention window on a key nobody has asserted with for 180 days. A swept ' +
      'key reads as unknown and the install attests a new one; nothing else ' +
      'depends on the sweep.',
  },
  {
    table: identityLinkRequests,
    column: identityLinkRequests.expiresAt,
    retentionSeconds: 3600,
    reason:
      'Storage reclamation ONLY, an hour after the deadline so a late poll is ' +
      'told "expired" rather than "unknown". Every read and transition in ' +
      '`services/identityLink.service.ts` filters on `expires_at` itself.',
  },
  {
    table: emailVerifications,
    column: emailVerifications.expiresAt,
    retentionSeconds: 3600,
    reason:
      'Storage reclamation ONLY, an hour after the deadline. Confirming a code ' +
      'and spending a ticket both filter `expires_at` in the same UPDATE, so an ' +
      'expired row is unspendable whether or not the sweep has run; the hour ' +
      'keeps the per-email send limit, which counts these rows, honest.',
  },
  {
    table: emailSignInRequests,
    column: emailSignInRequests.expiresAt,
    retentionSeconds: 300,
    reason:
      'Storage reclamation ONLY. Approving a link, confirming a code and ' +
      'collecting a session all filter `expires_at` in the same statement that ' +
      'spends the request, so an expired one is dead whether or not this runs.',
  },
  {
    table: signInSecondFactorChallenges,
    column: signInSecondFactorChallenges.expiresAt,
    retentionSeconds: 300,
    reason:
      'Storage reclamation ONLY. The one conditional UPDATE that passes a ' +
      'second-factor challenge filters `expires_at` and `used_at` itself.',
  },
  {
    table: linkedAccountOauthChallenges,
    column: linkedAccountOauthChallenges.expiresAt,
    retentionSeconds: 600,
    reason:
      'Storage reclamation ONLY, ten minutes after the deadline so a replayed ' +
      'callback is still recognised as spent rather than as an unknown state. ' +
      'The callback spends the row in one transaction filtering `used_at is null` ' +
      'and `expires_at > now()`, and wipes the PKCE verifier and provider state ' +
      'in the same UPDATE, so an expired challenge is unspendable whether or not ' +
      'the sweep has run.',
  },
  {
    table: domainVerifications,
    column: domainVerifications.expiresAt,
    retentionSeconds: 0,
    reason:
      'Housekeeping only — `identity.ts:439` compares `expires_at` against now ' +
      'and refuses a stale challenge, and a proven domain deletes its own row.',
  },
  {
    table: civicNonces,
    column: civicNonces.expiresAt,
    retentionSeconds: 600,
    reason:
      'SECURITY parameter, not housekeeping: the row IS the used-nonce record, ' +
      'so deleting it frees its hash for reuse. The 10-minute pad is how long ' +
      "a replay stays detectable past the nonce's own deadline.",
  },
  {
    table: securityActivities,
    column: securityActivities.occurredAt,
    retentionSeconds: SECURITY_ACTIVITY_RETENTION_SECONDS,
    reason:
      'Two-year audit retention measured from the EVENT, bounding growth ' +
      'while keeping enough history for the activity surface. No read filters ' +
      'on it — an old entry is stale, never unsafe.',
  },
  {
    table: senderAvatars,
    column: senderAvatars.expiresAt,
    retentionSeconds: 0,
    reason:
      'Bounds the avatar cache. Housekeeping ONLY because the port adds the ' +
      'read-side filter `senderAvatarIsFresh()`. Without ' +
      'that filter this entry would be the sole thing keeping a stale avatar ' +
      'off the screen, which is the class-(B) read this module warns about.',
  },
  {
    table: applicationCredentialAuditEvents,
    column: applicationCredentialAuditEvents.createdAt,
    retentionSeconds: CREDENTIAL_AUDIT_RETENTION_SECONDS,
    reason:
      'Two-year credential lifecycle retention, the same window ' +
      '`security_activities` keeps for the account trail. Nothing reads this ' +
      'table with an expiry predicate and nothing needs to — an old audit ' +
      'entry is stale, never unsafe — so the sweep is purely what bounds ' +
      'growth.',
  },
  {
    table: inferenceProviderConnectionAuditEvents,
    column: inferenceProviderConnectionAuditEvents.createdAt,
    retentionSeconds: PROVIDER_CONNECTION_AUDIT_RETENTION_SECONDS,
    reason:
      'Two-year BYOK connection retention, the same window the credential ' +
      'trail and `security_activities` keep. This sweep is NOT optional ' +
      'housekeeping: `used` events accrue for the life of every connection, ' +
      'bounded only by a per-instance cooldown, so without it the table grows ' +
      'without end. It is also why the immutability trigger on this table ' +
      'guards UPDATE and not DELETE — a DELETE guard would fail this sweep on ' +
      'every run rather than make the trail safer. See ' +
      '`schema/inferenceProviderConnectionImmutability.ts`.',
  },
  {
    table: apiKeyUsageEvents,
    column: apiKeyUsageEvents.createdAt,
    retentionSeconds: API_KEY_USAGE_RETENTION_SECONDS,
    reason:
      'Ninety days of request telemetry. The ' +
      'two readers already bound their own window (`timestamp: { $gte: since }`, ' +
      '`routes/credits.ts:59` and `routes/applications.ts:961`), so the sweep ' +
      'is housekeeping and no reported figure depends on it running.',
  },
  {
    table: inferenceUsageEvents,
    column: inferenceUsageEvents.createdAt,
    retentionSeconds: INFERENCE_USAGE_RETENTION_SECONDS,
    reason:
      'Ninety days of inference telemetry, the same window `api_key_usage_events` ' +
      'has. Detail only: `inference_usage_daily_rollups` is NOT swept, so usage ' +
      'history outlives the per-request rows it was built from. The financial ' +
      'tables — `usage_receipts`, `usage_refunds`, `usage_reservations`, ' +
      '`billing_ledger_entries`, `billing_ledger_postings` — must NEVER appear ' +
      'in this registry: a receipt swept on a telemetry schedule is a destroyed ' +
      'financial record, and it would be silent. ' +
      '`db/__tests__/inferenceLedgerRetention.test.ts` fails if one is added.',
  },
  {
    table: accountEvents,
    column: accountEvents.createdAt,
    retentionSeconds: ACCOUNT_EVENT_RETENTION_SECONDS,
    reason:
      'Thirty days of account-deletion and profile-update announcements to ' +
      'relying parties, far past the push retry window, so a party ' +
      'reconciling from the pull feed cannot miss one. After that the ' +
      'account id itself is dropped; deliveries cascade with their event.',
  },
  {
    table: storageObjectDeletions,
    column: storageObjectDeletions.completedAt,
    retentionSeconds: STORAGE_OBJECT_DELETION_RETENTION_SECONDS,
    reason:
      "Thirty days of proof that a deleted account's stored uploads were " +
      'removed, keyed on COMPLETION: an unfinished row has a NULL ' +
      '`completed_at`, which no range predicate matches, so a deletion still ' +
      'retrying is never swept away with its keys.',
  },
  {
    table: accountInvitations,
    column: accountInvitations.expiresAt,
    retentionSeconds: 30 * 86400,
    reason: 'Thirty days to manage expired invitations; acceptance always checks expiry itself.',
  },
  {
    table: fileReferenceReconciliations,
    column: fileReferenceReconciliations.expiresAt,
    retentionSeconds: FILE_REFERENCE_RECONCILIATION_RETENTION_SECONDS,
    reason:
      'Housekeeping only — every read of a reconciliation session filters ' +
      '`expires_at > now()` itself. The day of grace answers a late page ' +
      '"expired" rather than "unknown". Its items are already gone: the ' +
      'large-upload worker deletes them in bounded batches once the session ' +
      'ends (`sweepEndedReconciliations`), so the CASCADE deletes nothing.',
  },
  {
    table: fileEventDeliveries,
    column: fileEventDeliveries.createdAt,
    retentionSeconds: FILE_EVENT_DELIVERY_RETENTION_SECONDS,
    reason:
      'Thirty days of file events to applications (ADR 0043 D9), far past the ' +
      'three-and-a-half-day retry window: a delivered or dead-lettered event ' +
      'stays inspectable for support, then goes. Nothing reads an old row.',
  },
  {
    table: applicationInvitationEmails,
    column: applicationInvitationEmails.createdAt,
    retentionSeconds: APP_INVITATION_EMAIL_RETENTION_SECONDS,
    reason:
      'Thirty days of invitation emails applications had Oxy send: past every ' +
      'rate-limit window and the five-hour retry ladder, so the ledger and the ' +
      'idempotency claim still hold while anything depends on them. The row holds ' +
      'an address that may belong to nobody with an Oxy account, so it goes then.',
  },
  {
    table: fileUploadSessions,
    column: fileUploadSessions.finishedAt,
    retentionSeconds: FILE_UPLOAD_SESSION_RETENTION_SECONDS,
    reason:
      'A large upload that finished — a file, a failure or an abort (ADR 0043 ' +
      'stage 4b) — stays readable by its uploader for a week, so a client that ' +
      'lost the answer still learns the outcome, then goes. An open session has ' +
      'no `finished_at` and is never swept here: the upload worker aborts it.',
  },
  {
    table: fileIngests,
    column: fileIngests.finishedAt,
    retentionSeconds: FILE_INGEST_RETENTION_SECONDS,
    reason:
      'A large import or a recording target that finished — a file, a failure or an ' +
      'abort (ADR 0043 stage 4c) — stays readable by its creator for a week, so a ' +
      'client that lost the answer still learns the outcome, then goes. An open ingest ' +
      'has no `finished_at` and is never swept here: the ingest worker aborts it.',
  },
  {
    table: filePlaySessions,
    column: filePlaySessions.expiresAt,
    retentionSeconds: PLAY_SESSION_RETENTION_SECONDS,
    reason:
      'A play session (ADR 0043 stage 4c) is dead at `expires_at` — every serving ' +
      'request checks it — and is kept a day longer so the application reading it ' +
      'learns "expired" rather than "unknown". Housekeeping only.',
  },
  {
    table: contentClaimClaimants,
    column: contentClaimClaimants.expiresAt,
    retentionSeconds: 0,
    reason:
      "A content claimant's identity and statement (ADR 0043 D10), set to expire " +
      'three years after the claim closes (`CONTENT_CLAIMANT_RETENTION_SECONDS`); ' +
      'NULL — kept — while the claim is open. Housekeeping only: every read ' +
      'treats a row past `expires_at` as erased. The claim keeps its trail.',
  },
  {
    table: contentClaimCounterNotices,
    column: contentClaimCounterNotices.expiresAt,
    retentionSeconds: 0,
    reason:
      "An owner's counter-notice — their identity, contact details and " +
      "statement (ADR 0043 D10) — on the claimant statement's clock: set to " +
      'expire three years after the claim closes, NULL — kept — while it is ' +
      'open. Housekeeping only: every read treats a row past `expires_at` as ' +
      'erased; its emails go with it (CASCADE).',
  },
  {
    table: contentClaimSuitNotices,
    column: contentClaimSuitNotices.expiresAt,
    retentionSeconds: 0,
    reason:
      "A claimant's proof of suit (court, case number, signature; 17 U.S.C. § 512(g)(2)(C)) on the " +
      "counter-notice's clock: set to expire three years after the claim closes, NULL — kept — " +
      'while it is open.',
  },
  {
    table: contentClaimNotifications,
    column: contentClaimNotifications.createdAt,
    retentionSeconds: CONTENT_CLAIM_NOTIFICATION_RETENTION_SECONDS,
    reason:
      'Ninety days of claim emails, far past the day-and-a-half retry window: ' +
      'a sent or dead-lettered email stays inspectable for support, then goes. ' +
      'The rows hold no address and no content.',
  },
  {
    table: moderationMailOutbox,
    column: moderationMailOutbox.createdAt,
    retentionSeconds: MODERATION_MAIL_RETENTION_SECONDS,
    reason:
      'Ninety days of moderation emails (statements of reasons, authority-order ' +
      'acknowledgements, DMCA replies), far past the day-and-a-half retry window: a sent ' +
      'or dead-lettered email stays inspectable for support, then goes. The legal record ' +
      'is `statements_of_reasons` / `authority_orders`, which this sweep never touches.',
  },
  {
    table: fileLifecycleSweeps,
    column: fileLifecycleSweeps.createdAt,
    retentionSeconds: FILE_LIFECYCLE_SWEEP_RETENTION_SECONDS,
    reason:
      'Ninety days of lifecycle-sweep reports, the record an operator reviews ' +
      'before and after switching the sweep to enforce. The schedule reads only ' +
      'the newest few rows.',
  },
];

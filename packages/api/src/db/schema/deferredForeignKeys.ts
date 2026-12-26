import { managedApplicationDeployments } from './managedApplicationDeployments';
import {
  supervisionPurchaseApprovals,
  supervisionAudit,
  supervisionPurchaseLines,
} from './supervision';
import { organizationExternalIds, organizationDirectoryAudit } from './organizationProfiles';
import {
  billingCreditInvoices,
  billingCreditGrants,
  billingCreditSpends,
  billingCreditRefundObservations,
} from './billingCreditGrants';
import { oneCreditOperations } from './oneCredits';
import { accessSubscriptionSources } from './productAccess';
import { accessProviderPeriods, accessProviderEvents } from './productProviderEvidence';
import { accessProviderRefunds } from './productProviderRefunds';
import { personalPlanCheckoutIntents } from './personalPlanCheckoutIntents';
import { mentionPlusWithdrawals } from './mentionPlusWithdrawals';
import { mentionBoostCheckoutIntents } from './mentionBoostCheckoutIntents';
import { mentionBoostCreditReceipts } from './mentionBoostCredits';
import { mentionBoostWithdrawals } from './mentionBoostWithdrawals';
import { creditPackCheckoutIntents } from './creditPackCheckoutIntents';
import { storageByteReservations } from './storageByteReservations';
import { contentClaimEvents, contentClaimTargets } from './contentClaims';
import {
  authorityOrderEvents,
  authorityOrderTargets,
  authorityOrders,
  fileGeoRestrictions,
} from './authorityOrders';
import { moderationJuryCases } from './moderationJuryCases';
import { moderationDirectives } from './moderationDirectives';
import { moderationMailOutbox } from './moderationMailOutbox';
import { statementsOfReasons } from './statementsOfReasons';
import { emailSignInRequests } from './emailSignInRequests';
import { signInSecondFactorChallenges } from './signInChallenges';
import { externalIdentities, externalIdentityClaims } from './externalIdentities';
import {
  externalIdentityInstagramPins,
  externalIdentityMetaProofs,
} from './externalIdentityMetaProofs';
/**
 * Foreign Keys This Schema Cannot Declare Yet
 *
 * The migration is landing table by table, so a table can arrive before its
 * parent does — `push_tokens.application_id` points at `applications`, which no
 * module in this schema defines yet. Drizzle cannot express a forward reference,
 * so the column ships without its constraint.
 *
 * "Add the FK when `users` lands" written in a comment is a convention nothing
 * checks, and those get violated. So it is written HERE as data, and
 * `__tests__/foreignKeys.test.ts` turns it into a gate: the moment the parent
 * table appears in the schema barrel, the test fails and names the exact column
 * whose constraint is now missing. The ledger deletes itself as the port
 * completes — an empty `DEFERRED_FOREIGN_KEYS` is the finish line.
 *
 * `ID_COLUMNS_WITHOUT_FOREIGN_KEY` is the separate, PERMANENT list: `*_id`
 * columns that will never carry a constraint, each with the reason. Between the
 * two lists plus the real constraints, every id-shaped column in the schema is
 * classified — which is what lets `foreignKeys.test.ts` fail on a NEW one
 * nobody decided about.
 *
 * Both lists are this schema's own DATA — they name this schema's tables and
 * columns, so they have no home in `@oxy.so/db`. The `DeferredForeignKey` shape
 * itself is no longer declared here, though: it is identical to
 * `@oxy.so/db/assert`'s own export of the same name (the gate that walks this
 * list, `findIdColumnViolations`, now lives there too), so this file imports
 * the type rather than keeping a second copy that could drift from it.
 */

import { aidDecisions } from './aidDecisions';
import { aidReviews } from './aidReviews';
import { appAssertionChallenges } from './appAssertionChallenges';
import { applicationRecognition } from './applicationRecognition';
import { accountEvents } from './accountEvents';
import { storageObjectDeletions } from './storageObjectDeletions';
import { identityLinkRequests } from './identityLinkRequests';
import { mastodonAppRegistrations } from './userLinkedAccounts';
import { federatedAccountMoves } from './federatedAccountMoves';
import { inferenceCatalogueBlocklist } from './inferenceCatalogueSync';
import type { PgColumn, PgTable } from '@oxy.so/db/drizzle/pg-core';
import type { DeferredForeignKey } from '@oxy.so/db/assert';
import { appAffinitySeenEvents } from './appAffinitySeenEvents';
import { appEndorsementEdges } from './appEndorsementEdges';
import { appUpdates } from './appUpdates';
import { updateCheckCounts } from './updateCheckCounts';
import { githubTrustedPublishers } from './githubTrustedPublishers';
import { authCodes } from './authCodes';
import { authSessions } from './authSessions';
import { billingStripeEvents } from './billingStripeEvents';
import { billingSubscriptions } from './billingSubscriptions';
import { billingTransactions } from './billingTransactions';
import { capabilityExecutionAuthorizations, firstPartyTasks } from './agency';
import { followEvents } from './followEvents';
import { bookmarks } from './bookmarks';
import { conductStrikes } from './conductStrikes';
import { deviceAccountContexts } from './deviceAccountContexts';
import { devicePrincipalBackfillConflicts } from './devicePrincipalBackfillConflicts';
import { devicePrincipals } from './devicePrincipals';
import { deviceSessionAccounts } from './deviceSessionAccounts';
import { deviceSessions } from './deviceSessions';
import { emailOutbox } from './emailOutbox';
import { federationKeyPairs } from './federationKeyPairs';
import { fileReferenceReconciliationItems } from './fileReferenceReconciliations';
import { fileReferences } from './fileReferences';
import { fileEventDeliveries } from './fileEventDeliveries';
import { fileIngests } from './fileIngests';
import { fileUploadSessions } from './fileUploadSessions';
import { identityBindings } from './identityBindings';
import { inferenceDeployments } from './inferenceDeployments';
import {
  inferenceDeploymentRoutingScoreEvents,
  inferenceDeploymentRoutingScores,
} from './inferenceDeploymentRoutingScores';
import { inferenceModelReleaseSignatures } from './inferenceModelReleaseSignatures';
import { inferenceModelReleases } from './inferenceModelReleases';
import { inferenceModels } from './inferenceModels';
import { inferenceProviderConnectionAuditEvents } from './inferenceProviderConnectionAuditEvents';
import { inferenceProviderCredentialValidations } from './inferenceProviderCredentialValidations';
import { inferenceRouteSwitchEvents } from './inferenceRouteSwitchEvents';
import { inferenceUsageEvents } from './inferenceUsageEvents';
import { messageAttachments } from './messageAttachments';
import { messages } from './messages';
import { mcpOauthClients } from './mcpOAuth';
import { moderationEffects } from './moderationEffects';
import { notifications } from './notifications';
import { normalizedAppEventOutbox } from './normalizedAppEventOutbox';
import { pushTokens } from './pushTokens';
import { ethosTransactions } from './ethosTransactions';
import { securityActivities } from './securityActivities';
import { sessions } from './sessions';
import { signedRecords } from './signedRecords';
import { transactions } from './transactions';
import { transparencyCheckpointSnapshotEntries } from './transparencyCheckpoints';
import { usageReceipts } from './usageReceipts';
import { usageRefunds } from './usageRefunds';
import { usageReservations } from './usageReservations';
import { inferenceMeteredUsage } from './inferenceMeteredUsage';
import { kaanaGrantAdmittedLines, kaanaGrants } from './kaanaGrants';
import { inferenceProviderCostAttempts } from './inferenceProviderCostAttempts';
import { keychainEnrollments, keychainItems, keychainMembers } from './keychain';
import { userCredits } from './userCredits';
import { userLinkMetadata } from './userLinkMetadata';
import { userLocations } from './userLocations';
import { users } from './users';
import { validationRequests } from './validationRequests';

/** An id-shaped column that will never carry a foreign key. */
export interface IdColumnWithoutForeignKey {
  readonly table: PgTable;
  readonly column: PgColumn;
  readonly reason: string;
}

/**
 * `users` landed, so every entry that owed it a constraint has been converted to
 * a real `.references()` and deleted from this list — `blocks.user_id`,
 * `blocks.blocked_id`, `bookmarks.user_id`, `push_tokens.user_id`,
 * and `labels.user_id`. What remains is owed to
 * `applications`, which has not landed yet.
 */

export const DEFERRED_FOREIGN_KEYS: readonly DeferredForeignKey[] = [];

/**
 * Why four `price_version_id` columns carry no foreign key since migration 0161.
 * Kaana ADR 0002, amendment 2026-10-15: the model catalogue and its list prices
 * are Kaana's, so a grant for `kaana.ai/v1` is rated at a list identified by
 * KAANA's `priceVersionId`, which no Oxy table resolves. The column is a label;
 * what the charge was computed from is copied next to it
 * (`usage_receipt_unit_prices`, `kaana_grant_line_unit_prices`).
 */
const PRICE_VERSION_LABEL_REASON =
  'Kaana’s `priceVersionId` for a grant of `kaana.ai/v1` (declared catalogue, contract set ' +
  '4.3.0), or an Oxy `price_versions.id` for the old edge. A label, not a key: Oxy owns no ' +
  'table that resolves Kaana’s; the entries charged are copied beside it.';

export const ID_COLUMNS_WITHOUT_FOREIGN_KEY: readonly IdColumnWithoutForeignKey[] = [
  {
    table: updateCheckCounts,
    column: updateCheckCounts.updateId,
    reason:
      'The update a device says it runs (`expo-current-update-id`), counted as it was sent: an embedded update has no `app_updates` row, and a count must outlive a deleted update. `unknown` when absent or not a UUID.',
  },
  {
    table: aidReviews,
    column: aidReviews.remoteReviewId,
    reason:
      'CrowdSource’s id of the aid review case (ADR 0072): another service’s row, in another database.',
  },
  {
    table: aidDecisions,
    column: aidDecisions.signedByAccountId,
    reason:
      'The Oxy staff person who signed an aid decision (ADR 0071 D2). The signature is part of the record and outlives the staff account: a cascade would drop the decision, `set null` would leave a denial unsigned.',
  },
  {
    table: keychainMembers,
    column: keychainMembers.memberId,
    reason:
      'The uuid a device chose for itself in the Oxy Keychain roster (ADR 0063 D3), half of this table’s own primary key with `vault_id`; it names this row, not another.',
  },
  {
    table: keychainItems,
    column: keychainItems.itemId,
    reason:
      'The uuid a device chose for an Oxy Keychain item, repeated inside its ciphertext (ADR 0063 D7), half of this table’s own primary key with `vault_id`; it names this row, not another.',
  },
  {
    table: keychainEnrollments,
    column: keychainEnrollments.approverMemberId,
    reason:
      'The roster member id (`keychain_members.member_id`) of the device approving the enrollment, within the same vault. Members are never deleted while their vault exists (removal sets `removed_seq`), and the enrollment cascades with the vault, so the reference cannot dangle; the route checks it is the caller’s live member on every use.',
  },
  {
    table: githubTrustedPublishers,
    column: githubTrustedPublishers.repositoryId,
    reason:
      'GitHub’s numeric repository id (ADR 0057), an identifier in GitHub’s namespace that is never reused; compared against the `repository_id` claim of a GitHub Actions OIDC token, not an Oxy row.',
  },
  {
    table: managedApplicationDeployments,
    column: managedApplicationDeployments.publicClientId,
    reason:
      'Immutable public client identifier issued when the managed deployment was registered. ' +
      'It must survive credential rotation or deletion so registration retries detect drift ' +
      'and cannot recreate revoked access. The application_id foreign key anchors ownership; ' +
      'the registrar checks the live application credential before accepting every retry.',
  },
  {
    table: applicationRecognition,
    column: applicationRecognition.iosTeamId,
    reason:
      'An Apple Developer team id (ADR 0045), an identifier in Apple’s namespace, not an Oxy row.',
  },
  {
    table: applicationRecognition,
    column: applicationRecognition.iosBundleId,
    reason: 'An Apple bundle id (ADR 0045), an identifier in Apple’s namespace, not an Oxy row.',
  },
  {
    table: appAssertionChallenges,
    column: appAssertionChallenges.sessionId,
    reason:
      'The `sessions.session_id` a two-minute app-assertion challenge may be spent in (ADR 0045). ' +
      'The burn matches it against the caller’s verified session, so a challenge for a session ' +
      'that ended is unspendable; the expiry sweep reclaims the row. A constraint would add a ' +
      'cascade from the session sweep for nothing.',
  },
  {
    table: supervisionPurchaseLines,
    column: supervisionPurchaseLines.merchantAccountId,
    reason:
      'Immutable authorization evidence names the merchant at approval time; its later erasure does not rewrite an outstanding exact payment instruction. This is not a live account permission.',
  },
  {
    table: supervisionPurchaseApprovals,
    column: supervisionPurchaseApprovals.operationId,
    reason:
      'Immutable application checkout operation identifier, scoped by application; the order lives in the merchant product.',
  },
  {
    table: supervisionPurchaseApprovals,
    column: supervisionPurchaseApprovals.resourceId,
    reason:
      'Application checkout resource identifier, not an Oxy account; immutable approved effect.',
  },
  {
    table: supervisionAudit,
    column: supervisionAudit.resourceId,
    reason:
      'Historical supervision resource attribution; may reference invitations or purchase approvals of distinct tables.',
  },
  {
    table: supervisionAudit,
    column: supervisionAudit.relatedAccountId,
    reason:
      'Historical guardian/contact attribution, not current authority; retained in the child-owned audit if that related account is erased.',
  },

  {
    table: organizationExternalIds,
    column: organizationExternalIds.externalId,
    reason:
      'Source-system identifier scoped by namespace; the referenced row belongs to the importing product, not Oxy.',
  },
  ...(['accountId', 'actorUserId', 'actorApplicationId', 'relatedAccountId'] as const).map(
    (key) => ({
      table: organizationDirectoryAudit,
      column: organizationDirectoryAudit[key],
      reason:
        'Immutable directory decision attribution retained when its actor, source or target identity is deleted; not a live authorization reference. Evidence is staff-only.',
    }),
  ),

  {
    table: firstPartyTasks,
    column: firstPartyTasks.requesterSessionId,
    reason:
      'Historical original requester proof. Durable goals and schedules outlive session cleanup; immediate request roots revalidate the exact live session and binding digest.',
  },
  {
    table: firstPartyTasks,
    column: firstPartyTasks.originId,
    reason:
      'Originating request, goal or schedule identifier belongs to the coordinator product, scoped by coordinator application and origin kind, not to an Oxy table.',
  },
  {
    table: capabilityExecutionAuthorizations,
    column: capabilityExecutionAuthorizations.requesterSessionId,
    reason:
      'Historical foreground approval handle. Session expiry cleanup must not cascade authorization/audit history; issuance and introspection require its live existence and exact binding digest.',
  },
  {
    table: billingCreditInvoices,
    column: billingCreditInvoices.invoiceId,
    reason:
      'Opaque provider invoice, keyed by verified processor account/mode/environment binding; no local provider invoice table.',
  },
  {
    table: billingCreditGrants,
    column: billingCreditGrants.subscriptionId,
    reason:
      'Opaque subscription identity owned by the bound provider, not the local subscription mirror primary key.',
  },
  {
    table: billingCreditGrants,
    column: billingCreditGrants.promotionId,
    reason: 'Explicit versioned promotion registry identifier, not a database identity.',
  },
  {
    table: billingCreditGrants,
    column: billingCreditGrants.oncePerAccountPromotionId,
    reason: 'Same versioned registry identifier used solely to enforce once-per-account policy.',
  },
  {
    table: billingCreditSpends,
    column: billingCreditSpends.operationId,
    reason:
      'Stable internal deduction intent supplied by an authorized backend caller, not a database row.',
  },
  {
    table: oneCreditOperations,
    column: oneCreditOperations.operationId,
    reason:
      'Caller-supplied idempotency key. Together with the account and funding lane, it identifies this operation row.',
  },
  {
    table: billingCreditRefundObservations,
    column: billingCreditRefundObservations.eventId,
    reason: 'Opaque provider delivery ID scoped to its verified processor binding.',
  },
  {
    table: billingCreditRefundObservations,
    column: billingCreditRefundObservations.chargeId,
    reason: 'Opaque provider charge identity verified against the associated invoice payment.',
  },
  {
    table: billingTransactions,
    column: billingTransactions.promotionId,
    reason: 'Versioned promotion registry provenance, not a local record identifier.',
  },
  {
    table: accessSubscriptionSources,
    column: accessSubscriptionSources.providerSubscriptionId,
    reason:
      'Opaque subscription ID owned by Stripe or Peable; no local provider-subscription table exists.',
  },
  {
    table: accessProviderPeriods,
    column: accessProviderPeriods.invoiceId,
    reason:
      'Opaque invoice identity owned by the explicitly bound provider/account/mode/environment; not a local billing invoice ID.',
  },
  {
    table: accessProviderPeriods,
    column: accessProviderPeriods.lineId,
    reason:
      'Opaque recurring invoice line owned by the provider, combined with its invoice and provider binding; no local provider-line table exists.',
  },
  {
    table: accessProviderPeriods,
    column: accessProviderPeriods.priceId,
    reason:
      'Explicit opaque provider price in the normalized immutable paid-line evidence; not a local catalogue row.',
  },
  {
    table: accessProviderRefunds,
    column: accessProviderRefunds.invoiceId,
    reason:
      'Opaque Peable invoice owned by the bound provider/account/mode/environment; no local provider invoice table.',
  },
  {
    table: accessProviderRefunds,
    column: accessProviderRefunds.lineId,
    reason:
      'Opaque Peable invoice line, unique only with its invoice and provider binding; no local provider-line table.',
  },
  {
    table: accessProviderRefunds,
    column: accessProviderRefunds.priceId,
    reason: 'Opaque provider price observed on the refunded line; not a local catalogue row.',
  },
  {
    table: accessProviderRefunds,
    column: accessProviderRefunds.paymentIntentId,
    reason:
      'Opaque Peable payment intent identity of the refunded charge; no local payment-intent table.',
  },
  {
    table: accessProviderRefunds,
    column: accessProviderRefunds.chargeId,
    reason:
      'Opaque Peable charge identity verified against the refunded invoice payment; no local charge table.',
  },
  {
    table: accessProviderRefunds,
    column: accessProviderRefunds.providerSubscriptionId,
    reason:
      'Opaque Peable subscription identity, not the local access_subscription_sources primary key.',
  },
  {
    table: accessProviderRefunds,
    column: accessProviderRefunds.sourceId,
    reason:
      'Deterministic ID of the source the refunded line WOULD activate. A full refund may precede activation and must fence it, so the row cannot reference a source that does not exist yet.',
  },
  {
    table: accessProviderRefunds,
    column: accessProviderRefunds.segmentId,
    reason:
      'Deterministic ID of the paid segment the refund fences. Recorded before activation, so recordProductAccessPeriod refuses to create that segment later; an FK would forbid the fence.',
  },
  {
    table: personalPlanCheckoutIntents,
    column: personalPlanCheckoutIntents.priceId,
    reason:
      'Opaque provider price frozen at reservation; the approved price columns keep it after the catalogue changes. Not a local catalogue row.',
  },
  {
    table: personalPlanCheckoutIntents,
    column: personalPlanCheckoutIntents.initialInvoiceId,
    reason:
      'Opaque Peable initial invoice authority identity, frozen for checkout reconciliation; no local provider invoice table.',
  },
  {
    table: personalPlanCheckoutIntents,
    column: personalPlanCheckoutIntents.providerSessionId,
    reason:
      'Opaque Peable checkout session identity used for terminal observation replay; no local provider-session table.',
  },
  {
    table: mentionPlusWithdrawals,
    column: mentionPlusWithdrawals.invoiceId,
    reason:
      'Opaque Peable invoice verified against the initial provider payment for the owned subscription source; no local provider invoice table.',
  },
  {
    table: mentionPlusWithdrawals,
    column: mentionPlusWithdrawals.refundId,
    reason:
      'Opaque Peable refund verified against the original payment and withdrawal reference; no local provider refund table.',
  },
  {
    table: mentionBoostCheckoutIntents,
    column: mentionBoostCheckoutIntents.postId,
    reason:
      'Mention owns the post in its own database. The checkout freezes its ID for settlement.',
  },
  {
    table: mentionBoostCheckoutIntents,
    column: mentionBoostCheckoutIntents.merchantId,
    reason: 'Peable merchant identity frozen at checkout. The merchant row lives in Peable.',
  },
  {
    table: mentionBoostCheckoutIntents,
    column: mentionBoostCheckoutIntents.applicationId,
    reason:
      'Frozen Peable merchant ownership evidence, checked against the provider readback. The evidence must survive retirement of the Oxy registration.',
  },
  {
    table: mentionBoostCheckoutIntents,
    column: mentionBoostCheckoutIntents.customerId,
    reason:
      'Peable customer identity used to bind settlement to the payer. The customer row lives in Peable.',
  },
  {
    table: mentionBoostCheckoutIntents,
    column: mentionBoostCheckoutIntents.providerSessionId,
    reason:
      'Peable checkout session identity used for recovery and settlement. The session row lives in Peable.',
  },
  {
    table: mentionBoostCreditReceipts,
    column: mentionBoostCreditReceipts.requestedPeriodId,
    reason:
      "The caller's own echo of the grant it read, kept to detect a replay with a different period. A stale or unknown value is a refusal, never a reference.",
  },
  {
    table: mentionBoostWithdrawals,
    column: mentionBoostWithdrawals.withdrawalId,
    reason: 'Mention owns the withdrawal declaration and supplies its durable retry identity.',
  },
  {
    table: mentionBoostWithdrawals,
    column: mentionBoostWithdrawals.refundId,
    reason:
      'Peable refund or tax reversal identity verified against the original payment. The evidence row lives in Peable.',
  },
  {
    table: creditPackCheckoutIntents,
    column: creditPackCheckoutIntents.productId,
    reason:
      'Billing catalogue product id. The order is history that must survive a catalogue change.',
  },
  {
    table: creditPackCheckoutIntents,
    column: creditPackCheckoutIntents.packId,
    reason: 'Billing catalogue pack id, frozen with its version, credits and price.',
  },
  {
    table: creditPackCheckoutIntents,
    column: creditPackCheckoutIntents.merchantId,
    reason: 'Peable merchant identity frozen at checkout. The merchant row lives in Peable.',
  },
  {
    table: creditPackCheckoutIntents,
    column: creditPackCheckoutIntents.applicationId,
    reason:
      'Frozen Peable merchant ownership evidence, checked against the provider readback. The evidence must survive retirement of the Oxy registration.',
  },
  {
    table: creditPackCheckoutIntents,
    column: creditPackCheckoutIntents.customerId,
    reason:
      'Peable customer identity used to bind settlement to the payer. The customer row lives in Peable.',
  },
  {
    table: creditPackCheckoutIntents,
    column: creditPackCheckoutIntents.providerSessionId,
    reason:
      'Peable checkout session identity used for recovery and settlement. The session row lives in Peable.',
  },
  {
    table: creditPackCheckoutIntents,
    column: creditPackCheckoutIntents.refundId,
    reason: 'Peable refund identity verified against the original payment.',
  },
  {
    table: storageByteReservations,
    column: storageByteReservations.accountId,
    reason:
      'Durable byte claim that must outlive the owning account: deleting the users row must not drop the claim before its storage objects are cleaned up and the quota hold released.',
  },
  {
    table: accessProviderEvents,
    column: accessProviderEvents.eventId,
    reason:
      'Opaque provider delivery ID, deduplicated only within provider/account/mode/environment; no local provider-event table exists.',
  },
  {
    table: accountEvents,
    column: accountEvents.userId,
    reason:
      'The DELETED account the event announces. Its `users` row is gone (or archived) by the time relying parties read this, which is the point of the event; a foreign key could only CASCADE the announcement away with the account or RESTRICT the deletion. Swept after `ACCOUNT_EVENT_RETENTION_SECONDS`.',
  },
  {
    table: storageObjectDeletions,
    column: storageObjectDeletions.accountId,
    reason:
      'The DELETED account whose uploads are owed a storage delete. On a hard delete its `users` row is gone before the worker runs; a foreign key could only CASCADE the to-do list away with the account or RESTRICT the deletion. Completed rows are swept after `STORAGE_OBJECT_DELETION_RETENTION_SECONDS`.',
  },
  {
    table: inferenceCatalogueBlocklist,
    column: inferenceCatalogueBlocklist.modelId,
    reason:
      'A model LINE, `<publisher>/<model>`, not a row id — same kind of value as `inference_route_switch_events.requested_model_id`. A block must be able to name a line before the sync has ever written it, and survive the line being retired; `inference_models.model_id` is GENERATED and carries no unique constraint to target. Grammar is enforced by `MODEL_ID_CHECK_PATTERN`.',
  },
  {
    table: federatedAccountMoves,
    column: federatedAccountMoves.activityId,
    reason:
      'The ActivityPub `id` of a remote Move activity (an IRI on the moving server), kept as the idempotency key; not an Oxy row reference.',
  },
  {
    table: mastodonAppRegistrations,
    column: mastodonAppRegistrations.clientId,
    reason:
      "Oxy's OAuth `client_id` AT A REMOTE Mastodon-API instance, issued by that instance's `POST /api/v1/apps`; a foreign system's identifier, not an Oxy row reference.",
  },
  {
    table: identityLinkRequests,
    column: identityLinkRequests.linkId,
    reason:
      'Random 128-bit capability minted by the Commons link relay itself and carried in the QR; the public handle of this row, not a reference to any other row.',
  },
  {
    table: externalIdentityMetaProofs,
    column: externalIdentityMetaProofs.instagramGraphId,
    reason:
      'Instagram first-party profile graph-ID namespace, retained with source hashes and parser provenance; distinct from Instagram pk, Threads web pk and ActivityPub actor URI, not an Oxy row reference.',
  },
  {
    table: externalIdentityInstagramPins,
    column: externalIdentityInstagramPins.instagramGraphId,
    reason:
      'Instagram first-party profile graph-ID observed with the immutable Instagram pk and source document provenance; an upstream owner identifier, not an Oxy row reference.',
  },
  {
    table: externalIdentities,
    column: externalIdentities.stableId,
    reason: 'Source-network immutable subject, not an Oxy row id.',
  },
  {
    table: externalIdentityClaims,
    column: externalIdentityClaims.sourceStableId,
    reason: 'Verified source-network subject snapshot; retained as claim evidence.',
  },
  {
    table: externalIdentityClaims,
    column: externalIdentityClaims.targetStableId,
    reason: 'Verified counterpart source-network subject snapshot; retained as claim evidence.',
  },

  {
    table: normalizedAppEventOutbox,
    column: normalizedAppEventOutbox.eventId,
    reason:
      'The normalized event own public identity and consumer deduplication key, ' +
      'not a reference to another database row.',
  },
  {
    table: normalizedAppEventOutbox,
    column: normalizedAppEventOutbox.appId,
    reason:
      'The stable semantic app id from the capability catalog. It crosses service ' +
      'boundaries and is deliberately not an Oxy applications-table primary key.',
  },
  {
    table: capabilityExecutionAuthorizations,
    column: capabilityExecutionAuthorizations.runId,
    reason:
      "The Alia runtime's run identifier. Runs live in Alia's database; Oxy " +
      'stores the value only to bind authority and audit across service boundaries.',
  },
  {
    table: capabilityExecutionAuthorizations,
    column: capabilityExecutionAuthorizations.stepId,
    reason:
      "The Alia runtime's optional step identifier. The step belongs to Alia's " +
      'execution graph and has no row in the Oxy database to reference.',
  },
  {
    table: capabilityExecutionAuthorizations,
    column: capabilityExecutionAuthorizations.automationId,
    reason:
      "The Alia runtime's automation identifier. Automation definitions remain " +
      'owned by Alia; Oxy keeps this opaque correlation value for revocation and audit.',
  },
  {
    table: mcpOauthClients,
    column: mcpOauthClients.clientId,
    reason:
      "This client's own RFC 7591 public identifier. It is a natural handle " +
      'minted by Oxy, not a reference to another database row.',
  },
  {
    table: followEvents,
    column: followEvents.relationshipId,
    reason:
      'The outbox has to OUTLIVE what it describes. `follow.removed` is an event about a ' +
      'relationship that no longer exists, so a foreign key would delete the record of the ' +
      'removal at the exact moment a consumer — federation teardown, a notification ' +
      'projection — needs to read it. The id is kept as a plain column deliberately.',
  },
  {
    table: followEvents,
    column: followEvents.eventId,
    reason:
      'Not a reference at all despite the name: it is this event\u2019s OWN public, ' +
      'deterministic identity, which consumers dedupe redeliveries on. There is nothing ' +
      'for it to point at.',
  },
  {
    table: bookmarks,
    column: bookmarks.postId,
    reason:
      "`Post` is Mention's model in Mention's database. There is no local " +
      'table to reference, and the relation is enforced by neither store today.',
  },
  {
    table: pushTokens,
    column: pushTokens.deviceId,
    reason:
      'A central DEVICE id (the `DeviceSession.deviceId` id space), not the ' +
      'primary key of any row. Nothing to reference.',
  },
  {
    table: federationKeyPairs,
    column: federationKeyPairs.keyId,
    reason:
      'An ActivityPub keyId URI (`https://<domain>/ap/users/<name>#main-key`). ' +
      'It names an actor on some domain — often a relying app Oxy signs for, ' +
      'not an Oxy account — so there is no local row to reference.',
  },
  {
    table: federationKeyPairs,
    column: federationKeyPairs.oxyUserId,
    reason:
      'The account lifetime a signing key belongs to. It must OUTLIVE that account: a ' +
      "deleted account's actor Delete is still signed with the key after the user row is " +
      'gone, and the id left behind is what tells a later holder of the same handle apart ' +
      'from it, so the key is replaced rather than inherited.',
  },
  {
    table: appAffinitySeenEvents,
    column: appAffinitySeenEvents.eventId,
    reason:
      'An id minted by the CONSUMING application for its own event. Oxy stores ' +
      'it to dedupe and never resolves it to anything.',
  },
  {
    table: users,
    column: users.federationActorId,
    reason:
      "`FederatedActor._id` in the CONSUMING app's database (Mention's), not " +
      'in this one. Oxy stores it and never resolves it.',
  },
  {
    table: userLocations,
    column: userLocations.placeId,
    reason:
      "A third-party geocoder's identifier for a place (Nominatim, Google " +
      'Places). Opaque, external, and never dereferenced by Oxy.',
  },
  {
    table: userLocations,
    column: userLocations.osmId,
    reason:
      'An OpenStreetMap element id, meaningful only together with `osm_type`. ' +
      'External to Oxy entirely.',
  },
  {
    table: sessions,
    column: sessions.sessionId,
    reason:
      "(a) This row's own public handle — the UUID minted for it and embedded " +
      'in every access token. Other tables reference it; it references nothing.',
  },
  {
    table: sessions,
    column: sessions.deviceId,
    reason:
      '(b) The central DEVICE id space (`device_sessions.device_id`), not the ' +
      'primary key of any row. A session is routinely created before that ' +
      'device has a `device_sessions` row at all.',
  },
  {
    table: sessions,
    column: sessions.clientId,
    reason:
      '(c) The OAuth `client_id` — an `application_credentials.public_key`, ' +
      "which is that table's natural key and not its primary key, so there is " +
      'nothing for a foreign key to point at. It records WHICH credential ' +
      'obtained this session, and must survive that credential being rotated ' +
      'or revoked: revocation is meant to stop new exchanges, not to erase the ' +
      'provenance of sessions already issued. The enforceable half of the ' +
      'binding is `application_id` beside it, which IS a foreign key and does ' +
      'CASCADE.',
  },
  {
    table: signInSecondFactorChallenges,
    column: signInSecondFactorChallenges.platformClientId,
    reason:
      '(c) The public client id a platform sign-in named (ADR 0058), an ' +
      "`application_credentials.public_key`: that table's natural key, not its " +
      'primary key. The completing request must name the same string, and the ' +
      'route re-resolves it against the registry before the second factor; the ' +
      'challenge lives minutes.',
  },
  {
    table: emailSignInRequests,
    column: emailSignInRequests.requesterDeviceId,
    reason:
      '(b) The central DEVICE id space (`device_sessions.device_id`), as the ' +
      "server resolved it from the requester's proof: the link approves only " +
      'when the same device is proven again. A snapshot, not a reference — the ' +
      'request (15 minutes) must not depend on the device row surviving it.',
  },
  {
    table: signInSecondFactorChallenges,
    column: signInSecondFactorChallenges.deviceId,
    reason:
      '(b) The central DEVICE id space, as proven by the first factor; the ' +
      'second factor must prove the same one. A five-minute snapshot, not a ' +
      'reference to a row.',
  },
  {
    table: deviceSessions,
    column: deviceSessions.deviceId,
    reason:
      "(a) The device's own identifier — per web origin, per native app group. " +
      "It is this row's natural key, which is why it is UNIQUE here and a " +
      'loose value everywhere else.',
  },
  {
    table: deviceSessionAccounts,
    column: deviceSessionAccounts.sessionId,
    reason:
      '(c) Names a `sessions` row by its natural key, with lifecycles that are ' +
      'independent BY DESIGN: the application never deletes a session (only ' +
      'the expiry sweep does), and when one goes the entry must SURVIVE so the ' +
      'mint path answers "dead session" instead of the device\'s account set ' +
      'silently shrinking — a shrink that would also skip the `revision` bump ' +
      'every real membership change makes. CASCADE would cause exactly that ' +
      'shrink; RESTRICT would stop the sweep.',
  },
  {
    table: devicePrincipals,
    column: devicePrincipals.personalSessionId,
    reason:
      '(c) The `sessions.session_id` minted when this PERSON authenticated on ' +
      'this device. Same independent lifecycle as ' +
      '`device_session_accounts.session_id`: the sweep deletes the session, the ' +
      'principal must survive it so the mint path answers "dead session" rather ' +
      'than the person vanishing from the device.',
  },
  {
    table: deviceAccountContexts,
    column: deviceAccountContexts.sessionId,
    reason:
      '(c) Names a `sessions` row by its natural key, and NULL additionally ' +
      'means "reachable, never yet used here" — a state no constraint can ' +
      'express. Same independent lifecycle as ' +
      '`device_session_accounts.session_id`: CASCADE would shrink the device set ' +
      'silently, RESTRICT would stop the expiry sweep.',
  },
  {
    table: devicePrincipalBackfillConflicts,
    column: devicePrincipalBackfillConflicts.deviceId,
    reason:
      '(b) Central device id of the device the backfill could not map cleanly. ' +
      'Not a row id, and deliberately unconstrained so the report outlives its ' +
      'subject — a CASCADE would delete exactly the evidence.',
  },
  {
    table: devicePrincipalBackfillConflicts,
    column: devicePrincipalBackfillConflicts.subjectId,
    reason:
      '(b) The account or user a backfill conflict is about, recorded as a bare ' +
      'id for the same reason as `device_id` above: a report that disappears ' +
      'when its subject does cannot answer "did the backfill lose anything?".',
  },
  {
    table: authCodes,
    column: authCodes.deviceId,
    reason:
      '(b) Central device id, threaded so the token exchange lands on the ' +
      'device the flow started from. Not a row id.',
  },
  {
    table: authSessions,
    column: authSessions.deviceId,
    reason:
      '(b) Central device id of the browser that STARTED the request, resolved ' +
      'from an optional device token. Not a row id.',
  },
  {
    table: authSessions,
    column: authSessions.authorizedSessionId,
    reason:
      '(c) The `sessions.session_id` of the session minted on approval. Same ' +
      'independent lifecycle as `device_session_accounts.session_id`, on a row ' +
      'that is itself swept an hour later.',
  },
  {
    table: authSessions,
    column: authSessions.finalizedAuthCodeId,
    reason:
      '(c) A RESERVATION, not a reference: `finalizeCommonsOAuth` mints the id ' +
      'and writes it in the SAME atomic update that spends the request, before ' +
      'the `auth_codes` row exists — and the mint may then fail, leaving an id ' +
      'that never becomes a row. A constraint would reject that write and ' +
      'destroy the single-use guarantee; SET NULL would be worse, resurrecting ' +
      "a spent request as un-finalized when the code's own 5-minute sweep ran " +
      'and letting it mint a SECOND authorization code.',
  },
  {
    table: identityBindings,
    column: identityBindings.localPrincipalId,
    reason:
      "The APPLICATION's own identifier for a person, in the application's own " +
      'id space. Oxy stores it to match a claim against a binding and never ' +
      'resolves it to anything local.',
  },
  {
    table: securityActivities,
    column: securityActivities.deviceId,
    reason:
      '(b) Central device id the event happened on. An audit trail must keep ' +
      'naming the device that was removed, which is precisely one of the ' +
      'events it records.',
  },
  {
    table: transactions,
    column: transactions.itemId,
    reason:
      "What was purchased, in the CONSUMING application's id space. There is " +
      'no local table to reference, and `item_type` — also free-form — is what ' +
      'names the space it belongs to.',
  },
  {
    table: userCredits,
    column: userCredits.stripeCustomerId,
    reason:
      "Stripe's identifier for the customer. Oxy stores it to talk to Stripe " +
      'and resolves it only back to this same row.',
  },
  {
    table: billingSubscriptions,
    column: billingSubscriptions.stripeCustomerId,
    reason: "Stripe's identifier for the customer. Not a row in this database.",
  },
  {
    table: billingSubscriptions,
    column: billingSubscriptions.stripeSubscriptionId,
    reason:
      "Stripe's identifier for the subscription. This table IS the local " +
      'mirror of it; the authority is Stripe.',
  },
  {
    table: billingSubscriptions,
    column: billingSubscriptions.stripePriceId,
    reason:
      "Stripe's identifier for the price. The catalogue it belongs to is a code " +
      'constant (`billing.ts:74`), not a table.',
  },
  {
    table: billingTransactions,
    column: billingTransactions.stripeCustomerId,
    reason: "Stripe's identifier for the customer. Not a row in this database.",
  },
  {
    table: billingTransactions,
    column: billingTransactions.stripePaymentIntentId,
    reason: "Stripe's identifier for the payment intent. Not a row in this database.",
  },
  {
    table: billingTransactions,
    column: billingTransactions.stripeSubscriptionId,
    // This one COULD be a foreign key — `billing_subscriptions.stripe_subscription_id`
    // is unique, and Postgres will reference a unique column. It deliberately is
    // not: `billing_subscriptions` is a MIRROR that may legitimately be missing a
    // subscription (one created before the mirror existed, or under a price id
    // this deployment does not recognise), and a record of money actually
    // charged must never be refused because a local mirror is incomplete.
    reason:
      "Stripe's identifier for the subscription this payment covers. Pointing " +
      'it at the local mirror would let an incomplete mirror reject a real ' +
      'payment record; Stripe is the authority for both.',
  },
  {
    table: billingTransactions,
    column: billingTransactions.stripeInvoiceId,
    reason:
      "Stripe's identifier for the paid invoice that evidences a renewal grant. " +
      'Not a row in this database.',
  },
  {
    table: billingStripeEvents,
    column: billingStripeEvents.stripeEventId,
    reason:
      "Stripe's identifier for the webhook event (`evt_…`). Not a row in this " +
      'database; it is what a redelivery is recognised by.',
  },
  {
    table: billingStripeEvents,
    column: billingStripeEvents.stripeObjectId,
    reason:
      "Stripe's identifier for the event's object — an invoice, subscription, " +
      'session or charge, discriminated by `type`. Never a row here.',
  },
  {
    table: notifications,
    column: notifications.entityId,
    reason:
      'Polymorphic, discriminated by `entity_type`. Two of the three types ' +
      "(`post`, `reply`) name rows in MENTION's database; the third " +
      '(`profile`) names a user, but a foreign key cannot be conditional on a ' +
      "sibling column's value.",
  },
  {
    table: moderationEffects,
    column: moderationEffects.eventId,
    reason:
      "The emitting moderation system's transport event id. Oxy stores it to " +
      'answer a redelivery and never resolves it to a row here.',
  },
  {
    table: moderationEffects,
    column: moderationEffects.incidentId,
    reason:
      "The CROSS-TENANT incident id. The incident is the moderation service's " +
      'own unit and has no table in this database — that is the point of it ' +
      'being cross-tenant.',
  },
  {
    table: moderationEffects,
    column: moderationEffects.caseId,
    reason: "A case in the moderation service's own store. Not a row here.",
  },
  {
    table: moderationEffects,
    column: moderationEffects.decisionId,
    reason:
      'The published decision. Its CONTENTS are deliberately not stored here — ' +
      '`proof_hash` is the provenance — so there is nothing to reference.',
  },
  {
    table: conductStrikes,
    column: conductStrikes.incidentId,
    reason: 'Same cross-tenant incident id as on `moderation_effects`.',
  },
  {
    table: conductStrikes,
    column: conductStrikes.decisionId,
    reason: 'Same external decision id as on `moderation_effects`.',
  },
  {
    table: messages,
    column: messages.messageId,
    reason:
      'The RFC 5322 `Message-ID` header, minted by whichever server sent the ' +
      'mail. It identifies a MESSAGE in the global email namespace, not a row ' +
      'here — most values name mail this database has never held.',
  },
  {
    table: messages,
    column: messages.relayMessageId,
    reason:
      'The RFC 5322 `Message-ID` the outbound relay (SES) substituted for ours. ' +
      'An external email identifier used as a thread key, like `message_id` — ' +
      'never a row here.',
  },
  {
    table: messages,
    column: messages.threadId,
    reason:
      'A conversation key minted by `services/emailThreading.ts` (a uuid v7): ' +
      'every row of one Message-ID-connected component carries the same value. ' +
      'It names a group of `messages` rows, not a row of any table, so there is ' +
      'nothing for a foreign key to point at.',
  },
  {
    table: emailOutbox,
    column: emailOutbox.messageId,
    reason:
      'The RFC 5322 `Message-ID` header used to deduplicate an outbound delivery. ' +
      'It is an external email identifier, not the primary key of a local message ' +
      'row, and it must remain available when the corresponding Sent row is absent.',
  },
  {
    table: messageAttachments,
    column: messageAttachments.contentId,
    reason:
      'The MIME `Content-ID` header, which an HTML body references as `cid:`. ' +
      'Scoped to one message and id-shaped by name only.',
  },
  {
    table: fileReferenceReconciliationItems,
    column: fileReferenceReconciliationItems.fileId,
    reason:
      'A file id an application CLAIMS it uses (ADR 0043 D6). A file that does ' +
      'not exist is an answer the commit reports (`refused`), so a page must ' +
      'never fail on one stale id; the diff joins `files` itself.',
  },
  {
    table: fileReferenceReconciliationItems,
    column: fileReferenceReconciliationItems.entityId,
    reason:
      "The entity's id in the reconciling application's database, exactly as " +
      '`file_references.entity_id`: never resolvable here.',
  },
  {
    table: statementsOfReasons,
    column: statementsOfReasons.sourceId,
    reason:
      'The id of what caused a statement of reasons (DSA art. 17), named by `source_type`: ' +
      "a content claim, an authority order, a CrowdSource decision in another service's " +
      'database. The statement is the audit record and must outlive its cause, and the ' +
      'column cannot be conditional on a sibling.',
  },
  {
    table: moderationDirectives,
    column: moderationDirectives.entityId,
    reason:
      "The entity's id in the application's own database (a Mention post), or an account " +
      'id for `entity_type = account`: never resolvable here, and a directive must outlive it.',
  },
  {
    table: moderationDirectives,
    column: moderationDirectives.sourceId,
    reason:
      'The id of what caused a directive, named by `source_type` (a content claim, an ' +
      'authority order): the record of what Oxy ordered must outlive its cause.',
  },
  {
    table: moderationMailOutbox,
    column: moderationMailOutbox.subjectRefId,
    reason:
      'The id of what an email is about, named by `subject_type` (a statement, an ' +
      'authority order, a content claim): support context, not a relation.',
  },
  {
    table: contentClaimTargets,
    column: contentClaimTargets.entityId,
    reason:
      "The entity's id in the application's own database (a Mention post) for a target a claim " +
      'names by page (`resolution = app_resource`): never resolvable here.',
  },
  {
    table: moderationJuryCases,
    column: moderationJuryCases.remoteCaseId,
    reason:
      'CrowdSource’s id of the case Oxy opened (docs/moderation/legal-flows-design.md §3.6): ' +
      'another service’s row, in another database.',
  },
  {
    table: authorityOrderTargets,
    column: authorityOrderTargets.entityId,
    reason:
      "The entity's id in the application's own database (a Mention post) for a page an order names: " +
      'never resolvable here.',
  },
  {
    table: authorityOrderTargets,
    column: authorityOrderTargets.directiveId,
    reason:
      'The directive that told an application to restrict a page. Directives are append-only and never ' +
      'removed while an order refers to them; the record of what Oxy ordered outlives the application.',
  },
  {
    table: authorityOrderEvents,
    column: authorityOrderEvents.actorUserId,
    reason:
      'The operator who acted on an order. An audit trail that lost its actor when their account was ' +
      'deleted would not be one, and the trail is append-only.',
  },
  {
    table: fileGeoRestrictions,
    column: fileGeoRestrictions.sourceId,
    reason:
      'The id of what caused a territorial restriction, named by `source_type` (an authority order): ' +
      'the record must outlive its cause.',
  },
  {
    table: contentClaimEvents,
    column: contentClaimEvents.actorUserId,
    reason:
      'Who acted on a content claim (ADR 0043 D10): the staff member, or the signed-in ' +
      'claimant. An audit trail that lost its actor when their account was deleted would ' +
      'not be one, and the trail is append-only (a trigger refuses an UPDATE). Staff-only.',
  },
  {
    table: fileEventDeliveries,
    column: fileEventDeliveries.eventId,
    reason:
      'The id of a file event (ADR 0043 D9), shared by every application told of ' +
      "the same change: the receiver's dedupe key. There is no events table — " +
      'each delivery row carries its own payload.',
  },
  {
    table: fileEventDeliveries,
    column: fileEventDeliveries.fileId,
    reason:
      "The file an event is about. An account's deletion removes file rows, and " +
      'a queued event must still be delivered then: its payload stands alone.',
  },
  ...(['ownerUserId', 'ownerApplicationId', 'uploaderApplicationId'] as const).map((key) => ({
    table: fileUploadSessions,
    column: fileUploadSessions[key],
    reason:
      'A large upload in progress (ADR 0043 stage 4b): this row is what aborts its S3 ' +
      'multipart upload and releases its storage reservation when nobody finishes it. A ' +
      "foreign key would let the owner's (or uploader's) deletion take that cleanup away, " +
      'as `storage_byte_reservations.account_id` has none for the same reason; a session ' +
      'whose owner is gone fails at finalization, where `insertFile` refuses it.',
  })),
  ...(['ownerUserId', 'ownerApplicationId', 'creatorApplicationId'] as const).map((key) => ({
    table: fileIngests,
    column: fileIngests[key],
    reason:
      'A large import or a recording target in progress (ADR 0043 stage 4c): as a large ' +
      "upload's session, this row is what aborts its S3 multipart upload and deletes its " +
      "staging object when nobody finishes it, and the owner's (or creator's) deletion must " +
      'not take that cleanup away; an ingest whose owner is gone fails at finalization, ' +
      'where `insertFile` refuses it.',
  })),
  {
    table: fileIngests,
    column: fileIngests.s3UploadId,
    reason:
      "S3's own `UploadId` of a recording's multipart upload — an opaque handle into the " +
      'bucket, not a row of this database.',
  },
  {
    table: fileUploadSessions,
    column: fileUploadSessions.s3UploadId,
    reason:
      "S3's own `UploadId` of the multipart upload — an opaque handle into the bucket, " +
      'not a row of this database.',
  },
  {
    table: fileReferences,
    column: fileReferences.entityId,
    reason:
      "The entity's id in the USING application's database (a GoWay " +
      'place, a mail message). Meaningful only together with `application_id` ' +
      'and `entity_type`, and never resolvable here.',
  },
  {
    table: signedRecords,
    column: signedRecords.recordId,
    reason:
      'The content address of the record ITSELF (sha256 of its canonical ' +
      'signing input) — the TARGET five other tables reference, not a ' +
      'reference of its own. Id-shaped because it identifies this row.',
  },
  {
    table: ethosTransactions,
    column: ethosTransactions.sourceActionId,
    reason:
      'The idempotency key the REPORTING system minted for its own action. Oxy ' +
      'stores it to deduplicate awards and never resolves it to anything.',
  },
  {
    table: validationRequests,
    column: validationRequests.sourceActionId,
    reason:
      'Same key space as `ethos_transactions.source_action_id` — the ' +
      "opening system's own action id, used only to dedupe an open jury.",
  },
  {
    table: ethosTransactions,
    column: ethosTransactions.targetEntityId,
    reason:
      'The id of whatever the action was ABOUT — a post, a report, a purchase ' +
      "— in the SOURCE application's id space. `target_entity_type` says which " +
      'space; none of them is a table in this database.',
  },
  {
    table: transparencyCheckpointSnapshotEntries,
    column: transparencyCheckpointSnapshotEntries.headRecordId,
    reason:
      'A value the checkpoint COMMITTED to under a signed Merkle root, not a ' +
      'live pointer. Any ON DELETE action would let an unrelated erasure alter ' +
      'published evidence, which is the exact tampering the log exists to ' +
      'detect — so the reference is deliberately unenforced and the row is ' +
      'immutable by trigger instead.',
  },
  {
    table: appUpdates,
    column: appUpdates.updateId,
    reason:
      "The update's OWN public handle — the UUID served as the expo-updates " +
      'manifest `id`, not a reference to another row. It is the TARGET of ' +
      '`app_updates.promoted_from_update_id`, which does carry a constraint.',
  },
  {
    table: inferenceModels,
    column: inferenceModels.modelId,
    reason:
      "The model's OWN canonical id, `<publisher>/<model>` — a GENERATED column " +
      'composed from `publisher_slug` and `slug`, and the string customers write ' +
      'in their code. It is the TARGET other things name, not a reference of its ' +
      'own; the columns it is derived from carry the only constraint there is.',
  },
  {
    table: inferenceModels,
    column: inferenceModels.licenseId,
    reason:
      'An SPDX licence identifier (`apache-2.0`, `mit`), or the publisher’s own ' +
      'name for a bespoke licence. Id-shaped by name only — it names a licence ' +
      'in a global vocabulary, not a row in this database.',
  },
  {
    table: inferenceDeployments,
    column: inferenceDeployments.internalRouteId,
    reason:
      'The DATA PLANE’s own identifier for this route, stored so operations can ' +
      'correlate a catalogue row with what Kaana is running. Kaana’s id space, ' +
      'not Oxy’s, and deliberately never dereferenced here. PROTECTED: it is ' +
      'operational topology and never reaches a customer.',
  },
  {
    table: inferenceProviderCredentialValidations,
    column: inferenceProviderCredentialValidations.kaanaDeploymentId,
    reason:
      'The protected exact deployment identifier resolved by Kaana for this ' +
      "credential probe. It belongs to Kaana's inventory, not an Oxy row, and " +
      'is retained as immutable cross-service evidence rather than dereferenced locally.',
  },
  {
    table: inferenceProviderConnectionAuditEvents,
    column: inferenceProviderConnectionAuditEvents.actorUserId,
    reason:
      'An immutable attribution snapshot kept after the acting user may be ' +
      'deleted. A foreign key would either erase truthful authorship or block ' +
      'account deletion; the audit row expires as a whole under its retention policy.',
  },
  {
    table: inferenceDeploymentRoutingScores,
    column: inferenceDeploymentRoutingScores.deploymentId,
    reason:
      'The exact Kaana deployment identity. Multiple catalogue rows may map the ' +
      'same external route for different audiences, so no unique local column can ' +
      'be a foreign-key target; the admin writer proves the mapping before write.',
  },
  {
    table: inferenceDeploymentRoutingScoreEvents,
    column: inferenceDeploymentRoutingScoreEvents.deploymentId,
    reason:
      'An append-only audit copy of the same exact Kaana deployment identity. It ' +
      'must survive catalogue changes and therefore intentionally has no local FK.',
  },
  {
    table: inferenceDeploymentRoutingScores,
    column: inferenceDeploymentRoutingScores.changedByUserId,
    reason:
      'An immutable attribution snapshot of the staff actor. It deliberately has ' +
      'no FK so deleting an account cannot rewrite or invalidate routing history.',
  },
  {
    table: inferenceDeploymentRoutingScoreEvents,
    column: inferenceDeploymentRoutingScoreEvents.changedByUserId,
    reason:
      'An immutable attribution snapshot of the staff actor. It deliberately has ' +
      'no FK so deleting an account cannot rewrite or invalidate routing history.',
  },
  {
    table: appEndorsementEdges,
    column: appEndorsementEdges.sourceId,
    reason:
      "The consuming application's own key for the object the endorsement came " +
      'from (a list id, a pack id). Opaque to Oxy, part of the idempotency key ' +
      'only, and never dereferenced.',
  },

  // --- the inference ledger and its telemetry (#972 workstreams 7 and 8) ----
  //
  // Three shapes, and the reasons differ per shape rather than per column, so
  // each is spelled out once below and cross-referenced.

  {
    table: usageReservations,
    column: usageReservations.delegatedUserId,
    reason:
      '(d) The end user a first-party service acted FOR (ADR 0007). Attribution ' +
      'only — it is never the payer. Deliberately unconstrained in BOTH ' +
      'directions: `RESTRICT` would let an unrelated application’s spend ' +
      'block that person’s own account erasure, and `SET NULL` is worse, ' +
      'because NULL here already MEANS "no delegated user", so an erasure would ' +
      'silently reclassify a delegated request as a direct one on a financial ' +
      'record. A dangling id names who it was at the time, which is what an ' +
      'audit trail is for; scrubbing it is an explicit erasure decision, never ' +
      'a cascade.',
  },
  {
    table: usageReceipts,
    column: usageReceipts.delegatedUserId,
    reason: '(d) Same as `usage_reservations.delegated_user_id`.',
  },
  {
    table: inferenceUsageEvents,
    column: inferenceUsageEvents.delegatedUserId,
    reason: '(d) Same as `usage_reservations.delegated_user_id`.',
  },

  {
    table: usageReservations,
    column: usageReservations.requestId,
    reason:
      '(e) The edge’s correlation key for one inference request (ADR 0007), ' +
      'generated before authentication completes so a REJECTED request is still ' +
      'traceable. It identifies a request across the edge, the data plane, this ' +
      'ledger and the customer receipt — there is no request table here for ' +
      'it to point at, and there must not be one.',
  },
  {
    table: usageReceipts,
    column: usageReceipts.requestId,
    reason: '(e) Same as `usage_reservations.request_id`.',
  },
  {
    table: usageRefunds,
    column: usageRefunds.requestId,
    reason: '(e) Same as `usage_reservations.request_id`.',
  },
  {
    table: inferenceUsageEvents,
    column: inferenceUsageEvents.requestId,
    reason: '(e) Same as `usage_reservations.request_id`.',
  },

  {
    table: usageReceipts,
    column: usageReceipts.generationId,
    reason:
      '(f) One generated output within a request, allocated by the DATA PLANE ' +
      '— Oxy stores it opaquely and serves it back through ' +
      '`GET /v1/generations/:id`. It names a row in no database of ours.',
  },
  {
    table: inferenceUsageEvents,
    column: inferenceUsageEvents.generationId,
    reason: '(f) Same as `usage_receipts.generation_id`.',
  },
  // --- durable metered usage and provider cost (#1526, I09) ---------------
  {
    table: inferenceMeteredUsage,
    column: inferenceMeteredUsage.requestId,
    reason: '(e) Same as `usage_reservations.request_id`.',
  },
  {
    table: inferenceMeteredUsage,
    column: inferenceMeteredUsage.delegatedUserId,
    reason: '(d) Same as `usage_reservations.delegated_user_id`.',
  },
  {
    table: inferenceMeteredUsage,
    column: inferenceMeteredUsage.generationId,
    reason: '(f) Same as `usage_receipts.generation_id`.',
  },
  {
    table: inferenceMeteredUsage,
    column: inferenceMeteredUsage.admittedDeploymentId,
    reason: '(f) Same as `inference_usage_events.deployment_id`.',
  },
  {
    table: inferenceMeteredUsage,
    column: inferenceMeteredUsage.parentRequestId,
    reason:
      'The parent edge request correlation key, preserved in the child usage record ' +
      'and the versioned generation response across Oxy and Kaana. It is not the ' +
      'parent metering row id. Parent admission is enforced before child execution ' +
      'by the edge; this classification preserves the correlation without adding ' +
      'a new foreign-key lifecycle or erasure policy to migration 0134.',
  },
  {
    table: inferenceMeteredUsage,
    column: inferenceMeteredUsage.finalAuthorizedDeploymentId,
    reason:
      '(f) Same as `inference_metered_usage.admitted_deployment_id`, ' +
      'snapshotted after final Auto requalification rather than initial admission.',
  },
  {
    table: inferenceMeteredUsage,
    column: inferenceMeteredUsage.economicRelationshipId,
    reason:
      'A relationship NAME from `config/inferenceEconomicPolicy.ts` (`alia-kaana`), ' +
      'versioned in code with `economic_policy_version` beside it. There is no ' +
      'relationship table and there must not be one: the policy is reviewed data, ' +
      'not a row an operator can edit.',
  },
  {
    table: kaanaGrants,
    column: kaanaGrants.requestId,
    reason:
      "(e) Kaana's `Kaana-Request-Id`, minted by the data plane at admission: a " +
      'correlation key Oxy did not create and has no row for, exactly like ' +
      '`usage_reservations.request_id`.',
  },
  {
    table: kaanaGrants,
    column: kaanaGrants.delegatedUserId,
    reason: '(d) Same as `usage_reservations.delegated_user_id`.',
  },
  {
    table: kaanaGrants,
    column: kaanaGrants.economicRelationshipId,
    reason: 'Same as `inference_metered_usage.economic_relationship_id`: a reviewed policy name.',
  },
  {
    table: kaanaGrants,
    column: kaanaGrants.signingKeyId,
    reason:
      'The `kid` of the Oxy edge key that signed the grant (`KAANA_EDGE_SIGNING_KEY_ID`). ' +
      "Keys live in SSM and in Kaana's `KAANA_EDGE_PUBLIC_KEYS`, never in this database.",
  },
  {
    table: kaanaGrantAdmittedLines,
    column: kaanaGrantAdmittedLines.priceVersionId,
    reason: PRICE_VERSION_LABEL_REASON,
  },
  {
    table: usageReceipts,
    column: usageReceipts.priceVersionId,
    reason: PRICE_VERSION_LABEL_REASON,
  },
  {
    table: usageReservations,
    column: usageReservations.ceilingPriceVersionId,
    reason: PRICE_VERSION_LABEL_REASON,
  },
  {
    table: inferenceMeteredUsage,
    column: inferenceMeteredUsage.settledPriceVersionId,
    reason: PRICE_VERSION_LABEL_REASON,
  },
  {
    table: kaanaGrants,
    column: kaanaGrants.settlementId,
    reason:
      "Kaana's settlement-outbox row id, stable across redeliveries. The outbox is in " +
      "Kaana's PostgreSQL; Oxy keeps the id only to make a second settlement visible.",
  },
  {
    table: inferenceProviderCostAttempts,
    column: inferenceProviderCostAttempts.requestId,
    reason:
      '(e) Same as `usage_reservations.request_id`, as Kaana echoes it in its ' +
      'operator feed. The attempt can arrive before, after or without a metered ' +
      'row, so the correlation is a join, never a constraint.',
  },
  {
    table: inferenceProviderCostAttempts,
    column: inferenceProviderCostAttempts.keyId,
    reason:
      'Kaana’s opaque provider-key handle from its operator feed. It names a row ' +
      'in Kaana’s database, never in ours.',
  },
  {
    table: inferenceProviderCostAttempts,
    column: inferenceProviderCostAttempts.deploymentId,
    reason: '(f) Same as `inference_usage_events.deployment_id`.',
  },
  {
    table: inferenceProviderCostAttempts,
    column: inferenceProviderCostAttempts.rateCardVersionId,
    reason:
      'Kaana’s append-only rate-card version id (Kaana migration 0015). An ' +
      'operator observation from another service’s database.',
  },
  {
    table: inferenceUsageEvents,
    column: inferenceUsageEvents.deploymentId,
    reason:
      '(f) The data plane’s endpoint identity. Operational detail belonging ' +
      'to Kaana, stored opaquely for attribution and never dereferenced here.',
  },

  // --- the routing policy control plane (#972 workstream 6) ----------------
  //
  // Both shapes are already established above; these reuse the same reasons.

  {
    table: inferenceRouteSwitchEvents,
    column: inferenceRouteSwitchEvents.requestId,
    reason: '(e) Same as `usage_reservations.request_id`.',
  },
  {
    table: inferenceRouteSwitchEvents,
    column: inferenceRouteSwitchEvents.toDeploymentId,
    reason: '(f) Same as `inference_usage_events.deployment_id`.',
  },
  {
    table: inferenceRouteSwitchEvents,
    column: inferenceRouteSwitchEvents.requestedModelId,
    reason:
      'The canonical model REFERENCE the caller asked for — `<publisher>/<model>` ' +
      'as a string, the same kind of value as `usage_receipts.' +
      'resolved_model_reference`, which is exempt only because its name does not ' +
      'end in `_id`. It is not a row id and cannot become one: ' +
      '`inference_models.model_id` is a GENERATED column carrying only a plain ' +
      'index, so there is no unique constraint for a foreign key to target. Its ' +
      'grammar is enforced by `MODEL_ID_CHECK_PATTERN`, which is what makes a ' +
      'pinned revision unrepresentable here, and the value must stay readable ' +
      'after the catalogue entry is gone — a notice already shown to a customer ' +
      'must not become unexplainable because a model was retired.',
  },

  // --- ingesting a signed model release (#972 workstream 12) ---------------

  {
    table: inferenceModelReleases,
    column: inferenceModelReleases.releaseId,
    reason:
      "The MANIFEST's own identity, chosen by the signer and carried inside the " +
      'bytes a signature covers. Not a row id in this database and not Oxy’s ' +
      'to allocate; it is UNIQUE here so a retried ingest finds the release ' +
      'instead of creating a second revision, which is the only thing this ' +
      'schema does with it.',
  },
  {
    table: inferenceModelReleaseSignatures,
    column: inferenceModelReleaseSignatures.keyId,
    reason:
      'An OPAQUE identifier of the public key that signed a release. What ' +
      'resolves it — the existing attestation machinery or a dedicated Alia ' +
      'release key — is an open owner decision, so no table can be named as ' +
      'its target without presupposing the answer. It is stored so a verifier ' +
      'that lands later has the key name the signer used.',
  },
  {
    table: userLinkMetadata,
    column: userLinkMetadata.clarityDocumentId,
    reason:
      'The id of a Clarity document: Clarity holds the URL and page facts of a profile link. ' +
      'It names a row in Clarity’s own database, so no constraint can reach it from here; a document Clarity ' +
      'removes is left out of the profile on read rather than dangling.',
  },
];

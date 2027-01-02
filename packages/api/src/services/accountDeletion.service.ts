/**
 * Deleting an account — the one workflow, for `DELETE /users/me` and the
 * operator script `scripts/delete-accounts.ts`.
 *
 * The CALLER proves who may delete (the route: the person's own factor and
 * confirmation text; the script: an operator with `--confirm`). This module
 * owns what happens after that, in this order:
 *
 *  1. FINANCIAL HOLDS ARE CHECKED BEFORE ANYTHING IS DESTROYED (issue #972,
 *     section 7.4). Every financial table references `users` with
 *     `ON DELETE RESTRICT`, so without this a person who had ever transacted
 *     lost their mailboxes, backup, sessions and social graph and THEN hit a
 *     foreign key violation. A live subscription, an in-flight reservation or a
 *     live BYOK connection refuses the deletion with a 409 (see
 *     {@link assertAccountDeletable}). A checkout that was opened and never
 *     paid is not one of those: it is called off at Peable
 *     ({@link releaseUnpaidCheckouts}), and only a payment already on its way
 *     refuses.
 *  2. The closure fence (`beginAccountClosure`), then every optional datum:
 *     email data, the identity backup, the keychain, sessions, device
 *     sessions, the social graph.
 *  3. Retained financial records → the account is ARCHIVED; otherwise the row
 *     is deleted. Either way the `account.deleted` event for relying parties
 *     (OxyHQ/Mention#1169) and the storage deletion of the account's uploads
 *     (OxyHQ/Mention#1178) commit in the same transaction.
 */
import { eq } from '@oxy.so/db/drizzle';
import { ACCOUNT_DELETION_ERROR_CODES, type OrganizationDeletionChoices } from '@oxy.so/contracts';
import { getDb } from '../config/postgres';
import { aidDecisions } from '../db/schema/aidDecisions';
import { identityBackups } from '../db/schema/identityBackups';
import { identityBackupOptOuts } from '../db/schema/identityBackupOptOuts';
import { keychainVaults } from '../db/schema/keychain';
import { users } from '../db/schema/users';
import { ApiError, ConflictError } from '../utils/error';
import { logger } from '../utils/logger';
import graphCache from '../utils/graphCache';
import userCache from '../utils/userCache';
import {
  archiveAccountForRetention,
  beginAccountClosure,
  checkoutPaymentSettling,
  deleteDisposableWallets,
  describeAccountFinancialHolds,
  subscriptionActive,
  type AccountFinancialHolds,
  type RetainedRecordCount,
} from './accountFinancialHolds.service';
import { recordAccountDeletedEvent, type RecordedAccountEvent } from './accountEvents.service';
import {
  recordAccountStorageDeletion,
  type RecordedAccountStorageDeletion,
} from './accountStorageDeletion.service';
import fileCache from '../utils/fileCache';
import {
  deleteAccountApplicationRoleVocabulary,
  deleteAccountApplications,
  invalidateDeletedApplicationFiles,
  type DeletedApplicationContent,
} from './applicationDeletion.service';
import { emailService } from './email.service';
import { getPeablePersonalRuntime } from './peablePersonalRuntime.service';
import sessionService from './session.service';
import deviceSessionService from './deviceSession.service';
import { userService } from './user.service';
import {
  announceOrganizationSuccession,
  settleSoleOwnedOrganizations,
  type OrganizationOutcome,
  type OrganizationSuccessionResult,
} from './organizationSuccession.service';

export type AccountDeletionResult =
  | {
      retained: true;
      retainedRecords: readonly RetainedRecordCount[];
      accountEventId?: string;
      organizations: readonly OrganizationOutcome[];
    }
  | { retained: false; accountEventId: string; organizations: readonly OrganizationOutcome[] };

/**
 * Refuse, with the route's 409s, a deletion something must be dealt with
 * first. Every refusal is a thing the account's OWNER decides, or a payment to
 * wait for, never a side effect of deleting it:
 *
 * - a live subscription — cancelling somebody's payment agreement is not this
 *   workflow's decision, and if Stripe were unreachable the alternative would
 *   leave Stripe billing a customer who no longer exists;
 * - held inference reservations — money neither spent nor returned; they
 *   settle on their own, so this is a wait;
 * - a live BYOK connection (issue #972 section 12) — revoking it is a
 *   declaration to a third party, and deleting around it would orphan the
 *   Kaana-held ciphertext the `RESTRICT` exists to protect.
 */
export function assertAccountDeletable(holds: AccountFinancialHolds): void {
  if (holds.hasLiveSubscription) throw subscriptionActive(holds.liveSubscriptionIds);
  if (holds.heldReservations > 0) {
    throw new ConflictError(
      'This account has inference reservations still in flight. Try again once they settle.',
      {
        heldReservations: holds.heldReservations,
      },
    );
  }
  if (holds.hasLiveProviderConnection) {
    throw new ConflictError(
      'This account still holds provider credentials. Revoke each connection first — ' +
        'revoking retires the Kaana-held credential, which deleting the account cannot do for you.',
      { providerConnections: holds.liveProviderConnections },
    );
  }
}

/**
 * End, at Peable, every checkout the account opened and never paid.
 *
 * A pending checkout is only a reservation: most are a page somebody closed.
 * Asking Peable tells them apart, so the unpaid ones expire there first (they
 * can never be charged afterwards) and a paid one is recorded as what it
 * bought. When Peable cannot be asked nothing is assumed: the deletion waits.
 */
async function releaseUnpaidCheckouts(userId: string): Promise<void> {
  try {
    const peable = getPeablePersonalRuntime();
    if (!peable) throw new Error('Peable billing runtime is not running');
    await peable.releaseUnpaidCheckouts(userId);
  } catch (error) {
    logger.error(
      'Account deletion could not verify a pending checkout',
      error instanceof Error ? error : new Error(String(error)),
      { userId },
    );
    throw new ApiError(
      503,
      'The state of a checkout of this account could not be verified. Try again later.',
      ACCOUNT_DELETION_ERROR_CODES.checkoutStatusUnavailable,
    );
  }
}

/** What stands in the way once every unpaid checkout is out of it. */
async function settleAccountHolds(userId: string): Promise<AccountFinancialHolds> {
  const holds = await describeAccountFinancialHolds(userId);
  // First, so a deletion refused for another reason calls nothing off.
  assertAccountDeletable(holds);
  if (holds.pendingCheckoutIntentIds.length === 0) return holds;
  await releaseUnpaidCheckouts(userId);
  // Read again: a payment just recorded may be a live subscription now.
  const settled = await describeAccountFinancialHolds(userId);
  assertAccountDeletable(settled);
  if (settled.pendingCheckoutIntentIds.length > 0)
    throw checkoutPaymentSettling(settled.pendingCheckoutIntentIds);
  return settled;
}

/**
 * Delete (or, with retained financial records, archive) `userId`. The caller
 * has already established that the deletion is wanted and allowed.
 *
 * Every account the person solely owns is settled in the same transaction as
 * the deletion (`organizationSuccession.service.ts`): handed to its best member
 * or closed, as `organizations` decides. They never block it.
 */
export async function deleteAccount(
  userId: string,
  username: string | null,
  options: { organizations?: OrganizationDeletionChoices } = {},
): Promise<AccountDeletionResult> {
  const holds = await settleAccountHolds(userId);

  // The durable closure fence, before any optional data goes. Provider-
  // connection creation locks this same account row and requires it to remain
  // active, so no BYOK row can appear after the holds check and be orphaned.
  await beginAccountClosure(userId);

  // From here the closure only moves forward, by design: the mailbox, backup,
  // keychain, sessions and social graph are destroyed in other systems, so none
  // of it can be rolled back, and every step is idempotent so that the SAME call
  // can be run again. A failure below therefore leaves the account closing, not
  // broken — and says so, because a run that stops here has already destroyed
  // data and the operator's next move is to fix the cause and run it again, not
  // to wonder whether the account is intact.
  try {
    // Mailboxes, messages and S3 attachments.
    await emailService.deleteAllUserData(userId);
    // Any encrypted off-device identity backup.
    await getDb().delete(identityBackups).where(eq(identityBackups.userId, userId));
    // And the record that the person had deleted it (an archived account keeps its row).
    await getDb().delete(identityBackupOptOuts).where(eq(identityBackupOptOuts.userId, userId));
    // The Oxy Keychain (ADR 0063): its vault and, by cascade, every roster entry,
    // member, wrap, item and enrollment. Here and not only by the `users`
    // cascade, because an archived account keeps its row.
    await getDb().delete(keychainVaults).where(eq(keychainVaults.accountId, userId));
    // Aid decisions about this person. Here and not only by the `users`
    // cascade, because an archived account keeps its row.
    await getDb().delete(aidDecisions).where(eq(aidDecisions.applicantAccountId, userId));
    // Every session and every device-session holding, so a deleted account
    // cannot keep minting tokens from a retained secret.
    await sessionService.deactivateAllUserSessions(userId);
    await deviceSessionService.purgeAccountFromAllDevices(userId);
    // Follow edges, blocks, restrictions, and each counterparty's counts — before
    // the row goes, because a cascade tells nobody whose graph just changed.
    await userService.purgeUserSocialGraph(userId);

    if (holds.blocksHardDelete) {
      // RETAIN AND ARCHIVE: receipts, ledger entries, invoices and payments are
      // kept by law, and the row they reference with them. `archived` resolves
      // to no access anywhere (`accountService.resolveEffectiveAccess`); the
      // profile is not anonymised — releasing a handle is a separate decision.
      // The event commits with the archive, never without it. Uploads are
      // optional data, not financial records: the archive deletes the asset rows
      // itself (the `users` cascade never fires here) and records their storage
      // for deletion, in the same commit.
      let archivedEvent: RecordedAccountEvent | undefined;
      let archivedStorage: RecordedAccountStorageDeletion | undefined;
      let archivedApplications: DeletedApplicationContent[] = [];
      let settledOrganizations: OrganizationSuccessionResult | undefined;
      await archiveAccountForRetention(userId, {
        withinTransaction: async (tx) => {
          settledOrganizations = await settleSoleOwnedOrganizations(
            tx,
            userId,
            options.organizations,
          );
          archivedEvent = await recordAccountDeletedEvent(tx, { userId, username, retained: true });
          // Its applications go first, the way a developer's delete does (ADR 0043 D8).
          archivedApplications = await deleteAccountApplications(tx, userId);
          archivedStorage = await recordAccountStorageDeletion(tx, userId, {
            removeAssetRows: true,
          });
        },
      });
      userCache.invalidate(userId);
      await graphCache.invalidate(userId);
      fileCache.invalidateMany(archivedStorage?.fileIds ?? []);
      for (const content of archivedApplications) invalidateDeletedApplicationFiles(content);
      announceOrganizationSuccession(settledOrganizations);
      logger.info('Account archived with retained financial records', {
        userId,
        username,
        retainedRecords: holds.retainedRecords,
        accountEventId: archivedEvent?.eventId,
        accountEventRecipients: archivedEvent?.recipients,
        storageDeletionFiles: archivedStorage?.fileIds.length ?? 0,
        storageDeletionTargets: archivedStorage?.targets ?? 0,
      });
      return {
        retained: true,
        retainedRecords: holds.retainedRecords,
        accountEventId: archivedEvent?.eventId,
        organizations: settledOrganizations?.outcomes ?? [],
      };
    }

    // The event is recorded in the SAME transaction and before the row goes: its
    // recipients are read from the account's grants and sessions, which cascade
    // with it. So the event exists exactly when the deletion committed. The
    // uploads' asset rows cascade too, so their storage keys are recorded for
    // deletion first, in the same transaction; `accountStorageDeletion.worker.ts`
    // deletes the objects.
    const { deletedEvent, storage, deletedApplications, settled } = await getDb().transaction(
      async (tx) => {
        // Before the person's own rows go: it reads their memberships.
        const settled = await settleSoleOwnedOrganizations(tx, userId, options.organizations);
        const recorded = await recordAccountDeletedEvent(tx, { userId, username, retained: false });
        // Its applications go first, the way a developer's delete does (ADR 0043
        // D8): their references are removed and their files tombstoned and owed,
        // so the rows below can go and the `users` cascade never meets
        // `files.owner_application_id`'s RESTRICT.
        const deletedApplications = await deleteAccountApplications(tx, userId);
        const recordedStorage = await recordAccountStorageDeletion(tx, userId, {
          removeAssetRows: false,
        });
        // An empty, never-used wallet is not a hold; it goes with the account.
        await deleteDisposableWallets(tx, userId, holds.disposableWalletIds);
        // Their role vocabulary goes as its own statement, so the `users` delete's
        // cascade and SET NULL actions cannot race each other on it.
        await deleteAccountApplicationRoleVocabulary(tx, userId);
        await tx.delete(users).where(eq(users.id, userId));
        return { deletedEvent: recorded, storage: recordedStorage, deletedApplications, settled };
      },
    );
    userCache.invalidate(userId);
    await graphCache.invalidate(userId);
    fileCache.invalidateMany(storage.fileIds);
    for (const content of deletedApplications) invalidateDeletedApplicationFiles(content);
    announceOrganizationSuccession(settled);
    logger.info('Account deleted', {
      userId,
      username,
      accountEventId: deletedEvent.eventId,
      accountEventRecipients: deletedEvent.recipients,
      storageDeletionFiles: storage.fileIds.length,
      storageDeletionTargets: storage.targets,
    });
    return {
      retained: false,
      accountEventId: deletedEvent.eventId,
      organizations: settled.outcomes,
    };
  } catch (error) {
    logger.error(
      'Account deletion failed after closure began; the completed steps are not undone and the same deletion can be re-run',
      error instanceof Error ? error : new Error(String(error)),
      { userId, username },
    );
    throw error;
  }
}

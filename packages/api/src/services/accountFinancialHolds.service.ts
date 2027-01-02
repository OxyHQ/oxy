/**
 * What stands between an account and deletion, financially.
 *
 * `DELETE /users/me` used to run its destructive steps first and delete the
 * `users` row last. Every financial table in this schema references `users` with
 * `ON DELETE RESTRICT` — deliberately, because those rows are the record of
 * money this platform charged a person — so for any account that had ever
 * transacted, that route destroyed the mailboxes, the identity backup, the
 * sessions and the whole social graph and THEN failed with a foreign key
 * violation. A 500, after the irreversible part.
 *
 * This module is what turns that constraint into an ANSWER. It is called before
 * anything is destroyed, and it reports four separable things:
 *
 *  1. **A live subscription.** Stripe keeps billing a customer whose account no
 *     longer exists. This one is refused outright rather than worked around: the
 *     platform must not cancel somebody's payment agreement as a side effect of
 *     a delete, and if Stripe were unreachable it would delete anyway and keep
 *     billing.
 *  2. **Money in flight.** A held reservation is money neither spent nor
 *     returned. Deleting through it strands it. A reserved or pending personal
 *     checkout also remains held: the provider may already have accepted an
 *     operation whose response was lost, even before a session reference exists.
 *  3. **A live BYOK provider connection.** Not financial at all, and the one arm
 *     here that is not — see {@link AccountFinancialHolds.liveProviderConnections}
 *     for why it belongs in this answer anyway.
 *  4. **Retained financial history.** Receipts, ledger entries, invoices,
 *     processor payments. These are kept by law and by reconciliation need, so
 *     the account is RETAINED-and-archived rather than removed — the erasure of
 *     optional data still happens, and #972 section 12's "deletion that preserves
 *     legally required financial records while deleting optional payload data" is
 *     what that boundary implements.
 *
 * ## An empty, never-used wallet is not a hold
 *
 * Every account may get a `wallets` row it never touches, and that row alone
 * used to turn a deletion into an archive. A wallet counts as a hold only when
 * it carries anything: a non-zero balance, a payout address, any change since
 * it was created, any `transactions` row naming the account (either side), or
 * any row in a table that references `wallets`. Otherwise it is DISPOSABLE:
 * {@link deleteDisposableWallets} removes it inside the deletion transaction,
 * re-checking the same conditions in the DELETE itself, before the `users`
 * row goes.
 *
 * ## The blocking set is DERIVED, never listed
 *
 * {@link listRestrictingReferences} reads `pg_constraint` for every foreign key
 * into `users` whose delete action blocks (`RESTRICT` or `NO ACTION`). A
 * hand-maintained list would be a gate that silently stops covering the next
 * financial table somebody adds — and the failure mode of that is the exact
 * partial-destruction bug this module exists to fix, returning quietly the day a
 * new table lands.
 *
 * The introspection is cached for the process lifetime because the schema does
 * not change while the process runs; a migration means a new process.
 */

import { eq, or, sql } from '@oxy.so/db/drizzle';
import { executeRows } from '@oxy.so/db';
import { getDb, type Transaction } from '../config/postgres';
import { ACCOUNT_DELETION_ERROR_CODES, LIVE_PRODUCT_PLAN_STATUSES } from '@oxy.so/contracts';
import { inferenceProviderConnections } from '../db/schema/inferenceProviderConnections';
import { inferenceProviderCredentialOperations } from '../db/schema/inferenceProviderCredentialOperations';
import { accessSubscriptionSources } from '../db/schema/productAccess';
import { users } from '../db/schema/users';
import { sessions } from '../db/schema/sessions';
import {
  announceSessionRevocations,
  announceUserSessionsRevoked,
  deactivateSessionRows,
  type RevokedSession,
} from './sessionRevocation.service';
import { accountClosureFences } from '../db/schema/accountClosureFences';
import { personalPlanCheckoutIntents } from '../db/schema/personalPlanCheckoutIntents';
import { creditPackCheckoutIntents } from '../db/schema/creditPackCheckoutIntents';
import { mentionBoostCreditReceipts } from '../db/schema/mentionBoostCredits';
import type { DatabaseOrTransaction } from '../config/postgres';
import { ApiError, ConflictError, NotFoundError } from '../utils/error';

/** A foreign key into `users` whose delete action blocks the delete. */
export interface RestrictingReference {
  readonly table: string;
  readonly column: string;
}

let cachedReferences: RestrictingReference[] | undefined;

/**
 * Every foreign key into `users` that would block a DELETE.
 *
 * `confdeltype` is Postgres's own record of the action: `r` is RESTRICT, `a` is
 * NO ACTION. Both raise on delete; `c` (CASCADE), `n` (SET NULL) and `d` (SET
 * DEFAULT) do not. Reading the catalogue means this cannot disagree with the
 * database, which is the whole point — a list in TypeScript can.
 */
export async function listRestrictingReferences(): Promise<RestrictingReference[]> {
  if (cachedReferences !== undefined) return cachedReferences;

  const rows = await executeRows<{ table_name: string; column_name: string }>(
    getDb(),
    sql`
      select
        child.relname as table_name,
        att.attname as column_name
      from pg_constraint c
      join pg_class child on child.oid = c.conrelid
      join pg_class parent on parent.oid = c.confrelid
      join lateral unnest(c.conkey) as k(attnum) on true
      join pg_attribute att on att.attrelid = c.conrelid and att.attnum = k.attnum
      where c.contype = 'f'
        and parent.relname = 'users'
        and c.confdeltype in ('r', 'a')
      order by child.relname, att.attname
    `,
  );

  cachedReferences = rows.map((row) => ({ table: row.table_name, column: row.column_name }));
  return cachedReferences;
}

/** Reset the cached introspection. For tests that create tables mid-run. */
export function resetRestrictingReferenceCache(): void {
  cachedReferences = undefined;
  cachedWalletReferences = undefined;
}

/** One blocking table and how many of its rows name this account. */
export interface RetainedRecordCount {
  readonly table: string;
  readonly column: string;
  readonly rows: number;
}

export interface AccountFinancialHolds {
  readonly accountId: string;
  /** Legacy billing subscriptions or product sources still `active` or `trialing`. */
  readonly liveSubscriptionIds: readonly string[];
  /** Reservations still `held` — money neither spent nor returned. */
  readonly heldReservations: number;
  /** Reserved or pending checkout operations, including an indeterminate dispatch.
   * Expiry/timeout cannot prove the provider cannot charge; only an exact
   * authoritative terminal observation releases this hold. The deletion asks
   * Peable for one (`releaseUnpaidCheckouts` in `accountDeletion.service.ts`). */
  readonly pendingCheckoutIntentIds: readonly string[];
  /**
   * BYOK connections whose credential is still active in Kaana custody, by id.
   *
   * The one arm of this answer that is not financial, and it is here because it
   * is the same question: what must a person deal with before their account can
   * be deleted. `inference_provider_connections.owner_account_id` is `RESTRICT`
   * rather than `CASCADE` on purpose, and its schema comment states the reason
   * and the obligation:
   *
   *   > A cascade here would delete the metadata while leaving Kaana ciphertext
   *   > with no Oxy record carrying the opaque handle needed to revoke it.
   *
   * The delete route never performed that step. So an account with a live
   * connection archived — correctly, nothing leaked, the account could no longer
   * act — while the row stayed live with its credential in Kaana, and the
   * connection appeared in {@link retainedRecords} as though it were a financial
   * record it must legally keep. This makes the promised step exist.
   *
   * ## The refusal is deliberate, not a cascade
   *
   * The caller refuses with `409` the way it refuses a live subscription, rather
   * than revoking on the customer's behalf. Revoking a BYOK credential is a
   * declaration to a THIRD PARTY — the provider still holds a key the customer
   * believes is in use — and destroying it as a side effect of a delete is the
   * same class of act as cancelling somebody's payment agreement.
   *
   * ## Why "not revoked" and not the routable-status test
   *
   * Routability answers "may a request be served through this connection" and
   * excludes `disabled`. This asks whether Kaana still holds a credential,
   * and only `revoke` retires one — `disabled` is explicitly reversible and keeps
   * its ciphertext. Using the serving rule here would let a
   * disabled connection's credential survive its owner's account.
   */
  readonly liveProviderConnections: readonly string[];
  /**
   * Every blocking reference with at least one row, and how many.
   *
   * Derived from `pg_constraint`, so it covers whatever blocks TODAY. Most of it
   * is financial history, which is why the delete route reports it as records it
   * must retain — but not all of it is: a REVOKED provider connection still
   * blocks (its secret is destroyed, its lifecycle audit is not), so a table
   * appearing here means "this reference blocks a hard delete" and nothing
   * stronger.
   */
  readonly retainedRecords: readonly RetainedRecordCount[];
  /**
   * The account's wallets that are empty and were never used — not holds, and
   * not in {@link retainedRecords}: the hard delete removes them first
   * ({@link deleteDisposableWallets}). See the module header.
   */
  readonly disposableWalletIds: readonly string[];
  /** True for the existing LIVE_PRODUCT_PLAN_STATUSES in either billing source. */
  readonly hasLiveSubscription: boolean;
  /** True when a credential of this account is still active in Kaana custody. */
  readonly hasLiveProviderConnection: boolean;
  /** True when a `DELETE FROM users` would raise a foreign key violation. */
  readonly blocksHardDelete: boolean;
}

/**
 * A provider connection whose credential Kaana may still hold — the one test
 * the deletion holds, the closure fence and an application's deletion all ask.
 *
 * Only terminal `custody_state = 'revoked'` is an acknowledged deletion by
 * Kaana. The single other terminal state is a `create` that never reached
 * custody: no handle, and its operation `abandoned` by an operator after Kaana
 * answered it has no record of that operation id
 * (`resolveStuckProviderConnection`). Nothing can be in Kaana custody for it —
 * there is no handle to route, revoke or rotate and no plaintext to replay — so
 * it is not a hold. The handle test is belt and braces: an `abandoned` create
 * that somehow carried a handle would still hold.
 */
export const providerCustodyOutstanding = sql`(
  ${inferenceProviderConnections.custodyState} <> 'revoked'
  and not (
    ${inferenceProviderConnections.credentialHandle} is null
    and exists (
      select 1
      from ${inferenceProviderCredentialOperations}
      where ${inferenceProviderCredentialOperations.connectionId} = ${inferenceProviderConnections.id}
        and ${inferenceProviderCredentialOperations.action} = 'create'
        and ${inferenceProviderCredentialOperations.state} = 'abandoned'
    )
  )
)`;

function pendingCheckoutOperations(db: DatabaseOrTransaction, accountId: string) {
  return executeRows<{ id: string }>(
    db,
    sql`
    select id from ${personalPlanCheckoutIntents}
    where ${personalPlanCheckoutIntents.subjectAccountId} = ${accountId}
      and (
        ${personalPlanCheckoutIntents.state} in ('reserved', 'pending')
        or (${personalPlanCheckoutIntents.state} = 'fulfilled' and
          ${personalPlanCheckoutIntents.switchFromSourceId} is not null and
          ${personalPlanCheckoutIntents.switchCompletedAt} is null)
      )
    union all
    select ${creditPackCheckoutIntents.id} from ${creditPackCheckoutIntents}
    where ${creditPackCheckoutIntents.accountId} = ${accountId}
      and ${creditPackCheckoutIntents.state} = 'pending'
    union all
    select ${mentionBoostCreditReceipts.id} from ${mentionBoostCreditReceipts}
    where ${mentionBoostCreditReceipts.payerAccountId} = ${accountId}
      and ${mentionBoostCreditReceipts.state} = 'held'
  `,
  );
}

/** A payment for a checkout of this account is on its way: a wait, never a choice. */
export function checkoutPaymentSettling(checkoutIntents: readonly string[]): ApiError {
  return new ApiError(
    409,
    'A payment for a checkout of this account is still settling. Try again once it has settled.',
    ACCOUNT_DELETION_ERROR_CODES.checkoutPaymentSettling,
    { checkoutIntents },
  );
}

/** The account still pays for something; ending that is its owner's decision. */
export function subscriptionActive(subscriptions: readonly string[]): ApiError {
  return new ApiError(
    409,
    'This account has a live subscription. Cancel it first, then delete the account.',
    ACCOUNT_DELETION_ERROR_CODES.subscriptionActive,
    { subscriptions },
  );
}

/**
 * Everything that stands between this account and a hard delete.
 *
 * Read-only, and cheap enough to run on the delete path: one catalogue lookup
 * (cached), one indexed count per blocking table, and bounded indexed selects. It
 * never deletes, never archives and never talks to Stripe — the caller decides
 * what to do with the answer.
 */
export async function describeAccountFinancialHolds(
  accountId: string,
): Promise<AccountFinancialHolds> {
  const db = getDb();
  const references = await listRestrictingReferences();

  const retainedRecords: RetainedRecordCount[] = [];
  for (const reference of references) {
    // Identifiers cannot be bound as parameters, and these come from
    // `pg_constraint` rather than from a request — but they are still quoted
    // through `format(%I)` so the query is correct for any identifier the
    // catalogue can hold, not merely for the ones that happen to be plain.
    const rows = await executeRows<{ total: string }>(
      db,
      sql`
        select count(*)::text as total
        from ${sql.raw(quoteIdentifier(reference.table))}
        where ${sql.raw(quoteIdentifier(reference.column))} = ${accountId}
      `,
    );
    const total = Number(rows[0]?.total ?? '0');
    if (total > 0) {
      retainedRecords.push({ table: reference.table, column: reference.column, rows: total });
    }
  }

  const disposableWalletIds = await findDisposableWallets(accountId);
  if (disposableWalletIds.length > 0) {
    const index = retainedRecords.findIndex(
      (record) => record.table === 'wallets' && record.column === 'user_id',
    );
    const walletRecord = retainedRecords[index];
    if (walletRecord) {
      const kept = walletRecord.rows - disposableWalletIds.length;
      if (kept > 0) retainedRecords[index] = { ...walletRecord, rows: kept };
      else retainedRecords.splice(index, 1);
    }
  }

  const subscriptions = await executeRows<{ id: string }>(
    db,
    sql`
      select id
      from billing_subscriptions
      where user_id = ${accountId}
        and status = any(${sql.param([...LIVE_PRODUCT_PLAN_STATUSES])}::text[])
      union
      select id from access_subscription_sources
      where (payer_account_id = ${accountId} or beneficiary_account_id = ${accountId})
        and status = any(${sql.param([...LIVE_PRODUCT_PLAN_STATUSES])}::text[])
    `,
  );

  const held = await executeRows<{ total: string }>(
    db,
    sql`
      select count(*)::text as total
      from usage_reservations
      where account_id = ${accountId} and status = 'held'
    `,
  );

  const pendingCheckouts = await pendingCheckoutOperations(db, accountId);

  // The local serving status is fenced to `revoked` BEFORE the signed Kaana
  // operation, so it cannot prove the secret was removed. Only terminal
  // `custody_state = 'revoked'` is an acknowledged deletion by Kaana, or a
  // create an operator abandoned after Kaana had no record of it
  // ({@link providerCustodyOutstanding}); pending/reconcile/ready all keep the
  // account on hold.
  const providerConnections = await executeRows<{ id: string }>(
    db,
    sql`
      select ${inferenceProviderConnections.id} as id
      from ${inferenceProviderConnections}
      where ${inferenceProviderConnections.ownerAccountId} = ${accountId}
        and ${providerCustodyOutstanding}
      order by ${inferenceProviderConnections.id}
    `,
  );

  return {
    accountId,
    liveSubscriptionIds: subscriptions.map((row) => row.id),
    heldReservations: Number(held[0]?.total ?? '0'),
    pendingCheckoutIntentIds: pendingCheckouts.map((row) => row.id),
    liveProviderConnections: providerConnections.map((row) => row.id),
    retainedRecords,
    disposableWalletIds,
    hasLiveSubscription: subscriptions.length > 0,
    hasLiveProviderConnection: providerConnections.length > 0,
    blocksHardDelete: retainedRecords.length > 0,
  };
}

/** A foreign key into `wallets` (any delete action): a row there means the wallet was used. */
let cachedWalletReferences: RestrictingReference[] | undefined;

async function listWalletReferences(): Promise<RestrictingReference[]> {
  if (cachedWalletReferences !== undefined) return cachedWalletReferences;
  const rows = await executeRows<{ table_name: string; column_name: string }>(
    getDb(),
    sql`
      select child.relname as table_name, att.attname as column_name
      from pg_constraint c
      join pg_class child on child.oid = c.conrelid
      join pg_class parent on parent.oid = c.confrelid
      join lateral unnest(c.conkey) as k(attnum) on true
      join pg_attribute att on att.attrelid = c.conrelid and att.attnum = k.attnum
      where c.contype = 'f' and parent.relname = 'wallets'
      order by child.relname, att.attname
    `,
  );
  cachedWalletReferences = rows.map((row) => ({ table: row.table_name, column: row.column_name }));
  return cachedWalletReferences;
}

/**
 * The SQL predicate a wallet row must meet to be disposable, on the row alone:
 * a zero balance, no payout address, and never updated since it was created.
 * Shared by the read and by the DELETE that re-checks it.
 */
function untouchedWallet(alias: string) {
  return sql.raw(
    `${alias}.balance = 0 and ${alias}.address is null and ${alias}.updated_at = ${alias}.created_at`,
  );
}

/**
 * The account's wallets that are empty and never used (module header). Strict:
 * any `transactions` row naming the account, on either side, keeps every
 * wallet as a hold, and so does any row referencing the wallet.
 */
async function findDisposableWallets(accountId: string): Promise<string[]> {
  const db = getDb();
  const ledger = await executeRows<{ total: string }>(
    db,
    sql`select count(*)::text as total from transactions where user_id = ${accountId} or recipient_id = ${accountId}`,
  );
  if (Number(ledger[0]?.total ?? '0') > 0) return [];

  const candidates = await executeRows<{ id: string }>(
    db,
    sql`select w.id from wallets w where w.user_id = ${accountId} and ${untouchedWallet('w')}`,
  );
  const references = await listWalletReferences();
  const disposable: string[] = [];
  for (const candidate of candidates) {
    let used = false;
    for (const reference of references) {
      const rows = await executeRows<{ total: string }>(
        db,
        sql`
          select count(*)::text as total
          from ${sql.raw(quoteIdentifier(reference.table))}
          where ${sql.raw(quoteIdentifier(reference.column))} = ${candidate.id}
        `,
      );
      if (Number(rows[0]?.total ?? '0') > 0) {
        used = true;
        break;
      }
    }
    if (!used) disposable.push(candidate.id);
  }
  return disposable;
}

/**
 * Delete the disposable wallets inside the transaction that deletes the
 * account, re-checking in the DELETE itself that each is still untouched and
 * that no ledger row names the account. Anything that changed since the holds
 * were read makes the whole deletion fail (and roll back) rather than destroy a
 * wallet that now carries value.
 */
export async function deleteDisposableWallets(
  tx: Transaction,
  accountId: string,
  walletIds: readonly string[],
): Promise<void> {
  if (walletIds.length === 0) return;
  const deleted = await executeRows<{ id: string }>(
    tx,
    sql`
      delete from wallets w
      where w.user_id = ${accountId}
        and w.id = any(${sql.param([...walletIds])}::text[])
        and ${untouchedWallet('w')}
        and not exists (
          select 1 from transactions t where t.user_id = ${accountId} or t.recipient_id = ${accountId}
        )
      returning w.id
    `,
  );
  if (deleted.length !== walletIds.length) {
    throw new ConflictError('A wallet of this account changed during its deletion. Try again.');
  }
}

/**
 * Quote a catalogue identifier for interpolation into raw SQL.
 *
 * `"` is the only character that needs escaping inside a quoted identifier, and
 * doubling it is how Postgres itself does it. The inputs here come from
 * `pg_constraint`, never from a request, so this is defence in depth rather than
 * the boundary — but an unquoted identifier interpolation is exactly the shape a
 * later refactor turns into an injection point.
 */
function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/**
 * Archive an account whose financial history must be retained.
 *
 * `users.account_status = 'archived'` is an EXISTING state with existing
 * meaning: `accountService.resolveEffectiveAccess` resolves an archived account
 * to nothing, so no membership, no application access and no billing authority
 * survives it. Combined with the session revocation the delete path already
 * performs, the account can no longer act.
 *
 * What this deliberately does NOT do is anonymise the profile. Releasing a
 * username, clearing an email and rewriting a display name is a separate
 * decision with its own consequences (a released handle is immediately
 * claimable by somebody else), it belongs to #972 section 12's deletion/export
 * work rather than to the financial-holds question, and doing it here by
 * inference would be the kind of scope creep that is discovered later as data
 * loss. The boundary is stated rather than implied.
 */
async function establishAccountClosureFence(
  accountId: string,
  archive: boolean,
  withinTransaction?: (tx: Transaction) => Promise<void>,
): Promise<void> {
  const revoked: RevokedSession[] = [];
  await getDb().transaction(async (tx) => {
    // Provider-connection creation takes this same row lock before it commits
    // metadata. Whichever operation locks first therefore decides the outcome:
    // the archive sees the new custody row, or the create sees `archived`.
    const [account] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, accountId))
      .limit(1)
      .for('update');
    if (!account) {
      throw new NotFoundError('Account not found');
    }

    // Checkout reservation takes this same account lock BEFORE remote dispatch.
    // This check therefore closes the entire dispatch race, including a lost
    // response with no session ID or a quote that expired afterwards. Such an
    // operation remains held until provider-key recovery proves it terminal;
    // timeout and local expiry are not permission to discard correlation.
    const pendingCheckouts = await pendingCheckoutOperations(tx, account.id);
    if (pendingCheckouts.length)
      throw checkoutPaymentSettling(pendingCheckouts.map((row) => row.id));

    // Product source creation/update takes the same account row lock. Re-read
    // after acquiring it so a concurrent award cannot race the closure fence.
    const liveSources = await tx
      .select({ id: accessSubscriptionSources.id })
      .from(accessSubscriptionSources)
      .where(sql`(${accessSubscriptionSources.payerAccountId} = ${account.id} or ${accessSubscriptionSources.beneficiaryAccountId} = ${account.id})
        and ${accessSubscriptionSources.status} = any(${sql.param([...LIVE_PRODUCT_PLAN_STATUSES])}::text[])`);
    if (liveSources.length) throw subscriptionActive(liveSources.map((row) => row.id));

    const outstandingCustody = await tx
      .select({ id: inferenceProviderConnections.id })
      .from(inferenceProviderConnections)
      .where(
        sql`${inferenceProviderConnections.ownerAccountId} = ${account.id}
          and ${providerCustodyOutstanding}`,
      )
      .orderBy(inferenceProviderConnections.id);
    if (outstandingCustody.length > 0) {
      throw new ConflictError(
        'This account still holds provider credentials. Revoke every connection and wait for Kaana custody acknowledgement before closing it.',
        { providerConnections: outstandingCustody.map((row) => row.id) },
      );
    }

    await tx
      .insert(accountClosureFences)
      .values({ accountId: account.id })
      .onConflictDoNothing({ target: accountClosureFences.accountId });

    if (archive) {
      await tx.update(users).set({ accountStatus: 'archived' }).where(eq(users.id, account.id));
      // An archived account has no access anywhere, so no session may speak as
      // it or be operated by it. Announced once this commits.
      revoked.push(
        ...(await deactivateSessionRows(
          tx,
          or(eq(sessions.userId, account.id), eq(sessions.operatedByUserId, account.id)),
        )),
      );
    }

    if (withinTransaction) await withinTransaction(tx);
  });
  if (archive) {
    announceSessionRevocations(revoked);
    announceUserSessionsRevoked(accountId);
  }
}

/** Fence a retryable self-delete without locking the person out mid-cleanup. */
export async function beginAccountClosure(accountId: string): Promise<void> {
  await establishAccountClosureFence(accountId, false);
}

/** Fence and archive atomically for retained or managed-account closure. */
export async function archiveAccountForRetention(
  accountId: string,
  options: {
    /**
     * Work that must commit if and only if the archive does — the self-delete
     * path records its `account.deleted` event here (OxyHQ/Mention#1169).
     */
    withinTransaction?: (tx: Transaction) => Promise<void>;
  } = {},
): Promise<void> {
  await establishAccountClosureFence(accountId, true, options.withinTransaction);
}

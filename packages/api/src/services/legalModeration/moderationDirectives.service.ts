/**
 * Directives: what Oxy tells an application to do with content the
 * application hosts (`moderation_directives`).
 *
 * {@link issueDirective} is called by Oxy's own flows (a DMCA takedown, an
 * authority order) inside their transaction, so a directive never exists for a
 * decision that rolled back. The application reads them
 * ({@link listDirectives}, a cursor and a reconciliation view of what is in
 * force), acts, and acknowledges ({@link acknowledgeDirective}); the
 * acknowledgement is how Oxy learns who wrote a page it could not see.
 */

import { and, asc, eq, gt, isNull, ne, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type {
  ModerationDirectiveAck,
  ModerationDirectiveAction,
  ModerationDirectiveListResponse,
  ModerationDirectiveView,
} from '@oxy.so/contracts';
import { getDb, type DatabaseOrTransaction, type Transaction } from '../../config/postgres';
import { moderationDirectives, type ModerationDirectiveRow } from '../../db/schema';
import { NotFoundError } from '../../utils/error';

export interface IssueDirectiveInput {
  applicationId: string;
  action: ModerationDirectiveAction;
  entityType: string;
  entityId: string;
  scopeCountries?: readonly string[] | null;
  sourceType: string;
  sourceId: string;
  statementId?: string | null;
  supersedesId?: string | null;
  effectiveAt?: Date;
  expiresAt?: Date | null;
}

/** Write a directive in `tx`. Returns its id (a uuid v7, the feed's cursor). */
export async function issueDirective(
  tx: Transaction,
  input: IssueDirectiveInput,
): Promise<ModerationDirectiveRow> {
  const [row] = await tx
    .insert(moderationDirectives)
    .values({
      applicationId: input.applicationId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      scopeCountries: input.action === 'geo_restrict' ? [...(input.scopeCountries ?? [])] : null,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      statementId: input.statementId ?? null,
      supersedesId: input.supersedesId ?? null,
      effectiveAt: input.effectiveAt ?? new Date(),
      expiresAt: input.expiresAt ?? null,
    })
    .returning();
  if (!row) throw new Error('directive insert returned no row');
  return row;
}

export function directiveView(row: ModerationDirectiveRow): ModerationDirectiveView {
  return {
    id: row.id,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    scopeCountries: row.scopeCountries,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    statementId: row.statementId,
    effectiveAt: row.effectiveAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    supersedesId: row.supersedesId,
    acknowledgedAt: row.ackedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * One application's directives after a cursor, oldest first (`active: false`),
 * or only those still in force (`active: true`): a `restrict` or
 * `geo_restrict` that no later `restore` undoes and that has not expired.
 */
export async function listDirectives(
  applicationId: string,
  options: { after?: string; active?: boolean; limit: number; now?: Date },
): Promise<ModerationDirectiveListResponse> {
  const now = options.now ?? new Date();
  const db = getDb();
  // A directive a later `restore` names is no longer in force.
  const restored = alias(moderationDirectives, 'restored');
  const rows = await db
    .select()
    .from(moderationDirectives)
    .where(
      and(
        eq(moderationDirectives.applicationId, applicationId),
        options.after ? gt(moderationDirectives.id, options.after) : undefined,
        options.active
          ? and(
              ne(moderationDirectives.action, 'restore'),
              or(isNull(moderationDirectives.expiresAt), gt(moderationDirectives.expiresAt, now)),
              notExists(
                db
                  .select({ one: sql`1` })
                  .from(restored)
                  .where(eq(restored.supersedesId, moderationDirectives.id)),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(asc(moderationDirectives.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const last = page.at(-1);
  return {
    directives: page.map(directiveView),
    nextCursor: rows.length > options.limit && last ? last.id : null,
  };
}

/** What an acknowledgement changed, for the flow that waits on it. */
export interface AcknowledgedDirective {
  directive: ModerationDirectiveRow;
  /** False when the directive had already been acknowledged (a retry). */
  first: boolean;
  ack: ModerationDirectiveAck;
  /** Work for after the acknowledgement commits (a CDN purge, a push): a handler appends to it. */
  afterCommit: (() => Promise<void>)[];
}

/**
 * Record an application's answer. Idempotent: a second acknowledgement of the
 * same directive changes nothing and reports `first: false`. 404 for a
 * directive that is not this application's, said exactly like no directive.
 * `afterAck` runs in the same transaction on the first acknowledgement only
 * (the flow that waits on it: the claim that attaches the files, the order
 * that confirms its effect).
 */
export async function acknowledgeDirective(
  applicationId: string,
  directiveId: string,
  ack: ModerationDirectiveAck,
  afterAck?: (tx: Transaction, acknowledged: AcknowledgedDirective) => Promise<void>,
  now: Date = new Date(),
): Promise<AcknowledgedDirective> {
  const acknowledged = await getDb().transaction(async (tx): Promise<AcknowledgedDirective> => {
    const [directive] = await tx
      .select()
      .from(moderationDirectives)
      .where(
        and(
          eq(moderationDirectives.id, directiveId),
          eq(moderationDirectives.applicationId, applicationId),
        ),
      )
      .for('update')
      .limit(1);
    if (!directive) throw new NotFoundError('Directive not found');
    if (directive.ackedAt) return { directive, first: false, ack, afterCommit: [] };
    const [updated] = await tx
      .update(moderationDirectives)
      .set({
        ackedAt: now,
        ack: {
          outcome: ack.outcome,
          appliedAt: ack.appliedAt ?? null,
          authorUserId: ack.author?.userId ?? null,
          fileIds: ack.files.map((file) => file.fileId),
        },
      })
      .where(and(eq(moderationDirectives.id, directiveId), isNull(moderationDirectives.ackedAt)))
      .returning();
    if (!updated) return { directive, first: false, ack, afterCommit: [] };
    const acknowledged: AcknowledgedDirective = {
      directive: updated,
      first: true,
      ack,
      afterCommit: [],
    };
    if (afterAck) await afterAck(tx, acknowledged);
    return acknowledged;
  });
  for (const work of acknowledged.afterCommit) await work();
  return acknowledged;
}

/** Unacknowledged directives older than `olderThan`: the ones a sweep alarms about. */
export async function countStaleDirectives(
  olderThan: Date,
  db: DatabaseOrTransaction = getDb(),
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(moderationDirectives)
    .where(
      and(
        isNull(moderationDirectives.ackedAt),
        sql`${moderationDirectives.createdAt} < ${olderThan}`,
      ),
    );
  return row?.count ?? 0;
}

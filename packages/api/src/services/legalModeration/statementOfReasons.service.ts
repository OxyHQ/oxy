/**
 * Statements of reasons (DSA art. 17): the one writer of
 * `statements_of_reasons`, and what it delivers.
 *
 * {@link createStatement} stores the statement, appends nothing to it later
 * (the table is immutable), and — in the SAME transaction — queues what tells
 * the person: an in-app notification (`notifications`, type `system`, the
 * deep link to the statement or its appeal screen) and an email
 * (`moderation_mail_outbox`). A statement therefore never exists unannounced,
 * and nothing is announced for one that rolled back. The push to the person's
 * devices follows the commit, best effort.
 *
 * A statement's `notice` can hold the telling back: an authority order may
 * forbid it (`withheld`) or delay it (`delayed`, released by
 * {@link releaseDelayedStatements} at `deliver_after`, or early by
 * {@link releaseStatementNotice}). The statement is stored either way.
 *
 * What happens to a statement afterwards is an append-only event
 * ({@link appendStatementEvent}): a contest opened, decided, the restriction
 * lifted. Each tells the person too.
 */

import crypto from 'node:crypto';
import { and, desc, eq, inArray, isNotNull, lte, sql } from '@oxy.so/db/drizzle';
import {
  STATEMENT_ERROR_CODES,
  STATEMENT_STANDARD_REDRESS,
  type StatementContestHandler,
  type StatementContestKind,
  type StatementCreatedResponse,
  type StatementEventCreate,
  type StatementEventView,
  type StatementListResponse,
  type StatementNoticeMode,
  type StatementOfReasonsCreate,
  type StatementRedressView,
  type StatementView,
  statementAppealUrl,
  statementPageUrl,
} from '@oxy.so/contracts';
import { qualified, uuidv7 } from '@oxy.so/db';
import { getDb, type DatabaseOrTransaction, type Transaction } from '../../config/postgres';
import {
  notifications,
  type StatementContestRecord,
  type StatementOfReasonsEventRow,
  type StatementOfReasonsRow,
  statementOfReasonsEvents,
  statementsOfReasons,
  users,
} from '../../db/schema';
import { ApiError, BadRequestError, NotFoundError } from '../../utils/error';
import { logger } from '../../utils/logger';
import { pushSystemNotification } from '../systemNotificationPush.service';
import { queueModerationMail } from './moderationMail.service';
import {
  statementEmail,
  statementEventEmail,
  statementNotificationText,
  type StatementTextInput,
} from './statementText';

const DAY_MS = 24 * 60 * 60 * 1000;
const REFERENCE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const REFERENCE_ATTEMPTS = 5;

/**
 * How long a person can contest a decision: six months (DSA art. 20(1) leaves
 * the internal complaint open at least that long).
 */
export const STATEMENT_APPEAL_WINDOW_DAYS = 183;

/** `SOR-XXXX-XXXX`, Crockford base32 (40 random bits). */
export function newStatementReference(): string {
  const chars = [...crypto.randomBytes(8)].map((byte) => REFERENCE_ALPHABET[byte % 32]).join('');
  return `SOR-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

/** Canonical JSON: object keys sorted, so a reordered request digests the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function requestDigest(input: unknown): string {
  return crypto.createHash('sha256').update(canonical(input)).digest('hex');
}

export interface CreateStatementOptions {
  /** The first-party application writing it (`req.serviceApp.appId`); null when Oxy's own flow does. */
  sourceApplicationId: string | null;
  /** Oxy's own flows only: may carry a counter-notice contest (the form's URL is theirs to give). */
  internal?: boolean;
  /** Oxy's own flows only: the contest URL of a `counter_notice`. */
  counterNoticeUrl?: string;
  /** Required for an authority decision: who to take it to. */
  authority?: { name: string; memberState: string };
  /** How the person is told; an authority order may forbid or delay it. */
  notice?: { mode: StatementNoticeMode; deliverAfter?: Date };
  /** The `content_ref.applicationId`: the application the content lives in, when not Oxy Files. */
  contentApplicationId?: string | null;
  now?: Date;
}

function conflict(): ApiError {
  return new ApiError(
    409,
    'This idempotency key was already used for a different statement.',
    STATEMENT_ERROR_CODES.idempotencyConflict,
  );
}

function redressFor(
  contestKind: StatementContestKind,
  url: string | null,
  authority: { name: string; memberState: string } | undefined,
): StatementRedressView[] {
  const own: StatementRedressView[] = [];
  if (contestKind === 'jury_appeal') {
    own.push({
      kind: 'internal_appeal',
      text: 'You can ask a jury of people to look at this decision again. It is free and does not take away any other right.',
      url,
      authority: null,
      memberState: null,
    });
  } else if (contestKind === 'counter_notice') {
    own.push({
      kind: 'counter_notice',
      text: 'If you believe the content was removed by mistake or misidentification you can send a counter-notice (17 U.S.C. § 512(g)). Unless the claimant starts a court action first, the content is restored 10 to 14 business days after we receive it.',
      url,
      authority: null,
      memberState: null,
    });
  } else if (contestKind === 'authority_redress') {
    if (!authority) throw new Error('An authority statement names the authority');
    own.push({
      kind: 'authority',
      text: `This decision was taken on the order of ${authority.name} (${authority.memberState}). Oxy cannot review it. To challenge it, contact ${authority.name} or bring an action before a competent court in ${authority.memberState}.`,
      url: null,
      authority: authority.name,
      memberState: authority.memberState,
    });
  }
  const outOfCourt: StatementRedressView = {
    kind: 'out_of_court',
    text: STATEMENT_STANDARD_REDRESS.out_of_court,
    url: null,
    authority: null,
    memberState: null,
  };
  const court: StatementRedressView = {
    kind: 'court',
    text: STATEMENT_STANDARD_REDRESS.court,
    url: null,
    authority: null,
    memberState: null,
  };
  // An authority's order is not a provider decision: art. 21 settlement does not reach it.
  return contestKind === 'authority_redress' ? [...own, court] : [...own, outOfCourt, court];
}

function textInputOf(row: StatementOfReasonsRow): StatementTextInput {
  return {
    reference: row.reference,
    restrictionType: row.restrictionType,
    decisionBasis: row.decisionBasis,
    detectionAutomated: row.detectionAutomated,
    decisionAutomated: row.decisionAutomated,
    groundKind: row.groundKind,
    groundCode: row.groundCode,
    legalGround: row.legalGround,
    termsGround: row.termsGround,
    facts: row.facts,
    contentSummary: row.contentSummary,
    territorialScope: row.territorialScope,
    effectiveAt: row.effectiveAt,
    expiresAt: row.expiresAt,
    redress: row.redress,
    contestUrl: row.contest.url,
  };
}

/** What a delivery reported, for the creation response. */
export interface DeliveryOutcome {
  inApp: boolean;
  email: 'queued' | 'no_address' | 'withheld';
  notificationId: string | null;
  push: { notificationId: string; title: string; message: string } | null;
}

async function accountOf(db: DatabaseOrTransaction, userId: string) {
  const [account] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return account ?? null;
}

/**
 * Tell the person: the in-app notification and the email, in `db`'s
 * transaction. `entityId` is the statement or event id, so each distinct thing
 * notifies once.
 */
/** Tell an account something that is not a statement itself: the notification and the email. */
export async function deliver(
  db: DatabaseOrTransaction,
  input: {
    userId: string;
    statementId: string;
    entityId: string;
    reference: string;
    title: string;
    message: string;
    url: string;
    email: {
      subject: string;
      paragraphs: string[];
      purpose: 'statement_of_reasons' | 'statement_event' | 'authority_order_user_notice';
    };
    sendAfter?: Date;
  },
): Promise<DeliveryOutcome> {
  const account = await accountOf(db, input.userId);
  if (!account) return { inApp: false, email: 'no_address', notificationId: null, push: null };
  const [notification] = await db
    .insert(notifications)
    .values({
      recipientId: input.userId,
      // A `system` notification is about the recipient's own account: the actor is the recipient.
      actorId: input.userId,
      type: 'system',
      entityId: input.entityId,
      entityType: 'app',
      title: input.title,
      message: input.message,
      url: input.url,
    })
    .onConflictDoNothing()
    .returning({ id: notifications.id });
  let email: DeliveryOutcome['email'] = 'no_address';
  if (account.email) {
    await queueModerationMail(db, {
      purpose: input.email.purpose,
      subject: input.email.subject,
      paragraphs: input.email.paragraphs,
      subjectType: 'statement',
      subjectRefId: input.statementId,
      toUserId: input.userId,
      sendAfter: input.sendAfter,
    });
    email = 'queued';
  }
  return {
    inApp: notification !== undefined,
    email,
    notificationId: notification?.id ?? null,
    push: notification
      ? { notificationId: notification.id, title: input.title, message: input.message }
      : null,
  };
}

export function pushAfterCommit(userId: string, push: DeliveryOutcome['push']): void {
  if (!push) return;
  void pushSystemNotification({
    notificationId: push.notificationId,
    recipientId: userId,
    title: push.title,
    message: push.message,
  });
}

async function deliverStatement(
  db: DatabaseOrTransaction,
  row: StatementOfReasonsRow,
): Promise<DeliveryOutcome> {
  if (!row.subjectUserId)
    return { inApp: false, email: 'no_address', notificationId: null, push: null };
  const text = statementNotificationText(textInputOf(row));
  const email = statementEmail(textInputOf(row));
  return deliver(db, {
    userId: row.subjectUserId,
    statementId: row.id,
    entityId: row.id,
    reference: row.reference,
    title: text.title,
    message: text.message,
    url: row.contest.url ?? statementPageUrl(row.reference),
    email: { ...email, purpose: 'statement_of_reasons' },
  });
}

function responseOf(
  row: StatementOfReasonsRow,
  delivery: DeliveryOutcome | null,
  replayed: boolean,
) {
  const response: StatementCreatedResponse = {
    id: row.id,
    reference: row.reference,
    contest: { kind: row.contest.kind, handler: row.contest.handler, url: row.contest.url },
    delivery: delivery
      ? { inApp: delivery.inApp, email: delivery.email }
      : { inApp: false, email: 'withheld' },
    replayed,
  };
  return response;
}

function validateContest(input: StatementOfReasonsCreate, options: CreateStatementOptions): void {
  const { contest } = input;
  if (contest.kind === 'counter_notice' && !options.internal) {
    throw new BadRequestError('Only Oxy’s own flows carry a counter-notice');
  }
  if (contest.kind === 'authority_redress' && !options.authority) {
    throw new BadRequestError('An authority decision names the authority');
  }
  if (contest.handler === 'application') {
    if (contest.kind !== 'jury_appeal') {
      throw new BadRequestError('Only a jury appeal is handled by an application');
    }
    if (options.sourceApplicationId === null) {
      throw new BadRequestError('Oxy’s own jury appeals are handled by Oxy');
    }
  }
  if (contest.url !== undefined && !options.internal) {
    throw new BadRequestError('The contest URL is built by Oxy');
  }
}

/**
 * Write a statement and tell the person. Idempotent on
 * `(sourceApplicationId, idempotencyKey)`; pass `tx` to make it part of a
 * larger transaction (the notification push then follows the caller's commit —
 * the caller calls {@link afterStatementCommitted} with the result).
 */
export async function createStatement(
  input: StatementOfReasonsCreate,
  options: CreateStatementOptions,
  tx?: Transaction,
): Promise<StatementCreatedResponse & { pushed?: () => void }> {
  validateContest(input, options);
  const now = options.now ?? new Date();
  const digest = requestDigest({ ...input, $: options.sourceApplicationId });

  const run = async (db: DatabaseOrTransaction) => {
    const subject = await accountOf(db, input.subjectUserId);
    if (!subject) {
      throw new ApiError(404, 'No such account.', STATEMENT_ERROR_CODES.subjectNotFound);
    }

    const existing = async () => {
      const [row] = await db
        .select()
        .from(statementsOfReasons)
        .where(
          and(
            sql`coalesce(${statementsOfReasons.sourceApplicationId}, '') = ${options.sourceApplicationId ?? ''}`,
            eq(statementsOfReasons.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1);
      return row;
    };
    const replay = await existing();
    if (replay) {
      if (replay.requestDigest !== digest) throw conflict();
      return { response: responseOf(replay, null, true), push: null as DeliveryOutcome['push'] };
    }

    const effectiveAt = input.effectiveAt ? new Date(input.effectiveAt) : now;
    const contestKind = input.contest.kind;
    const handler: StatementContestHandler = input.contest.handler;
    const notice = options.notice ?? { mode: 'deliver' as const };
    for (let attempt = 1; ; attempt += 1) {
      const id = uuidv7();
      const reference = newStatementReference();
      const url =
        contestKind === 'jury_appeal'
          ? statementAppealUrl(id)
          : contestKind === 'counter_notice'
            ? (options.counterNoticeUrl ?? null)
            : null;
      const contest: StatementContestRecord = {
        kind: contestKind,
        handler,
        url,
        deadlineAt:
          contestKind === 'jury_appeal'
            ? (input.contest.deadlineAt ??
              new Date(effectiveAt.getTime() + STATEMENT_APPEAL_WINDOW_DAYS * DAY_MS).toISOString())
            : null,
        reference: input.contest.reference ?? null,
      };
      const [row] = await db
        .insert(statementsOfReasons)
        .values({
          id,
          reference,
          sourceApplicationId: options.sourceApplicationId,
          idempotencyKey: input.idempotencyKey,
          requestDigest: digest,
          subjectUserId: input.subjectUserId,
          restrictionType: input.restrictionType,
          trigger: input.trigger,
          decisionBasis: input.decisionBasis,
          detectionAutomated: input.detectionAutomated,
          decisionAutomated: input.decisionAutomated,
          groundKind: input.ground.kind,
          groundCode: input.ground.code,
          legalGround: input.ground.kind === 'illegal_content' ? input.ground.legal : null,
          termsGround: input.ground.kind === 'terms_violation' ? input.ground.terms : null,
          facts: input.facts,
          contentSummary: input.content?.summary ?? null,
          contentRef: input.content
            ? {
                applicationId: options.contentApplicationId ?? options.sourceApplicationId,
                entityType: input.content.entityType,
                entityId: input.content.entityId,
                fileIds: input.content.fileIds,
              }
            : null,
          territorialScope: input.territorialScope,
          effectiveAt,
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          contest,
          redress: redressFor(contestKind, url, options.authority),
          sourceType: input.sourceType,
          sourceId: input.sourceId,
          notice: notice.mode,
          deliverAfter: notice.mode === 'delayed' ? (notice.deliverAfter ?? null) : null,
          language: input.language,
          createdAt: now,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) {
        // The idempotency key was taken between the read and the write, or the reference collided.
        const raced = await existing();
        if (raced) {
          if (raced.requestDigest !== digest) throw conflict();
          return { response: responseOf(raced, null, true), push: null as DeliveryOutcome['push'] };
        }
        if (attempt < REFERENCE_ATTEMPTS) continue;
        throw new Error('A statement reference could not be generated');
      }
      const delivery = notice.mode === 'deliver' ? await deliverStatement(db, row) : null;
      return { response: responseOf(row, delivery, false), push: delivery?.push ?? null };
    }
  };

  const { response, push } = tx
    ? await run(tx)
    : await getDb().transaction(async (inner) => run(inner));
  const pushed = () => pushAfterCommit(input.subjectUserId, push);
  if (!tx) pushed();
  logger.info('[Statements] Statement written', {
    statementId: response.id,
    trigger: input.trigger,
    basis: input.decisionBasis,
    replayed: response.replayed,
  });
  return tx ? { ...response, pushed } : response;
}

/** A statement's events, oldest first. */
async function eventsOf(
  db: DatabaseOrTransaction,
  statementIds: readonly string[],
): Promise<Map<string, StatementOfReasonsEventRow[]>> {
  const byStatement = new Map<string, StatementOfReasonsEventRow[]>();
  if (statementIds.length === 0) return byStatement;
  const rows = await db
    .select()
    .from(statementOfReasonsEvents)
    .where(inArray(statementOfReasonsEvents.statementId, [...statementIds]))
    .orderBy(statementOfReasonsEvents.createdAt, statementOfReasonsEvents.id);
  for (const row of rows) {
    const list = byStatement.get(row.statementId) ?? [];
    list.push(row);
    byStatement.set(row.statementId, list);
  }
  return byStatement;
}

function viewOf(
  row: StatementOfReasonsRow,
  events: readonly StatementOfReasonsEventRow[],
  viewer: { applicationId: string | null },
  now: Date,
): StatementView {
  const contested = events.some((event) => event.type === 'contest_opened');
  const open = row.contest.deadlineAt === null || new Date(row.contest.deadlineAt) > now;
  const isWriter =
    viewer.applicationId !== null && row.sourceApplicationId === viewer.applicationId;
  return {
    id: row.id,
    reference: row.reference,
    restrictionType: row.restrictionType,
    trigger: row.trigger,
    decisionBasis: row.decisionBasis,
    detectionAutomated: row.detectionAutomated,
    decisionAutomated: row.decisionAutomated,
    ground: {
      kind: row.groundKind,
      code: row.groundCode,
      legal: row.legalGround,
      terms: row.termsGround,
    },
    facts: row.facts,
    contentSummary: row.contentSummary,
    content: row.contentRef,
    territorialScope: row.territorialScope,
    effectiveAt: row.effectiveAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    contest: {
      kind: row.contest.kind,
      handler: row.contest.handler,
      url: row.contest.url,
      deadlineAt: row.contest.deadlineAt,
      reference: isWriter ? (row.contest.reference ?? null) : null,
      appealable:
        row.contest.kind === 'jury_appeal' && row.contest.handler === 'oxy' && open && !contested,
    },
    redress: row.redress,
    notice: row.notice,
    language: row.language,
    events: events.map(
      (event): StatementEventView => ({
        id: event.id,
        type: event.type,
        data: event.data,
        createdAt: event.createdAt.toISOString(),
      }),
    ),
    createdAt: row.createdAt.toISOString(),
  };
}

export type StatementViewer =
  { kind: 'subject'; userId: string } | { kind: 'application'; applicationId: string };

/**
 * One statement as `viewer` may read it, or 404: the person it is about, or the
 * application that wrote it. A statement whose notice is withheld or delayed is
 * not shown to the person yet.
 */
export async function getStatementView(
  id: string,
  viewer: StatementViewer,
  now: Date = new Date(),
): Promise<StatementView> {
  const db = getDb();
  const [row] = await db
    .select()
    .from(statementsOfReasons)
    .where(eq(statementsOfReasons.id, id))
    .limit(1);
  if (!row) throw new NotFoundError('Statement not found');
  const events = (await eventsOf(db, [row.id])).get(row.id) ?? [];
  if (viewer.kind === 'subject') {
    if (row.subjectUserId !== viewer.userId) throw new NotFoundError('Statement not found');
    if (!noticeReleased(row, events, now)) throw new NotFoundError('Statement not found');
    return viewOf(row, events, { applicationId: null }, now);
  }
  if (row.sourceApplicationId !== viewer.applicationId) {
    throw new NotFoundError('Statement not found');
  }
  return viewOf(row, events, { applicationId: viewer.applicationId }, now);
}

function noticeReleased(
  row: StatementOfReasonsRow,
  events: readonly StatementOfReasonsEventRow[],
  now: Date,
): boolean {
  if (row.notice === 'deliver') return true;
  if (events.some((event) => event.type === 'notice_released')) return true;
  return row.notice === 'delayed' && row.deliverAfter !== null && row.deliverAfter <= now;
}

interface ListCursor {
  t: number;
  id: string;
}

function decodeCursor(raw: string): ListCursor {
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<ListCursor>;
    if (typeof value.t === 'number' && typeof value.id === 'string')
      return { t: value.t, id: value.id };
  } catch {
    // fall through
  }
  throw new BadRequestError('Invalid cursor');
}

/** A person's statements, newest first; the ones whose notice is still held back are left out. */
export async function listStatementViews(
  userId: string,
  options: { limit: number; cursor?: string; now?: Date },
): Promise<StatementListResponse> {
  const now = options.now ?? new Date();
  const db = getDb();
  const cursor = options.cursor ? decodeCursor(options.cursor) : undefined;
  const rows = await db
    .select()
    .from(statementsOfReasons)
    .where(
      and(
        eq(statementsOfReasons.subjectUserId, userId),
        cursor
          ? sql`(${statementsOfReasons.createdAt}, ${statementsOfReasons.id}) < (${new Date(cursor.t).toISOString()}::timestamptz, ${cursor.id}::text)`
          : undefined,
      ),
    )
    .orderBy(desc(statementsOfReasons.createdAt), desc(statementsOfReasons.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const events = await eventsOf(
    db,
    page.map((row) => row.id),
  );
  const last = page.at(-1);
  return {
    statements: page
      .filter((row) => noticeReleased(row, events.get(row.id) ?? [], now))
      .map((row) => viewOf(row, events.get(row.id) ?? [], { applicationId: null }, now)),
    nextCursor:
      rows.length > options.limit && last
        ? Buffer.from(JSON.stringify({ t: last.createdAt.getTime(), id: last.id })).toString(
            'base64url',
          )
        : null,
  };
}

/**
 * Append an event to a statement and tell the person. `actor` is the
 * application writing it (must have written the statement) or `null` for
 * Oxy's own flows. Idempotent on `(statement, idempotencyKey)`.
 */
export async function appendStatementEvent(
  statementId: string,
  event:
    | StatementEventCreate
    | { idempotencyKey: string; type: 'notice_released'; data: Record<string, never> },
  actor: { applicationId: string | null },
  now: Date = new Date(),
): Promise<{ id: string; replayed: boolean }> {
  const outcome = await getDb().transaction(async (tx) => {
    const [statement] = await tx
      .select()
      .from(statementsOfReasons)
      .where(eq(statementsOfReasons.id, statementId))
      .limit(1);
    if (!statement) throw new NotFoundError('Statement not found');
    if (actor.applicationId !== null && statement.sourceApplicationId !== actor.applicationId) {
      throw new NotFoundError('Statement not found');
    }
    const [created] = await tx
      .insert(statementOfReasonsEvents)
      .values({
        statementId,
        type: event.type,
        idempotencyKey: event.idempotencyKey,
        data: { ...event.data },
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning();
    if (!created) {
      const [existing] = await tx
        .select({ id: statementOfReasonsEvents.id })
        .from(statementOfReasonsEvents)
        .where(
          and(
            eq(statementOfReasonsEvents.statementId, statementId),
            eq(statementOfReasonsEvents.idempotencyKey, event.idempotencyKey),
          ),
        )
        .limit(1);
      return {
        id: existing?.id ?? '',
        replayed: true,
        push: null as DeliveryOutcome['push'],
        userId: null as string | null,
      };
    }
    if (!statement.subjectUserId) {
      return { id: created.id, replayed: false, push: null, userId: null };
    }
    // A withheld or delayed notice stays unsaid: only a release tells the person.
    if (
      event.type !== 'notice_released' &&
      !noticeReleased(statement, (await eventsOf(tx, [statementId])).get(statementId) ?? [], now)
    ) {
      return { id: created.id, replayed: false, push: null, userId: null };
    }
    const mail = statementEventEmail(
      statement.reference,
      event.type === 'contest_decided'
        ? {
            type: 'contest_decided',
            outcome: event.data.outcome ?? 'inconclusive',
            ...(event.data.factsSummary ? { factsSummary: event.data.factsSummary } : {}),
          }
        : { type: event.type },
    );
    const delivery = await deliver(tx, {
      userId: statement.subjectUserId,
      statementId,
      entityId: created.id,
      reference: statement.reference,
      title: mail.title,
      message: mail.message,
      url: statement.contest.url ?? statementPageUrl(statement.reference),
      email: { subject: mail.subject, paragraphs: mail.paragraphs, purpose: 'statement_event' },
    });
    return {
      id: created.id,
      replayed: false,
      push: delivery.push,
      userId: statement.subjectUserId,
    };
  });
  if (outcome.userId) pushAfterCommit(outcome.userId, outcome.push);
  return { id: outcome.id, replayed: outcome.replayed };
}

/**
 * Deliver a statement whose notice was held back: write the notification and
 * the email now, and record `notice_released`. For an authority that lifted its
 * prohibition (`POST /authority-orders/:id/release-notice`) and for the sweep
 * that releases a delayed one.
 */
export async function releaseStatementNotice(
  statementId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const outcome = await getDb().transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(statementsOfReasons)
      .where(eq(statementsOfReasons.id, statementId))
      .for('update')
      .limit(1);
    if (!row || row.notice === 'deliver' || !row.subjectUserId) return null;
    const [released] = await tx
      .insert(statementOfReasonsEvents)
      .values({
        statementId,
        type: 'notice_released',
        idempotencyKey: 'notice_released',
        data: {},
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: statementOfReasonsEvents.id });
    if (!released) return null;
    const delivery = await deliverStatement(tx, row);
    return { userId: row.subjectUserId, push: delivery.push };
  });
  if (!outcome) return false;
  pushAfterCommit(outcome.userId, outcome.push);
  return true;
}

/**
 * The sweep's job: release every delayed statement whose `deliver_after` has
 * passed. Returns how many it released.
 */
export async function releaseDelayedStatements(
  now: Date = new Date(),
  limit = 100,
): Promise<number> {
  const due = await getDb()
    .select({ id: statementsOfReasons.id })
    .from(statementsOfReasons)
    .where(
      and(
        eq(statementsOfReasons.notice, 'delayed'),
        isNotNull(statementsOfReasons.deliverAfter),
        lte(statementsOfReasons.deliverAfter, now),
        sql`not exists (select 1 from ${statementOfReasonsEvents} e where e.statement_id = ${qualified(statementsOfReasons.id)} and e.type = 'notice_released')`,
      ),
    )
    .orderBy(statementsOfReasons.deliverAfter)
    .limit(limit);
  let released = 0;
  for (const row of due) {
    if (await releaseStatementNotice(row.id, now)) released += 1;
  }
  return released;
}

/** The statements an event of this kind produced, for audit joins and tests. */
export async function findStatementsBySource(
  sourceType: string,
  sourceId: string,
): Promise<StatementOfReasonsRow[]> {
  return getDb()
    .select()
    .from(statementsOfReasons)
    .where(
      and(
        eq(statementsOfReasons.sourceType, sourceType),
        eq(statementsOfReasons.sourceId, sourceId),
      ),
    )
    .orderBy(statementsOfReasons.createdAt);
}

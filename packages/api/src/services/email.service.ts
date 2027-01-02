/**
 * Email Service
 *
 * Core business logic for the Oxy email system. Handles mailbox provisioning,
 * message CRUD, quota enforcement, search, and user lifecycle.
 *
 * Email addresses are always derived: {username}@oxy.so — never stored independently.
 */

import { INBOX_APPLICATION_ID } from '../config/inboxInference';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  not,
  notInArray,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from '@oxy.so/db/drizzle';
import type {
  EmailFilterActionType,
  EmailFilterConditionField,
  EmailFilterConditionOperator,
  MessageCardType,
} from '@oxy.so/contracts';
import { safeFetch, SsrfRejection } from '@oxy.so/core/server';
import { isUniqueViolation } from '@oxy.so/db';
import { publicColumns } from '@oxy.so/db/assert';
import {
  getDb,
  type Database,
  type DatabaseOrTransaction,
  type Transaction,
} from '../config/postgres';
import { bundles } from '../db/schema/bundles';
import { contacts } from '../db/schema/contacts';
import {
  type EMAIL_FILTER_ACTION_TYPES,
  emailFilterActions,
} from '../db/schema/emailFilterActions';
import {
  type EMAIL_FILTER_CONDITION_FIELDS,
  type EMAIL_FILTER_CONDITION_OPERATORS,
  emailFilterConditions,
} from '../db/schema/emailFilterConditions';
import { emailFilters, incompleteEmailFilters } from '../db/schema/emailFilters';
import { emailTemplates } from '../db/schema/emailTemplates';
import { labels as labelsTable } from '../db/schema/labels';
import {
  emailUnsubscribedSenders,
  type EmailUnsubscribeMethod,
} from '../db/schema/emailUnsubscribedSenders';
import { mailboxes } from '../db/schema/mailboxes';
import { messageAttachments, type MessageAttachment } from '../db/schema/messageAttachments';
import { messageRecipients } from '../db/schema/messageRecipients';
import { messages, type EmailAddress, type MessageHighlight } from '../db/schema/messages';
import {
  type MESSAGES_PROTECTED_COLUMNS,
  PROTECTED_COLUMNS_BY_TABLE,
} from '../db/schema/protectedColumns';
import { reminders } from '../db/schema/reminders';
import { billingSubscriptions } from '../db/schema/billingSubscriptions';
import { users } from '../db/schema/users';
import { SYSTEM_LABELS, isSystemLabel, isSystemLabelId } from '../constants/systemLabels';
import { getAvatarPathsBatch } from './senderAvatar.service';
import { resolveFolderCounts, storedMail } from './folderCounts';
import {
  DEFAULT_MAILBOXES,
  EMAIL_QUOTAS,
  EMAIL_DOMAIN,
  INBOX_PLUS_EMAIL_TIER,
  type EmailPlan,
  extractUsername,
  resolveEmailAddress,
  type SubscriptionTier,
  supportAddressOf,
} from '../config/email.config';
import { logger } from '../utils/logger';
import { hasInboxPlus } from './inboxPlusAccess.service';
import { ConflictError, NotFoundError, BadRequestError } from '../utils/error';
import userCache from '../utils/userCache';
import { mapWithConcurrency } from '../utils/mapWithConcurrency';
import { accountNameParts, type NameParts, resolveEmailFromName } from '../utils/displayName';
import { accountNameColumns } from '../utils/publicUserProjection';
import { renderWelcomeEmail } from './welcomeEmail';
import { createHash, randomUUID } from 'node:crypto';
import { aiLabelingService } from './aiLabeling.service';
import { cardExtractionService } from './cardExtraction.service';
import { smtpOutbound } from './smtp.outbound';
import { acceptOutboundMessage, deliverClaimed } from './emailDelivery.service';
import { sendInboxEmailPush } from './emailPushDelivery.service';
import {
  buildSnippet,
  emitEmailChanged,
  emitEmailChangedMany,
  emitEmailNew,
} from './inboxRealtime';
import {
  assignThread,
  rethread,
  rethreadAfterDelete,
  threadKeysDiffer,
  threadKeysOf,
  withThreadLock,
} from './emailThreading';
import {
  adoptScheduledClaim,
  cancelScheduledClaims,
  claimSend,
  countDeliveriesSince,
  findSendClaim,
  inClaimTransaction,
  isWaitingScheduledClaim,
  linkOutboxToMessage,
  loadMessageDeliveries,
  recordScheduledCancelled,
  toMessageDelivery,
  type MessageDeliveryDto,
} from './emailOutbox.service';
import { parseInboundMime } from './inboundMime';
import { OXY_SENT_ID_HEADER } from './relayMessageId';
import { assetService } from './assetServiceSingleton';
import { findLiveFileBySha256ForOwner } from './fileRepository';
import {
  idempotentMessageId,
  refuseReusedSendKey,
  type SentUnderKey,
  type SentUnderKeyState,
} from './emailIdempotency';
import type { emailOutbox, EmailOutboxPayload } from '../db/schema/emailOutbox';
import { emailSavedSearches, type SavedEmailSearchFilters } from '../db/schema/emailSavedSearches';
import { enqueueInboxMessageEvents, enqueueSupportEmailEvent } from '../capabilities/inbox.events';

const MAX_STRUCTURED_SEARCH_FILTER_LENGTH = 128;
/**
 * The `statement_timeout` on the two search queries.
 *
 * It is a DoS guard on a user-supplied search, not an optimisation.
 * `SET LOCAL` needs a transaction — which is why both the
 * page and the count run inside one.
 */
const EMAIL_SEARCH_MAX_TIME_MS = 5_000;

/**
 * Attachments of one inbound message uploaded at a time. Each is a hash, a
 * file-manager write and an S3 put; a message with a dozen of them used to
 * pay for them one after another.
 */
const INBOUND_UPLOAD_CONCURRENCY = 4;

/** The rolling window {@link EmailService.getDailySendCount} counts sends over. */
const DAILY_SEND_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Rows loaded per page when sweeping every message of a user or mailbox. */
const ATTACHMENT_SWEEP_PAGE_SIZE = 500;

type EmailPageCursor =
  | { version: 1; kind: 'messages'; pinned: boolean; date: string; id: string }
  | { version: 1; kind: 'search'; rank: number; date: string; id: string };

/**
 * The order every message list is read in: pinned first, then newest, with
 * the id as the tiebreak a keyset cursor needs.
 *
 * Spelled `desc nulls last` because that is how the listing indexes are built
 * (`messages_user_id_mailbox_id_pinned_date_id_idx`). Drizzle's `desc()`
 * renders a bare `desc`, which Postgres reads as `desc nulls FIRST`: no index
 * here matches it, so the planner fetched and sorted every row of the folder
 * before applying the LIMIT. Matched, the index gives `(pinned, date)` and
 * only the id ties within each are sorted, as far as the LIMIT reaches. All
 * three columns are NOT NULL, so the rows come back in exactly the same order
 * either way.
 */
export const MESSAGE_LIST_ORDER: readonly SQL[] = [
  sql`${messages.pinned} desc nulls last`,
  sql`${messages.date} desc nulls last`,
  sql`${messages.id} desc nulls last`,
];

/**
 * The rows strictly after `cursor` in {@link MESSAGE_LIST_ORDER}, as ONE row
 * comparison. It is the same set as the OR-chain
 * `pinned < p or (pinned = p and (date < d or (date = d and id < i)))` — the
 * three are NOT NULL, so no NULL can make a row comparison unknown — but an
 * index scan can start at the cursor instead of filtering its way there.
 */
export function messageListAfter(cursor: { pinned: boolean; date: string; id: string }): SQL {
  return sql`(${messages.pinned}, ${messages.date}, ${messages.id}) < (${sql.param(
    cursor.pinned,
    messages.pinned,
  )}, ${sql.param(new Date(cursor.date), messages.date)}, ${sql.param(cursor.id, messages.id)})`;
}

function encodeEmailPageCursor(cursor: EmailPageCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeEmailPageCursor(value: string, kind: EmailPageCursor['kind']): EmailPageCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw new BadRequestError('Invalid email pagination cursor');
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as { version?: unknown }).version !== 1 ||
    (parsed as { kind?: unknown }).kind !== kind
  ) {
    throw new BadRequestError('Invalid email pagination cursor');
  }

  const candidate = parsed as Record<string, unknown>;
  if (
    typeof candidate.date !== 'string' ||
    Number.isNaN(Date.parse(candidate.date)) ||
    typeof candidate.id !== 'string' ||
    candidate.id.length === 0
  ) {
    throw new BadRequestError('Invalid email pagination cursor');
  }
  if (kind === 'messages') {
    if (typeof candidate.pinned !== 'boolean')
      throw new BadRequestError('Invalid email pagination cursor');
    return parsed as EmailPageCursor;
  }
  if (typeof candidate.rank !== 'number' || !Number.isFinite(candidate.rank)) {
    throw new BadRequestError('Invalid email pagination cursor');
  }
  return parsed as EmailPageCursor;
}

/**
 * Reject an overlong structured search filter (from/to/subject).
 *
 * The 400 is a documented contract, so the length check survives. The regex
 * escaping that used to live here does NOT: the ported query matches with
 * `strpos`, which has no metacharacter language at all, so there is nothing
 * left to neutralize and no escaping routine to get wrong.
 */
export function normalizeStructuredSearchFilter(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (value.length > MAX_STRUCTURED_SEARCH_FILTER_LENGTH) {
    throw new BadRequestError(
      `Search filters must be ${MAX_STRUCTURED_SEARCH_FILTER_LENGTH} characters or fewer`,
    );
  }
  return value;
}

/**
 * Case-insensitive substring containment of a literal.
 *
 * `strpos` rather than `ilike`: a LIKE pattern would need its own escaping for
 * `%`, `_` and `\`, which is a second escaping routine to get wrong for no gain.
 * Neither form can use an index here, exactly as the regex could not.
 */
function containsInsensitive(column: SQLWrapper, needle: string): SQL {
  return sql`strpos(lower(${column}), lower(${needle})) > 0`;
}

/**
 * A `text[]` built from bound parameters.
 *
 * A raw JS array interpolated into `sql` renders as a ROW constructor —
 * `($1, $2, $3)`, not an array — so `= any(${ids}::text[])` fails with
 * `op ANY/ALL (array) requires array on right side` and `<> all(...)` the same
 * way. Each element is bound individually and wrapped in `array[…]`; an empty
 * list is the empty array rather than `array[]`, which Postgres cannot type.
 */
function textArray(values: readonly string[]): SQL {
  if (values.length === 0) return sql`'{}'::text[]`;
  return sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;
}

// ─── Label references ──────────────────────────────────────────────

/** The case-insensitive per-user unique index on label names. */
const LABEL_NAME_UNIQUE_INDEX = 'labels_user_id_lower_name_key';

/**
 * `column` with every `from` replaced by `to`, each distinct entry kept ONCE at
 * its first position. A bare `array_replace` would leave `{to, to}` on a row
 * that already carried the new name, and every reader treats these arrays as
 * sets.
 */
function renameInTextArray(column: SQLWrapper, from: string, to: string): SQL {
  return sql`(
    select coalesce(array_agg(entry.label order by entry.idx), '{}'::text[])
    from (
      select renamed.label, min(renamed.idx) as idx
      from unnest(array_replace(${column}, ${from}::text, ${to}::text)) with ordinality as renamed(label, idx)
      group by renamed.label
    ) as entry
  )`;
}

/**
 * The tokens of a saved search's query, split the way the Inbox client's
 * `parseSearchQuery` splits them: on whitespace, except inside quotes.
 */
function tokenizeSearchQuery(query: string): string[] {
  const tokens: string[] = [];
  let token = '';
  let quote: '"' | "'" | null = null;
  for (const character of query.trim()) {
    if (quote) {
      token += character;
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      token += character;
    } else if (/\s/.test(character)) {
      if (token) tokens.push(token);
      token = '';
    } else {
      token += character;
    }
  }
  if (token) tokens.push(token);
  return tokens;
}

function unquoteSearchValue(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function quoteSearchValue(value: string): string {
  if (!/[\s"']/.test(value)) return value;
  return value.includes('"') ? `'${value}'` : `"${value}"`;
}

/**
 * A saved search's query with every `label:<from>` operator renamed to `<to>`,
 * or the query unchanged when it names no such label. The client reads the
 * operator from the query BEFORE the stored `filters.label`, so rewriting only
 * the structured filter would leave the search pointing at the old name.
 */
export function renameLabelInSearchQuery(query: string, from: string, to: string): string {
  let changed = false;
  const tokens = tokenizeSearchQuery(query).map((token) => {
    const match = /^label:(.*)$/i.exec(token);
    if (!match || unquoteSearchValue(match[1] ?? '') !== from) return token;
    changed = true;
    return `label:${quoteSearchValue(to)}`;
  });
  return changed ? tokens.join(' ') : query;
}

/**
 * Point every reference to the label `from` at `to`, for one user, inside the
 * caller's transaction. Returns the mailboxes whose messages changed.
 */
async function renameLabelReferences(
  tx: Transaction,
  userId: string,
  from: string,
  to: string,
): Promise<string[]> {
  const relabelled = await tx
    .update(messages)
    .set({ labels: renameInTextArray(messages.labels, from, to) })
    .where(and(eq(messages.userId, userId), sql`${messages.labels} @> array[${from}::text]`))
    .returning({ mailboxId: messages.mailboxId });

  await tx
    .update(bundles)
    .set({ matchLabels: renameInTextArray(bundles.matchLabels, from, to) })
    .where(and(eq(bundles.userId, userId), sql`${bundles.matchLabels} @> array[${from}::text]`));

  // A filter's `label` action names the label in `value`; no other action type
  // and no condition field holds a label name.
  await tx
    .update(emailFilterActions)
    .set({ value: to })
    .where(
      and(
        eq(emailFilterActions.type, 'label'),
        eq(emailFilterActions.value, from),
        inArray(
          emailFilterActions.filterId,
          tx
            .select({ id: emailFilters.id })
            .from(emailFilters)
            .where(eq(emailFilters.userId, userId)),
        ),
      ),
    );

  const searches = await tx
    .select({
      id: emailSavedSearches.id,
      query: emailSavedSearches.query,
      filters: emailSavedSearches.filters,
    })
    .from(emailSavedSearches)
    .where(eq(emailSavedSearches.userId, userId));
  for (const search of searches) {
    const query = renameLabelInSearchQuery(search.query, from, to);
    const relabelFilter = search.filters.label === from;
    if (query === search.query && !relabelFilter) continue;
    await tx
      .update(emailSavedSearches)
      .set({ query, filters: relabelFilter ? { ...search.filters, label: to } : search.filters })
      .where(eq(emailSavedSearches.id, search.id));
  }

  return [...new Set(relabelled.map((row) => row.mailboxId))];
}

// ─── Wire shapes ────────────────────────────────────────────────────
//
// Every response below carries BOTH `_id` and `id`, as strings.
//
// That is not indecision: some clients read `_id`, others read `id`, through
// different endpoints, so both keys are load-bearing somewhere —
// `SYSTEM_LABELS` even keys on `_id` alone and is merged into the same array as
// stored labels. Emitting both means no consumer loses a field.

/** One addressee, exactly as the wire has always carried it. */
export interface EmailAddressDto {
  /** A header with no display name sends `''`. */
  name: string;
  address: string;
}

/** One attached file, as stored on the message. */
export interface AttachmentDto {
  fileId: string;
  name: string;
  contentType: string;
  size: number;
  contentId: string | null;
  isInline: boolean;
}

/** The six message flags, nested on the wire. */
export interface MessageFlagsDto {
  seen: boolean;
  starred: boolean;
  answered: boolean;
  forwarded: boolean;
  draft: boolean;
  pinned: boolean;
}

/** The flag names, as a value — so a loop over them needs no key assertion. */
const MESSAGE_FLAG_NAMES = [
  'seen',
  'starred',
  'answered',
  'forwarded',
  'draft',
  'pinned',
] as const satisfies ReadonlyArray<keyof MessageFlagsDto>;

/** Each flag's column. The `satisfies` keeps it exhaustive against the DTO. */
const MESSAGE_FLAG_COLUMNS = {
  seen: messages.seen,
  starred: messages.starred,
  answered: messages.answered,
  forwarded: messages.forwarded,
  draft: messages.draft,
  pinned: messages.pinned,
} satisfies Record<keyof MessageFlagsDto, unknown>;

/** The structured card the AI extractor emits, reassembled from its columns. */
export interface MessageCardDto {
  type: MessageCardType;
  data: Record<string, unknown> | null;
  confidence: number | null;
  extractedAt: Date | null;
}

/** A stored message as every `/email` endpoint returns it. */
export interface MessageDto {
  _id: string;
  id: string;
  userId: string;
  mailboxId: string;
  messageId: string;
  from: EmailAddressDto;
  to: EmailAddressDto[];
  cc: EmailAddressDto[];
  bcc: EmailAddressDto[];
  replyTo?: EmailAddressDto;
  subject: string;
  attachments: AttachmentDto[];
  flags: MessageFlagsDto;
  labels: string[];
  card?: MessageCardDto;
  highlights: MessageHighlight[];
  encrypted: boolean;
  spamScore: number | null;
  spamAction: string | null;
  size: number;
  inReplyTo: string | null;
  references: string[];
  aliasTag: string | null;
  snoozedUntil: Date | null;
  snoozedFromMailbox: string | null;
  scheduledAt: Date | null;
  readReceiptRequested: boolean;
  readReceiptSent: boolean;
  date: Date;
  receivedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  draftRevision: number;
  /** Present only on the reads that explicitly asked for the protected bodies. */
  text?: string | null;
  html?: string | null;
  headers?: Record<string, string>;
  /** Attached by {@link EmailService.enrichWithAvatars}. */
  senderAvatarPath?: string | null;
  /** Stable server-derived conversation identity. */
  threadId: string;
  /** Attached by the thread walk in {@link EmailService.listMessages}. */
  threadCount?: number;
  threadParticipants?: string[];
  /** Where a message the user sent stands; absent on received mail. */
  delivery?: MessageDeliveryDto;
}

/** A mailbox as `GET /email/mailboxes` returns it, counters included. */
export interface MailboxDto {
  _id: string;
  id: string;
  userId: string;
  name: string;
  path: string;
  specialUse: string | null;
  retentionDays: number | null;
  /** Derived from `messages`; see `db/schema/mailboxes.ts`. */
  totalMessages: number;
  unseenMessages: number;
  size: number;
  createdAt: Date;
  updatedAt: Date;
}

/** A user label. System labels are merged in from `constants/systemLabels`. */
export interface LabelDto {
  _id: string;
  id: string;
  userId: string;
  name: string;
  color: string;
  order: number;
  system: false;
  createdAt: Date;
  updatedAt: Date;
}

/** One condition of a mail rule. */
export interface FilterConditionDto {
  field: EmailFilterConditionField;
  operator: EmailFilterConditionOperator;
  value: string;
}

/** One action of a mail rule. `value` is absent for the actions that take none. */
export interface FilterActionDto {
  type: EmailFilterActionType;
  value?: string;
}

/** A mail rule with its ordered children. */
export interface FilterDto {
  _id: string;
  id: string;
  userId: string;
  name: string;
  enabled: boolean;
  matchAll: boolean;
  order: number;
  conditions: FilterConditionDto[];
  actions: FilterActionDto[];
  createdAt: Date;
  updatedAt: Date;
}

/** A collapsible grouping of labelled mail. */
export interface BundleDto {
  _id: string;
  id: string;
  userId: string;
  name: string;
  icon: string;
  color: string;
  matchLabels: string[];
  enabled: boolean;
  collapsed: boolean;
  order: number;
  createdAt: Date;
  updatedAt: Date;
}

/** A follow-up note. */
export interface ReminderDto {
  _id: string;
  id: string;
  userId: string;
  text: string;
  remindAt: Date;
  completed: boolean;
  pinned: boolean;
  snoozedUntil: Date | null;
  relatedMessageId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A saved compose template. */
export interface EmailTemplateDto {
  _id: string;
  id: string;
  userId: string;
  name: string;
  subject: string;
  body: string;
  order: number;
  createdAt: Date;
  updatedAt: Date;
}

/** An address-book entry. */
export interface ContactDto {
  _id: string;
  id: string;
  userId: string;
  name: string;
  email: string;
  company: string | null;
  notes: string | null;
  starred: boolean;
  autoCollected: boolean;
  lastContactedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** One sender in the subscriptions rollup. `_id` is the address, not a row id. */
export interface SubscriptionSenderDto {
  _id: string;
  name: string;
  messageCount: number;
  readCount: number;
  latestDate: Date;
  oldestDate: Date;
  latestMessageId: string;
  hasListUnsubscribe: boolean;
  type: 'list-unsubscribe' | 'pattern-match' | 'frequent';
  senderAvatarPath?: string | null;
  /** The user has already unsubscribed from this sender. */
  unsubscribed: boolean;
  /** When they first did, or `null` when they have not. */
  unsubscribedAt: Date | null;
}

/** What `POST /email/subscriptions/unsubscribe` reports. */
export interface UnsubscribeResultDto {
  success: true;
  method: EmailUnsubscribeMethod;
  /** When the user first unsubscribed from this sender. */
  unsubscribedAt: Date;
  /**
   * True when the sender was already unsubscribed and nothing was sent to it
   * this time — the stored result is returned instead.
   */
  alreadyUnsubscribed: boolean;
}

// ─── Message reads ──────────────────────────────────────────────────

/**
 * Every `messages` column a client may see. The protected five (`text`, `html`,
 * `headers`, `encrypted_body`, `search_vector`) are absent AT THE TYPE LEVEL —
 * see `db/schema/protectedColumns.ts`.
 */
const PUBLIC_MESSAGE_COLUMNS = publicColumns(messages, PROTECTED_COLUMNS_BY_TABLE);

/** The columns a message's thread keys are made of (`emailThreading.ts`). */
const THREAD_KEY_COLUMNS = {
  messageId: messages.messageId,
  inReplyTo: messages.inReplyTo,
  relayMessageId: messages.relayMessageId,
  references: messages.references,
};

/** What a delete hands `rethreadAfterDelete`: the keys, and the thread they were in. */
/** Rows `emptyMailbox` deletes per transaction. */
const EMPTY_MAILBOX_BATCH_SIZE = 500;

const THREAD_MEMBER_COLUMNS = { ...THREAD_KEY_COLUMNS, threadId: messages.threadId };

/**
 * The public columns plus the three bodies a single-message read legitimately
 * returns. Naming them is the sanctioned opt-in; it reads differently from an
 * ordinary select precisely so it can be found.
 */
const MESSAGE_COLUMNS_WITH_BODY = {
  ...PUBLIC_MESSAGE_COLUMNS,
  text: messages.text,
  html: messages.html,
  headers: messages.headers,
};

/** A message row as {@link PUBLIC_MESSAGE_COLUMNS} returns it. */
type MessageRow = Omit<typeof messages.$inferSelect, (typeof MESSAGES_PROTECTED_COLUMNS)[number]>;

/** The three bodies, present only on a read that named them. */
interface MessageBodies {
  text: string | null;
  html: string | null;
  headers: Record<string, string>;
}

/** The `to` / `cc` / `bcc` of one message, already ordered. */
interface RecipientGroups {
  to: EmailAddressDto[];
  cc: EmailAddressDto[];
  bcc: EmailAddressDto[];
}

/** An empty recipient set — the shape a message with no addressees still has. */
function emptyRecipients(): RecipientGroups {
  return { to: [], cc: [], bcc: [] };
}

/**
 * Load `to` / `cc` / `bcc` for a set of messages, in header order.
 *
 * One query for the whole page rather than one per message: `ord` is a real
 * column precisely so the order survives, and grouping in JS after a single
 * ordered read is cheaper than a lateral join per row.
 */
async function loadRecipients(
  db: DatabaseOrTransaction,
  messageIds: string[],
): Promise<Map<string, RecipientGroups>> {
  const grouped = new Map<string, RecipientGroups>();
  if (messageIds.length === 0) return grouped;

  const rows = await db
    .select({
      messageId: messageRecipients.messageId,
      kind: messageRecipients.kind,
      name: messageRecipients.name,
      address: messageRecipients.address,
    })
    .from(messageRecipients)
    .where(inArray(messageRecipients.messageId, messageIds))
    .orderBy(asc(messageRecipients.messageId), asc(messageRecipients.ord));

  for (const row of rows) {
    let entry = grouped.get(row.messageId);
    if (!entry) {
      entry = emptyRecipients();
      grouped.set(row.messageId, entry);
    }
    entry[row.kind].push({ name: row.name ?? '', address: row.address });
  }
  return grouped;
}

/** Load attachments for a set of messages, in MIME part order. */
async function loadAttachments(
  db: Database,
  messageIds: string[],
): Promise<Map<string, AttachmentDto[]>> {
  const grouped = new Map<string, AttachmentDto[]>();
  if (messageIds.length === 0) return grouped;

  const rows = await db
    .select({
      messageId: messageAttachments.messageId,
      fileId: messageAttachments.fileId,
      name: messageAttachments.name,
      contentType: messageAttachments.contentType,
      size: messageAttachments.size,
      contentId: messageAttachments.contentId,
      isInline: messageAttachments.isInline,
    })
    .from(messageAttachments)
    .where(inArray(messageAttachments.messageId, messageIds))
    .orderBy(asc(messageAttachments.messageId), asc(messageAttachments.ord));

  for (const row of rows) {
    const entry = grouped.get(row.messageId);
    const attachment: AttachmentDto = {
      fileId: row.fileId,
      name: row.name,
      contentType: row.contentType,
      size: row.size,
      contentId: row.contentId,
      isInline: row.isInline,
    };
    if (entry) entry.push(attachment);
    else grouped.set(row.messageId, [attachment]);
  }
  return grouped;
}

/**
 * Attachments in the shape the outbound transport takes.
 *
 * `MessageAttachment.contentId` is optional-undefined while the column is nullable,
 * so the two shapes are not assignable to each other — the conversion belongs
 * at the boundary, once, rather than as a `.map()` at every send site.
 */
async function loadOutboundAttachments(
  db: DatabaseOrTransaction,
  messageId: string,
): Promise<MessageAttachment[]> {
  const rows = await db
    .select({
      fileId: messageAttachments.fileId,
      name: messageAttachments.name,
      contentType: messageAttachments.contentType,
      size: messageAttachments.size,
      contentId: messageAttachments.contentId,
      isInline: messageAttachments.isInline,
    })
    .from(messageAttachments)
    .where(eq(messageAttachments.messageId, messageId))
    .orderBy(asc(messageAttachments.ord));

  return rows.map((row) => ({
    fileId: row.fileId,
    name: row.name,
    contentType: row.contentType,
    size: row.size,
    ...(row.contentId === null ? {} : { contentId: row.contentId }),
    isInline: row.isInline,
  }));
}

/**
 * The columns a filed message's outbound payload is rebuilt from. `text` and
 * `html` are PROTECTED; the transport needs both, so this names them — the
 * sanctioned opt-in.
 */
const FILED_PAYLOAD_COLUMNS = {
  id: messages.id,
  fromName: messages.fromName,
  fromAddress: messages.fromAddress,
  subject: messages.subject,
  text: messages.text,
  html: messages.html,
  inReplyTo: messages.inReplyTo,
  references: messages.references,
};

/** A filed message as the outbound transport takes it, with its recipients and attachments. */
async function filedPayloadOf(
  db: DatabaseOrTransaction,
  row: {
    id: string;
    fromName: string | null;
    fromAddress: string;
    subject: string;
    text: string | null;
    html: string | null;
    inReplyTo: string | null;
    references: string[];
  },
): Promise<EmailOutboxPayload> {
  const group = (await loadRecipients(db, [row.id])).get(row.id) ?? emptyRecipients();
  const attachments = await loadOutboundAttachments(db, row.id);
  return {
    from: { name: row.fromName ?? '', address: row.fromAddress },
    to: group.to,
    cc: group.cc.length ? group.cc : undefined,
    bcc: group.bcc.length ? group.bcc : undefined,
    subject: row.subject,
    text: row.text ?? undefined,
    html: row.html ?? undefined,
    inReplyTo: row.inReplyTo ?? undefined,
    references: row.references.length ? row.references : undefined,
    attachments: attachments.length ? attachments : undefined,
  };
}

/**
 * Scheduled messages that will not be sent after all — the ONE rule every path
 * that takes a scheduled message out of Sent or deletes it goes through, in
 * its own transaction:
 * - `deleted`: the rows are going away; their claims are cancelled so the key
 *   is never answered as a send to come;
 * - `kept`: the rows stay (moved to Trash, Snoozed, a folder, or found out of
 *   Sent when due); they are unscheduled, and the cancelled claim is linked to
 *   each — one is recorded for a message scheduled without a key — so the
 *   message itself reads `cancelled`, and restoring it sends nothing.
 *
 * `rows` are the scheduled ones only (`scheduledAt` set).
 */
async function unscheduleMessages(
  tx: Transaction,
  userId: string,
  rows: { id: string; messageId: string }[],
  fate: 'deleted' | 'kept',
): Promise<void> {
  if (rows.length === 0) return;
  // The caller read these as scheduled before it held them; the due job may
  // have taken one off the schedule since — and sent it. Only what is STILL
  // scheduled, under the row lock this takes, is the caller's to cancel: a
  // "cancelled" written for a message the relay accepted would say it never
  // left, refuse its retry, and invite the user to send it twice. Taking the
  // message rows first is also the due job's lock order (row, then claim).
  const unscheduled = await tx
    .update(messages)
    .set({ scheduledAt: null })
    .where(
      and(
        eq(messages.userId, userId),
        inArray(
          messages.id,
          rows.map((row) => row.id),
        ),
        isNotNull(messages.scheduledAt),
      ),
    )
    .returning({ id: messages.id, messageId: messages.messageId });
  if (fate === 'deleted') {
    await cancelScheduledClaims(tx, userId, unscheduled);
    return;
  }
  for (const row of unscheduled) {
    const cancelled = await cancelScheduledClaims(tx, userId, [
      { messageId: row.messageId, linkTo: row.id },
    ]);
    if (cancelled > 0) continue;
    const [filed] = await tx
      .select(FILED_PAYLOAD_COLUMNS)
      .from(messages)
      .where(eq(messages.id, row.id))
      .limit(1);
    if (!filed) continue;
    await recordScheduledCancelled(tx, {
      userId,
      messageId: row.messageId,
      messageRowId: row.id,
      payload: await filedPayloadOf(tx, filed),
    });
  }
}

/** The scheduled messages among these rows, as {@link unscheduleMessages} takes them. */
async function scheduledAmong(
  db: DatabaseOrTransaction,
  userId: string,
  where: SQL | undefined,
): Promise<{ id: string; messageId: string }[]> {
  return db
    .select({ id: messages.id, messageId: messages.messageId })
    .from(messages)
    .where(and(eq(messages.userId, userId), isNotNull(messages.scheduledAt), where));
}

/** A row {@link moveRows} took out of one folder and filed in another. */
interface MovedRow {
  id: string;
  fromMailboxId: string;
}

/**
 * Move this user's rows matching `where` into `target`, inside `tx`.
 *
 * The rows are read and locked by the transaction's first statement, so the
 * folder each one is reported as leaving is the folder it was in when it
 * moved. Both move paths used to read it BEFORE their transaction: a
 * concurrent move of the same row in between made the announcement name a
 * folder the row had already left, and a client viewing the one it really
 * left never re-read. The same read says which rows are scheduled and how
 * many the caller owns, so neither needs a query of its own. Locked in id
 * order, so two overlapping bulk moves cannot deadlock on each other.
 *
 * A row already in `target` is matched but not written.
 */
async function moveRows(
  tx: Transaction,
  userId: string,
  where: SQL,
  target: { id: string; specialUse: string | null },
): Promise<{ matched: number; moved: MovedRow[] }> {
  const held = await tx
    .select({
      id: messages.id,
      messageId: messages.messageId,
      mailboxId: messages.mailboxId,
      scheduledAt: messages.scheduledAt,
    })
    .from(messages)
    .where(and(eq(messages.userId, userId), where))
    .orderBy(asc(messages.id))
    .for('update');

  // A scheduled message taken out of Sent is no longer going out.
  if (target.specialUse !== '\\Sent') {
    await unscheduleMessages(
      tx,
      userId,
      held.filter((row) => row.scheduledAt !== null),
      'kept',
    );
  }

  const leaving = held.filter((row) => row.mailboxId !== target.id);
  if (leaving.length > 0) {
    await tx
      .update(messages)
      .set({ mailboxId: target.id })
      .where(
        and(
          eq(messages.userId, userId),
          inArray(
            messages.id,
            leaving.map((row) => row.id),
          ),
        ),
      );
  }
  return {
    matched: held.length,
    moved: leaving.map((row) => ({ id: row.id, fromMailboxId: row.mailboxId })),
  };
}

/** Assemble one message row plus its children into the wire shape. */
function toMessageDto(
  row: MessageRow & Partial<MessageBodies>,
  recipients: RecipientGroups,
  attachments: AttachmentDto[],
): MessageDto {
  const dto: MessageDto = {
    _id: row.id,
    id: row.id,
    threadId: row.id,
    userId: row.userId,
    mailboxId: row.mailboxId,
    messageId: row.messageId,
    from: { name: row.fromName ?? '', address: row.fromAddress },
    to: recipients.to,
    cc: recipients.cc,
    bcc: recipients.bcc,
    subject: row.subject,
    attachments,
    flags: {
      seen: row.seen,
      starred: row.starred,
      answered: row.answered,
      forwarded: row.forwarded,
      draft: row.draft,
      pinned: row.pinned,
    },
    labels: row.labels,
    highlights: row.highlights,
    encrypted: row.encrypted,
    spamScore: row.spamScore,
    spamAction: row.spamAction,
    size: row.size,
    inReplyTo: row.inReplyTo,
    references: row.references,
    aliasTag: row.aliasTag,
    snoozedUntil: row.snoozedUntil,
    snoozedFromMailbox: row.snoozedFromMailbox,
    scheduledAt: row.scheduledAt,
    draftRevision: row.draftRevision,
    readReceiptRequested: row.readReceiptRequested,
    readReceiptSent: row.readReceiptSent,
    date: row.date,
    receivedAt: row.receivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };

  // `replyTo` and `card` were whole sub-documents: absent, not null, when unset.
  // The CHECKs on `messages` are what make "the column is null" and "the
  // sub-document is missing" the same statement here.
  if (row.replyToAddress !== null) {
    dto.replyTo = { name: row.replyToName ?? '', address: row.replyToAddress };
  }
  if (row.cardType !== null) {
    dto.card = {
      type: row.cardType,
      data: row.cardData,
      confidence: row.cardConfidence,
      extractedAt: row.cardExtractedAt,
    };
  }
  if ('text' in row) dto.text = row.text ?? null;
  if ('html' in row) dto.html = row.html ?? null;
  if ('headers' in row) dto.headers = row.headers ?? {};

  return dto;
}

/** Assemble a page of message rows, loading both child tables once. */
async function toMessageDtos(
  db: Database,
  rows: Array<MessageRow & Partial<MessageBodies>>,
): Promise<MessageDto[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [recipients, attachments, deliveries] = await Promise.all([
    loadRecipients(db, ids),
    loadAttachments(db, ids),
    loadMessageDeliveries(db, ids),
  ]);
  return rows.map((row) => {
    const dto = toMessageDto(
      row,
      recipients.get(row.id) ?? emptyRecipients(),
      attachments.get(row.id) ?? [],
    );
    const delivery = deliveries.get(row.id);
    if (delivery) dto.delivery = delivery;
    return dto;
  });
}

/**
 * Either the pool handle or an open transaction. Both answer the same query
 * API, and a helper that writes children has to work inside the transaction
 * that also wrote their parent.
 */
type DbOrTx = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Exactly what a filter condition can look at.
 *
 * Only the five fields the condition vocabulary names, so the evaluator cannot
 * silently start depending on a sixth. `attachmentCount` replaces the embedded
 * `attachments` array the evaluator only ever measured the length of — the
 * attachments are a child table now, and counting them is one aggregate rather
 * than a load of every row.
 */
interface FilterEvaluationMessage {
  from: EmailAddressDto;
  to: EmailAddressDto[];
  subject: string;
  size: number;
  attachmentCount: number;
}

/** One condition as a validated request carries it. */
export interface FilterConditionInput {
  field: (typeof EMAIL_FILTER_CONDITION_FIELDS)[number];
  operator: (typeof EMAIL_FILTER_CONDITION_OPERATORS)[number];
  value: string;
}

/** One action as a validated request carries it. */
export interface FilterActionInput {
  type: (typeof EMAIL_FILTER_ACTION_TYPES)[number];
  value?: string;
}

/** Insert a rule's ordered children. Absent lists are left untouched. */
async function writeFilterChildren(
  tx: DbOrTx,
  filterId: string,
  conditions: FilterConditionInput[] | undefined,
  actions: FilterActionInput[] | undefined,
): Promise<void> {
  if (conditions && conditions.length > 0) {
    await tx.insert(emailFilterConditions).values(
      conditions.map((condition, ord) => ({
        filterId,
        ord,
        field: condition.field,
        operator: condition.operator,
        value: condition.value,
      })),
    );
  }
  if (actions && actions.length > 0) {
    await tx.insert(emailFilterActions).values(
      actions.map((action, ord) => ({
        filterId,
        ord,
        type: action.type,
        value: action.value ?? null,
      })),
    );
  }
}

/**
 * Refuse a rule with no conditions or no actions — enforced here because a
 * CHECK cannot require child rows.
 *
 * The scoping is what the outer parentheses in `incompleteEmailFilters()` exist
 * for: without them this `and` would render as `(id = $1 and …) or …` and
 * reject on ANY broken rule in the table.
 */
async function assertFilterComplete(tx: DbOrTx, filterId: string): Promise<void> {
  const broken = await tx
    .select({ id: emailFilters.id })
    .from(emailFilters)
    .where(and(eq(emailFilters.id, filterId), incompleteEmailFilters()))
    .limit(1);
  if (broken.length > 0) {
    throw new BadRequestError('A filter needs at least one condition and one action');
  }
}

/** Read one rule's own row, scoped to its owner. */
async function readFilterRow(
  db: Database,
  userId: string,
  filterId: string,
): Promise<typeof emailFilters.$inferSelect> {
  const [row] = await db
    .select()
    .from(emailFilters)
    .where(and(eq(emailFilters.id, filterId), eq(emailFilters.userId, userId)))
    .limit(1);
  if (!row) throw new NotFoundError('Filter not found');
  return row;
}

/** Attach the ordered conditions and actions to a set of rule rows. */
async function loadFilterChildren(
  db: Database,
  rows: Array<typeof emailFilters.$inferSelect>,
): Promise<FilterDto[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);

  const [conditionRows, actionRows] = await Promise.all([
    db
      .select()
      .from(emailFilterConditions)
      .where(inArray(emailFilterConditions.filterId, ids))
      .orderBy(asc(emailFilterConditions.filterId), asc(emailFilterConditions.ord)),
    db
      .select()
      .from(emailFilterActions)
      .where(inArray(emailFilterActions.filterId, ids))
      .orderBy(asc(emailFilterActions.filterId), asc(emailFilterActions.ord)),
  ]);

  const conditionsById = new Map<string, FilterConditionDto[]>();
  for (const row of conditionRows) {
    const entry = conditionsById.get(row.filterId) ?? [];
    entry.push({ field: row.field, operator: row.operator, value: row.value });
    conditionsById.set(row.filterId, entry);
  }

  const actionsById = new Map<string, FilterActionDto[]>();
  for (const row of actionRows) {
    const entry = actionsById.get(row.filterId) ?? [];
    // `value` is omitted when unset rather than sent as null.
    entry.push(row.value === null ? { type: row.type } : { type: row.type, value: row.value });
    actionsById.set(row.filterId, entry);
  }

  return rows.map((row) => ({
    _id: row.id,
    id: row.id,
    userId: row.userId,
    name: row.name,
    enabled: row.enabled,
    matchAll: row.matchAll,
    order: row.order,
    conditions: conditionsById.get(row.id) ?? [],
    actions: actionsById.get(row.id) ?? [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

/** One stored label in the wire shape. `system` is always false — see `listLabels`. */
function toLabelDto(row: typeof labelsTable.$inferSelect): LabelDto {
  return {
    _id: row.id,
    id: row.id,
    userId: row.userId,
    name: row.name,
    color: row.color,
    order: row.order,
    system: false,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toBundleDto(row: typeof bundles.$inferSelect): BundleDto {
  return {
    _id: row.id,
    id: row.id,
    userId: row.userId,
    name: row.name,
    icon: row.icon,
    color: row.color,
    matchLabels: row.matchLabels,
    enabled: row.enabled,
    collapsed: row.collapsed,
    order: row.order,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toReminderDto(row: typeof reminders.$inferSelect): ReminderDto {
  return {
    _id: row.id,
    id: row.id,
    userId: row.userId,
    text: row.text,
    remindAt: row.remindAt,
    completed: row.completed,
    pinned: row.pinned,
    snoozedUntil: row.snoozedUntil,
    relatedMessageId: row.relatedMessageId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toTemplateDto(row: typeof emailTemplates.$inferSelect): EmailTemplateDto {
  return {
    _id: row.id,
    id: row.id,
    userId: row.userId,
    name: row.name,
    subject: row.subject,
    body: row.body,
    order: row.order,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toContactDto(row: typeof contacts.$inferSelect): ContactDto {
  return {
    _id: row.id,
    id: row.id,
    userId: row.userId,
    name: row.name,
    email: row.email,
    company: row.company,
    notes: row.notes,
    starred: row.starred,
    autoCollected: row.autoCollected,
    lastContactedAt: row.lastContactedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The two things every outbound path needs about the sending account: the
 * username the address is derived from, and the name parts
 * `resolveEmailFromName` composes a display name out of.
 *
 * Shaped as `DisplayNameSource` so it feeds that helper directly, read from
 * `accountNameColumns` so an account named by a title sends under it.
 */
async function loadSenderIdentity(
  db: Database,
  userId: string,
): Promise<{ username: string | null; name: NameParts } | undefined> {
  const [row] = await db
    .select({ username: users.username, ...accountNameColumns })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) return undefined;
  return { username: row.username, name: accountNameParts(row) };
}

/**
 * Insert a message and its two child tables in one transaction.
 *
 * The recipients and attachments are the message — a crash between the parent
 * insert and the children would leave stored mail claiming addressees it does
 * not have, which three separate statements outside a transaction would allow.
 *
 * Addresses are lower-cased and trimmed HERE, the call-site obligation
 * `db/schema/messages.ts` records: Postgres has no column-level setter, and
 * skipping it turns address matching silently case-sensitive.
 *
 * This is the ONE place a message row is created — inbound, sent, drafts,
 * scheduled, imports and the welcome email all come through it — so it is
 * also where the row joins its conversation (`emailThreading.ts`): under the
 * user's thread lock, before the row exists, so it is inserted with its
 * thread id rather than updated to it.
 */
async function insertMessageWithChildren(
  db: DatabaseOrTransaction,
  // The thread is assigned here, never by a caller.
  values: Omit<typeof messages.$inferInsert, 'threadId'>,
  recipients: { to?: EmailAddress[]; cc?: EmailAddress[]; bcc?: EmailAddress[] },
  attachments: MessageAttachment[],
  onInserted?: (transaction: Transaction, messageId: string) => Promise<void>,
): Promise<string> {
  return db.transaction(async (tx) => {
    await withThreadLock(tx, values.userId);
    const threadId = await assignThread(tx, values.userId, threadKeysOf(values));
    const [row] = await tx
      .insert(messages)
      .values({ ...values, threadId })
      .returning({ id: messages.id });

    const recipientRows = (['to', 'cc', 'bcc'] as const).flatMap((kind) =>
      (recipients[kind] ?? []).map((address, ord) => ({
        messageId: row.id,
        kind,
        ord,
        name: address.name?.trim() ? address.name.trim() : null,
        address: address.address.trim().toLowerCase(),
      })),
    );
    if (recipientRows.length > 0) {
      await tx.insert(messageRecipients).values(recipientRows);
    }

    if (attachments.length > 0) {
      await tx.insert(messageAttachments).values(
        attachments.map((attachment, ord) => ({
          messageId: row.id,
          ord,
          fileId: attachment.fileId,
          name: attachment.name,
          contentType: attachment.contentType,
          size: attachment.size,
          contentId: attachment.contentId ?? null,
          isInline: attachment.isInline,
        })),
      );
    }

    await onInserted?.(tx, row.id);

    return row.id;
  });
}

/**
 * The bytes a user's messages take up: the quota counts the messages
 * themselves, read from the trigger-maintained folder counters (falling back to
 * the aggregate while a folder is not counted yet — `folderCounts.ts`).
 */
async function storedBytes(db: DatabaseOrTransaction, userId: string): Promise<number> {
  return (await storedMail(db, userId)).bytes;
}

function refuseOverQuota(used: number, additionalBytes: number, limit: number): void {
  if (used + additionalBytes > limit) {
    throw new BadRequestError('Email storage quota exceeded');
  }
}

/** Where {@link EmailService.fileSentMessage} files a user's sent mail, read ahead of its transaction. */
export interface SentFilingTarget {
  mailboxId: string;
  storageLimit: number;
}

/** What {@link EmailService.sendPreflight} reads once per send. */
export interface SendPreflight {
  tier: SubscriptionTier;
  /** Null when the account has no Sent folder yet. */
  sentMailboxId: string | null;
  storageLimit: number;
}

/** A message the user sent, as it is filed in Sent. */
export interface SentMessageInput {
  messageId: string;
  /** The id the relay delivered it under, when it replaced ours. */
  relayMessageId?: string | null;
  from: EmailAddress;
  to: EmailAddress[];
  cc?: EmailAddress[];
  bcc?: EmailAddress[];
  subject: string;
  text?: string;
  html?: string;
  inReplyTo?: string;
  references?: string[];
  attachments?: MessageAttachment[];
  size: number;
  /**
   * The outbox row that delivers this message. Linked in the filing's own
   * transaction, BEFORE the message is announced, so the first read any device
   * makes of it already says whether it has left.
   */
  deliveryId?: string;
}

/** Whether a message with this score is filed in Spam rather than the Inbox. */
function isSpamScore(score: number | null | undefined): boolean {
  return (score ?? 0) >= 5;
}

/**
 * Remove the attachment files an inbound delivery uploaded and then failed to
 * store a message for. Best-effort: the delivery's own error is what the
 * caller rethrows. Not forced, so a file something has linked since is kept.
 */
async function discardInboundUploads(userId: string, fileIds: string[]): Promise<void> {
  for (const fileId of fileIds) {
    try {
      await assetService.deleteFile(fileId, false, userId);
    } catch (err) {
      logger.warn('Failed to remove an inbound attachment after the message was not stored', {
        fileId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/** Read one message back in full, for the paths that return what they wrote. */
async function readMessageDto(db: Database, messageId: string): Promise<MessageDto> {
  const [row] = await db
    .select(PUBLIC_MESSAGE_COLUMNS)
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1);
  if (!row) throw new NotFoundError('Message not found');
  const [dto] = await toMessageDtos(db, [row]);
  return dto;
}

/** What an address filter condition is compared with: each address, each name, and both together. */
function addressCandidates(list: { name?: string | null; address: string }[]): string[] {
  return list.flatMap(({ name, address }) => {
    const lowerAddress = address.toLowerCase();
    const lowerName = name?.trim().toLowerCase();
    return lowerName ? [lowerAddress, lowerName, `${lowerName} ${lowerAddress}`] : [lowerAddress];
  });
}

class EmailService {
  /**
   * Compute the storage footprint of a message: UTF-8 body bytes plus the
   * declared size of every attachment. Used so attachment bytes count toward
   * the per-user storage quota on the send path (not just the body).
   */
  calculateMessageStorageSize(message: {
    text?: string;
    html?: string;
    attachments?: Array<{ size: number }>;
  }): number {
    const bodySize = Buffer.byteLength((message.text || '') + (message.html || ''), 'utf8');
    const attachmentSize = (message.attachments ?? []).reduce(
      (sum, attachment) => sum + (attachment.size || 0),
      0,
    );
    return bodySize + attachmentSize;
  }

  // ─── Mailbox Management ───────────────────────────────────────────

  /**
   * Provision default mailboxes for a user.
   * Called lazily on first email access or explicitly after signup.
   */
  async provisionMailboxes(userId: string): Promise<MailboxDto[]> {
    const db = getDb();
    const [existing] = await db
      .select({ id: mailboxes.id })
      .from(mailboxes)
      .where(eq(mailboxes.userId, userId))
      .limit(1);
    if (existing) {
      return this.listMailboxes(userId);
    }

    // Two first requests for a new user race here (the app opens several
    // views at once). `ON CONFLICT DO NOTHING` on `mailboxes_user_id_path_key`
    // lets the second one through instead of failing on the unique index, and
    // only the call that actually inserted the Inbox writes the welcome email.
    const inserted = await db
      .insert(mailboxes)
      .values(
        DEFAULT_MAILBOXES.map((mb) => ({
          userId,
          name: mb.name,
          path: mb.path,
          specialUse: mb.specialUse,
          retentionDays: 'retentionDays' in mb ? mb.retentionDays : null,
        })),
      )
      .onConflictDoNothing({ target: [mailboxes.userId, mailboxes.path] })
      .returning({ id: mailboxes.id, specialUse: mailboxes.specialUse });
    if (inserted.length > 0) logger.info('Email mailboxes provisioned', { userId });

    // Create welcome email in the Inbox (don't fail provisioning if this fails)
    try {
      const inbox = inserted.find((mb) => mb.specialUse === '\\Inbox');
      if (inbox) {
        await this.createWelcomeEmail(userId, inbox.id);
      }
    } catch (err) {
      logger.error(
        'Failed to create welcome email',
        err instanceof Error ? err : new Error(String(err)),
        {
          component: 'EmailService',
          method: 'provisionMailboxes',
          userId,
        },
      );
    }

    return this.listMailboxes(userId);
  }

  /**
   * Ensure mailboxes exist for a user, provisioning if needed.
   * Also syncs any missing default mailboxes for existing users.
   */
  // ─── Default Labels ──────────────────────────────────────────────

  private static readonly DEFAULT_BUNDLES = [
    {
      name: 'Promotions',
      icon: 'tag-outline',
      color: '#34A853',
      matchLabels: ['Shopping'],
      order: 0,
    },
    {
      name: 'Social',
      icon: 'account-group-outline',
      color: '#E8710A',
      matchLabels: ['Social'],
      order: 1,
    },
    { name: 'Updates', icon: 'bell-outline', color: '#607D8B', matchLabels: ['Updates'], order: 2 },
    { name: 'Forums', icon: 'forum-outline', color: '#795548', matchLabels: ['Forums'], order: 3 },
  ];

  async ensureMailboxes(userId: string): Promise<void> {
    const db = getDb();
    const existing = await db
      .select({ specialUse: mailboxes.specialUse })
      .from(mailboxes)
      .where(eq(mailboxes.userId, userId));
    if (existing.length === 0) {
      await this.provisionMailboxes(userId);
      return;
    }

    // Sync missing default mailboxes (e.g., Archive added after user created)
    const existingSpecialUse = new Set(existing.map((m) => m.specialUse).filter(Boolean));
    const missing = DEFAULT_MAILBOXES.filter(
      (mb) => mb.specialUse && !existingSpecialUse.has(mb.specialUse),
    );

    if (missing.length > 0) {
      // A concurrent sync may insert the same folders first.
      const synced = await db
        .insert(mailboxes)
        .values(
          missing.map((mb) => ({
            userId,
            name: mb.name,
            path: mb.path,
            specialUse: mb.specialUse,
            retentionDays: 'retentionDays' in mb ? mb.retentionDays : null,
          })),
        )
        .onConflictDoNothing({ target: [mailboxes.userId, mailboxes.path] })
        .returning({ id: mailboxes.id });
      if (synced.length > 0) {
        logger.info('Synced missing default mailboxes', { userId, count: synced.length });
      }
    }
  }

  /**
   * Create a welcome email in the user's Inbox.
   * Called once during initial mailbox provisioning.
   */
  private async createWelcomeEmail(userId: string, inboxMailboxId: string): Promise<void> {
    const db = getDb();
    const user = await loadSenderIdentity(db, userId);
    if (!user) return;

    const emailName = resolveEmailFromName(user);
    const displayName = emailName || 'there';
    const recipientName = emailName;
    const recipientAddress = user.username
      ? resolveEmailAddress(user.username)
      : `${userId}@${EMAIL_DOMAIN}`;

    const { subject, text, html } = renderWelcomeEmail(displayName, recipientAddress);

    const now = new Date();
    const size = Buffer.byteLength(text, 'utf8');

    await insertMessageWithChildren(
      db,
      {
        userId,
        mailboxId: inboxMailboxId,
        messageId: `<welcome-${userId}-${randomUUID()}@${EMAIL_DOMAIN}>`,
        fromName: 'Inbox by Oxy',
        fromAddress: `hello@${EMAIL_DOMAIN}`,
        subject,
        text,
        html,
        size,
        date: now,
        receivedAt: now,
      },
      { to: [{ name: recipientName, address: recipientAddress }] },
      [],
    );

    logger.info('Welcome email created', { userId });
  }

  /**
   * A user's folders with their three counters.
   *
   * The counters are the columns the triggers on `messages` maintain, so this
   * is one indexed read of `mailboxes`; a folder not counted yet is aggregated
   * from `messages` instead (`folderCounts.ts`). See `db/schema/mailboxes.ts`.
   */
  async listMailboxes(userId: string): Promise<MailboxDto[]> {
    const db = getDb();
    const rows = await db
      .select()
      .from(mailboxes)
      .where(eq(mailboxes.userId, userId))
      .orderBy(asc(mailboxes.path));
    const counts = await resolveFolderCounts(db, userId, rows);

    return rows.map((row) => {
      const count = counts.get(row.id);
      return {
        _id: row.id,
        id: row.id,
        userId: row.userId,
        name: row.name,
        path: row.path,
        specialUse: row.specialUse,
        retentionDays: row.retentionDays,
        totalMessages: count?.total ?? 0,
        unseenMessages: count?.unseen ?? 0,
        size: count?.bytes ?? 0,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });
  }

  /**
   * Find a folder by its IMAP special-use attribute.
   *
   * Returns the stored row WITHOUT the derived counters: every caller uses it
   * to resolve an id for a write, and none of them serializes the result — so
   * paying for the aggregate on the inbound-mail path would buy nothing.
   */
  async getMailboxBySpecialUse(
    userId: string,
    specialUse: string,
  ): Promise<typeof mailboxes.$inferSelect | undefined> {
    const [row] = await getDb()
      .select()
      .from(mailboxes)
      .where(and(eq(mailboxes.userId, userId), eq(mailboxes.specialUse, specialUse)))
      .limit(1);
    return row;
  }

  /** As {@link getMailboxBySpecialUse}, by id. Used to authorize, not to render. */
  async getMailboxById(
    userId: string,
    mailboxId: string,
  ): Promise<typeof mailboxes.$inferSelect | undefined> {
    const [row] = await getDb()
      .select()
      .from(mailboxes)
      .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.userId, userId)))
      .limit(1);
    return row;
  }

  async createMailbox(userId: string, name: string, parentPath?: string): Promise<MailboxDto> {
    const path = parentPath ? `${parentPath}/${name}` : name;
    const db = getDb();

    const [existing] = await db
      .select({ id: mailboxes.id })
      .from(mailboxes)
      .where(and(eq(mailboxes.userId, userId), eq(mailboxes.path, path)))
      .limit(1);
    if (existing) {
      throw new BadRequestError(`Mailbox "${path}" already exists`);
    }

    const [row] = await db.insert(mailboxes).values({ userId, name, path }).returning();

    return {
      _id: row.id,
      id: row.id,
      userId: row.userId,
      name: row.name,
      path: row.path,
      specialUse: row.specialUse,
      retentionDays: row.retentionDays,
      // A folder created this instant holds nothing.
      totalMessages: 0,
      unseenMessages: 0,
      size: 0,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * Delete a user-created folder, KEEPING its mail.
   *
   * The client promises "messages inside are not deleted", and
   * `messages.mailbox_id` CASCADEs — so deleting the row alone destroyed every
   * message in the folder. The messages move to Archive first (Inbox when the
   * user has no Archive), in the same transaction as the delete. The folder row
   * is locked before the move: an insert into `messages` takes a KEY SHARE lock
   * on the mailbox it references, so a delivery racing this delete waits and
   * then fails its foreign key instead of landing after the move and being
   * cascaded away.
   *
   * Counters need no bookkeeping: they are derived from `messages`, so the move
   * IS the counter update for both folders.
   */
  async deleteMailbox(userId: string, mailboxId: string): Promise<void> {
    const mailbox = await this.getMailboxById(userId, mailboxId);
    if (!mailbox) {
      throw new NotFoundError('Mailbox not found');
    }
    if (mailbox.specialUse) {
      throw new BadRequestError('Cannot delete a system mailbox');
    }

    const destination = await this.mailDestinationForDeletedFolder(userId);
    const db = getDb();

    await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ id: mailboxes.id, specialUse: mailboxes.specialUse })
        .from(mailboxes)
        .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.userId, userId)))
        .for('update')
        .limit(1);
      if (!locked) throw new NotFoundError('Mailbox not found');
      if (locked.specialUse) throw new BadRequestError('Cannot delete a system mailbox');

      // The folder's mail goes to Archive or Inbox, never Sent: a scheduled
      // message in it is no longer going out.
      await unscheduleMessages(
        tx,
        userId,
        await scheduledAmong(tx, userId, eq(messages.mailboxId, mailboxId)),
        'kept',
      );
      // Every row in the folder, not only the caller's: any row left behind is
      // a row the cascade below would delete.
      await tx
        .update(messages)
        .set({ mailboxId: destination.id })
        .where(eq(messages.mailboxId, mailboxId));
      // A message snoozed OUT of this folder would otherwise lose its return
      // address to `ON DELETE SET NULL` and never wake up.
      await tx
        .update(messages)
        .set({ snoozedFromMailbox: destination.id })
        .where(eq(messages.snoozedFromMailbox, mailboxId));
      await tx.delete(mailboxes).where(eq(mailboxes.id, mailboxId));
    });

    // One signal for the whole folder rather than one per message: the client
    // re-reads every mail view and the folder list on any `email:changed`, and
    // a large folder would otherwise be thousands of events and unread
    // recounts. `id` is the deleted folder's.
    await emitEmailChanged({
      userId,
      id: mailboxId,
      mailboxIds: [destination.id],
      reason: 'moved',
    });
  }

  /** Where a deleted folder's mail goes: Archive, else Inbox, provisioning if needed. */
  private async mailDestinationForDeletedFolder(
    userId: string,
  ): Promise<typeof mailboxes.$inferSelect> {
    const find = async () =>
      (await this.getMailboxBySpecialUse(userId, '\\Archive')) ??
      (await this.getMailboxBySpecialUse(userId, '\\Inbox'));
    const existing = await find();
    if (existing) return existing;
    await this.ensureMailboxes(userId);
    const provisioned = await find();
    if (!provisioned) throw new NotFoundError('Archive mailbox not found');
    return provisioned;
  }

  // ─── Messages ─────────────────────────────────────────────────────

  async listMessages(
    userId: string,
    mailboxId: string | null,
    options: {
      limit?: number;
      offset?: number;
      cursor?: string;
      unseenOnly?: boolean;
      starred?: boolean;
      label?: string;
    } = {},
  ): Promise<{
    data: MessageDto[];
    total: number;
    limit: number;
    offset: number;
    nextCursor?: string | null;
  }> {
    const {
      limit = 50,
      offset = 0,
      cursor: cursorToken,
      unseenOnly = false,
      starred = false,
      label,
    } = options;
    const db = getDb();
    const cursorMode = cursorToken !== undefined;
    const cursor = cursorToken
      ? (decodeEmailPageCursor(cursorToken, 'messages') as Extract<
          EmailPageCursor,
          { kind: 'messages' }
        >)
      : null;

    const baseWhere = and(
      eq(messages.userId, userId),
      ...(mailboxId ? [eq(messages.mailboxId, mailboxId)] : []),
      ...(starred ? [eq(messages.starred, true)] : []),
      ...(unseenOnly ? [eq(messages.seen, false)] : []),
      ...(label ? [sql`${messages.labels} @> array[${label}]::text[]`] : []),
    );
    const where = and(baseWhere, ...(cursor ? [messageListAfter(cursor)] : []));

    const [fetchedRows, [countRow]] = await Promise.all([
      db
        .select(PUBLIC_MESSAGE_COLUMNS)
        .from(messages)
        .where(where)
        .orderBy(...MESSAGE_LIST_ORDER)
        .limit(cursorMode ? limit + 1 : limit)
        .offset(cursorMode ? 0 : offset),
      db.select({ total: sql<number>`count(*)::int` }).from(messages).where(baseWhere),
    ]);

    const hasMore = cursorMode
      ? fetchedRows.length > limit
      : offset + limit < (countRow?.total ?? 0);
    const rows = cursorMode ? fetchedRows.slice(0, limit) : fetchedRows;
    const data = await toMessageDtos(db, rows);
    // Independent lookups, run together. The avatars are applied after the
    // thread fields, as when they ran in turn, so the JSON keeps its key order.
    const [, avatars] = await Promise.all([
      this.attachThreadMetadata(userId, data),
      EmailService.senderAvatarsOf(data),
    ]);
    EmailService.applySenderAvatars(data, avatars);

    const last = rows.at(-1);
    return {
      data,
      total: countRow?.total ?? 0,
      limit,
      offset: cursorMode ? 0 : offset,
      ...(cursorMode
        ? {
            nextCursor:
              hasMore && last
                ? encodeEmailPageCursor({
                    version: 1,
                    kind: 'messages',
                    pinned: last.pinned,
                    date: last.date.toISOString(),
                    id: last.id,
                  })
                : null,
          }
        : {}),
    };
  }

  /**
   * Attach `threadCount` / `threadParticipants` to every page message that has
   * any threading header.
   *
   * A message's thread is its connected component under Message-ID adjacency,
   * stored in `messages.thread_id` by `emailThreading.ts`: the component is
   * TRANSITIVE (a message two replies removed that dropped the shared
   * reference is still in it), and the read is one indexed aggregate per
   * thread on the page, `(user_id, thread_id)`. Each page message gets its OWN
   * thread's numbers, joined back by its row id.
   */
  private async attachThreadMetadata(userId: string, page: MessageDto[]): Promise<void> {
    const seeds = page.filter((m) => m.inReplyTo !== null || m.references.length > 0);
    if (seeds.length === 0) return;

    const seedIds = seeds.map((m) => m.id);
    const rows = await getDb().execute<{
      rootId: string;
      threadId: string;
      threadCount: number;
      participants: string[];
    }>(sql`
      with seed_thread as (
          select seed.id, seed.thread_id
          from messages seed
          where seed.user_id = ${userId} and seed.id = any(${textArray(seedIds)})
      ),
      stored as (
          select member.thread_id,
                 min(member.id) as "threadId",
                 -- A copy of the user's own Sent message is the same message.
                 (count(*) filter (where member.sent_copy_of is null))::int as "threadCount",
                 array_agg(distinct member.from_address) as participants
          from messages member
          where member.user_id = ${userId}
            and member.thread_id in (select thread_id from seed_thread)
          group by member.thread_id
      )
      select seed_thread.id as "rootId", stored."threadId", stored."threadCount", stored.participants
      from seed_thread
      join stored on stored.thread_id = seed_thread.thread_id
    `);

    const byRoot = new Map(rows.map((row) => [row.rootId, row]));
    for (const message of page) {
      const thread = byRoot.get(message.id);
      // A message is always in its own component, so a count of one means it
      // has headers but no counterpart stored here.
      if (!thread) continue;
      message.threadId = thread.threadId;
      if (thread.threadCount <= 1) continue;
      message.threadCount = thread.threadCount;
      message.threadParticipants = thread.participants;
    }
  }

  async getMessage(userId: string, messageId: string): Promise<MessageDto | undefined> {
    const db = getDb();
    const [row] = await db
      .select(MESSAGE_COLUMNS_WITH_BODY)
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.userId, userId)))
      .limit(1);
    if (!row) return undefined;

    const [dto] = await toMessageDtos(db, [row]);
    // Together, then applied in turn, as in `listMessages`.
    const [, avatars] = await Promise.all([
      this.attachThreadMetadata(userId, [dto]),
      EmailService.senderAvatarsOf([dto]),
    ]);
    EmailService.applySenderAvatars([dto], avatars);
    return dto;
  }

  /** Read an idempotent outbound message by its RFC Message-ID. */
  async findMessageByRfcMessageId(
    userId: string,
    rfcMessageId: string,
  ): Promise<MessageDto | null> {
    const [row] = await getDb()
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.userId, userId), eq(messages.messageId, rfcMessageId)))
      .limit(1);
    return row ? readMessageDto(getDb(), row.id) : null;
  }

  /**
   * Set some subset of the six flags.
   *
   * The mailbox `unseenMessages` write that used to follow is GONE: the count
   * is derived from `messages.seen`, so flipping the flag IS the update.
   */
  async updateMessageFlags(
    userId: string,
    messageId: string,
    flags: Partial<MessageFlagsDto>,
  ): Promise<MessageDto> {
    const updated = await this.writeMessageFlags(userId, messageId, flags);
    const dto = await readMessageDto(getDb(), updated.id);
    await emitEmailChanged({
      userId,
      id: dto.id,
      mailboxIds: [dto.mailboxId],
      reason: 'flags',
    });
    return dto;
  }

  /** {@link updateMessageFlags} without the read-back or the announcement. */
  private async writeMessageFlags(
    userId: string,
    messageId: string,
    flags: Partial<MessageFlagsDto>,
  ): Promise<{ id: string }> {
    const db = getDb();
    const owned = and(eq(messages.id, messageId), eq(messages.userId, userId));

    // An empty flag set is a no-op read, not an error. Drizzle refuses a `set`
    // with no columns.
    const [updated] =
      Object.keys(flags).length === 0
        ? await db.select({ id: messages.id }).from(messages).where(owned).limit(1)
        : await db.update(messages).set(flags).where(owned).returning({ id: messages.id });

    if (!updated) {
      throw new NotFoundError('Message not found');
    }
    return updated;
  }

  async moveMessage(
    userId: string,
    messageId: string,
    targetMailboxId: string,
  ): Promise<MessageDto> {
    const targetMailbox = await this.getMailboxById(userId, targetMailboxId);
    if (!targetMailbox) throw new NotFoundError('Target mailbox not found');

    const touched = await this.relocateMessage(userId, messageId, targetMailbox);
    const dto = await readMessageDto(getDb(), messageId);
    // A client viewing the folder the message is leaving needs to hear about
    // it just as much as one viewing the folder it lands in.
    await emitEmailChanged({ userId, id: dto.id, mailboxIds: touched, reason: 'moved' });
    return dto;
  }

  /**
   * Move one message without reading it back or announcing it, for the paths
   * that do either themselves. Answers the folders the move touched: the one
   * it left (none when it was already there), then `target`.
   */
  private async relocateMessage(
    userId: string,
    messageId: string,
    target: { id: string; specialUse: string | null },
  ): Promise<string[]> {
    const { matched, moved } = await getDb().transaction((tx) =>
      moveRows(tx, userId, eq(messages.id, messageId), target),
    );
    if (matched === 0) throw new NotFoundError('Message not found');
    return [...moved.map((row) => row.fromMailboxId), target.id];
  }

  /**
   * {@link relocateMessage} into the user's Trash.
   *
   * Which 404 wins is unchanged from when the message was read first: a
   * message that is not the caller's is reported before a missing Trash. The
   * extra read happens only on that path.
   */
  private async trashMessage(userId: string, messageId: string): Promise<string[]> {
    const trash = await this.getMailboxBySpecialUse(userId, '\\Trash');
    if (!trash) {
      const [owned] = await getDb()
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.id, messageId), eq(messages.userId, userId)))
        .limit(1);
      throw new NotFoundError(owned ? 'Trash mailbox not found' : 'Message not found');
    }
    return this.relocateMessage(userId, messageId, trash);
  }

  /**
   * The Sent row an inbound message is a copy of, when the user is receiving
   * their OWN outbound mail back (they addressed themselves, or were on the
   * list they replied to).
   *
   * Recognised by the `X-Oxy-Sent-Id` header every user message goes out with
   * — the relay may have replaced `Message-ID`, it does not touch that header —
   * and only when the message is from the user's own address and names a
   * message in their own Sent mailbox. A stranger copying the header onto mail
   * from another address links nothing.
   */
  private async findOwnSentOriginal(
    userId: string,
    recipientUsername: string,
    fromAddress: string,
    headers: Record<string, string>,
  ): Promise<string | null> {
    const sentId = headers[OXY_SENT_ID_HEADER.toLowerCase()]?.trim();
    if (!sentId) return null;
    if (
      extractUsername(fromAddress.trim().toLowerCase())?.toLowerCase() !==
      recipientUsername.trim().toLowerCase()
    ) {
      return null;
    }
    const sent = await this.getMailboxBySpecialUse(userId, '\\Sent');
    if (!sent) return null;
    const [original] = await getDb()
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.userId, userId),
          eq(messages.mailboxId, sent.id),
          eq(messages.messageId, sentId),
        ),
      )
      .limit(1);
    return original?.id ?? null;
  }

  /**
   * The row an inbound message was already stored as for this user, matched
   * on its RFC Message-ID (`messages_user_id_message_id_idx`).
   *
   * Sent and Drafts are not received copies: a message the user sent
   * themselves comes back under the Message-ID its Sent row carries, and must
   * still be stored as the inbound copy {@link findOwnSentOriginal} links. A
   * custom folder has no `special_use`, so the NULL is matched explicitly —
   * `NOT IN` alone would skip mail a filter filed there.
   */
  private async findDeliveredCopy(userId: string, messageId: string): Promise<string | null> {
    const [copy] = await getDb()
      .select({ id: messages.id })
      .from(messages)
      .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
      .where(
        and(
          eq(messages.userId, userId),
          eq(messages.messageId, messageId),
          or(
            isNull(mailboxes.specialUse),
            notInArray(mailboxes.specialUse, ['\\Sent', '\\Drafts']),
          ),
        ),
      )
      .limit(1);
    return copy?.id ?? null;
  }

  /**
   * Apply the same flag change to up to a hundred messages.
   *
   * `matchedCount` and `modifiedCount` are still reported separately because
   * the wire contract does: the first is how many of the requested ids the
   * caller owns, the second how many the write actually changed.
   */
  async bulkUpdateMessageFlags(
    userId: string,
    messageIds: string[],
    flags: Partial<MessageFlagsDto>,
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    if (messageIds.length === 0) return { matchedCount: 0, modifiedCount: 0 };
    const db = getDb();
    const owned = and(inArray(messages.id, messageIds), eq(messages.userId, userId));

    // "Already in the requested state" is what separates matched from modified:
    // a message the write would not change is not counted as modified. The
    // predicate is stated as the DISJUNCTION of the differing flags rather than
    // the negation of their conjunction — the same set by De Morgan, and it
    // composes with `and(...)` without a nullable operand in the middle.
    const differs = MESSAGE_FLAG_NAMES.flatMap((name) => {
      const value = flags[name];
      return value === undefined ? [] : [ne(MESSAGE_FLAG_COLUMNS[name], value)];
    });

    const [matchedRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(messages)
      .where(owned);
    const matchedCount = matchedRow?.count ?? 0;

    if (differs.length === 0) {
      return { matchedCount, modifiedCount: 0 };
    }

    const modified = await db
      .update(messages)
      .set(flags)
      .where(and(owned, or(...differs)))
      .returning({ id: messages.id, mailboxId: messages.mailboxId });

    // One event per changed message, one recount per folder they are in.
    await emitEmailChangedMany({
      userId,
      changes: modified.map((row) => ({ id: row.id, mailboxIds: [row.mailboxId] })),
      reason: 'flags',
    });

    return { matchedCount, modifiedCount: modified.length };
  }

  async bulkMoveMessages(
    userId: string,
    messageIds: string[],
    targetMailboxId: string,
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    const targetMailbox = await this.getMailboxById(userId, targetMailboxId);
    if (!targetMailbox) throw new NotFoundError('Target mailbox not found');
    if (messageIds.length === 0) return { matchedCount: 0, modifiedCount: 0 };

    const { matched, moved } = await getDb().transaction((tx) =>
      moveRows(tx, userId, inArray(messages.id, messageIds), targetMailbox),
    );

    await emitEmailChangedMany({
      userId,
      changes: moved.map((row) => ({
        id: row.id,
        mailboxIds: [row.fromMailboxId, targetMailbox.id],
      })),
      reason: 'moved',
    });

    return { matchedCount: matched, modifiedCount: moved.length };
  }

  async deleteMessage(userId: string, messageId: string, permanent = false): Promise<void> {
    if (!permanent) {
      // Move to Trash. Nothing reads the message back: this answers nothing.
      const touched = await this.trashMessage(userId, messageId);
      await emitEmailChanged({ userId, id: messageId, mailboxIds: touched, reason: 'moved' });
      return;
    }

    const db = getDb();
    const [message] = await db
      .select({
        id: messages.id,
        messageId: messages.messageId,
        mailboxId: messages.mailboxId,
        scheduledAt: messages.scheduledAt,
      })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.userId, userId)))
      .limit(1);
    if (!message) throw new NotFoundError('Message not found');

    // Unlink the attachments in the file manager first — it owns blob
    // lifecycle. The `message_attachments` rows themselves CASCADE.
    await this.deleteMessageAttachments(message);
    await db.transaction(async (tx) => {
      // First: the thread lock comes before any message row lock.
      await withThreadLock(tx, userId);
      // A scheduled message deleted before it is due is cancelled with it:
      // its claim must not go on answering its key as a send to come.
      if (message.scheduledAt) await unscheduleMessages(tx, userId, [message], 'deleted');
      const removed = await tx
        .delete(messages)
        .where(eq(messages.id, messageId))
        .returning(THREAD_MEMBER_COLUMNS);
      // It may have been the message holding its conversation together.
      await rethreadAfterDelete(tx, userId, removed);
    });
    await emitEmailChanged({
      userId,
      id: message.id,
      mailboxIds: [message.mailboxId],
      reason: 'deleted',
    });
  }

  /**
   * Mark every unread message of a folder read, in one statement. One event for
   * the folder (see {@link emptyMailbox}); the unread count follows from it.
   */
  async markMailboxRead(userId: string, mailboxId: string): Promise<{ modified: number }> {
    const mailbox = await this.getMailboxById(userId, mailboxId);
    if (!mailbox) throw new NotFoundError('Mailbox not found');

    const updated = await getDb()
      .update(messages)
      .set({ seen: true })
      .where(
        and(
          eq(messages.userId, userId),
          eq(messages.mailboxId, mailboxId),
          eq(messages.seen, false),
        ),
      )
      .returning({ id: messages.id });
    if (updated.length > 0) {
      await emitEmailChanged({ userId, id: mailboxId, mailboxIds: [mailboxId], reason: 'flags' });
    }
    return { modified: updated.length };
  }

  /**
   * Delete these messages for good, in one transaction under the thread lock:
   * scheduled sends are cancelled, the rows go, and the threads they held
   * together are re-knit. Attachments are unlinked by the caller first (the
   * file manager owns blob lifecycle). Returns the rows removed, with the
   * folder each was in.
   */
  private async deleteRowsForever(
    userId: string,
    ids: string[],
  ): Promise<{ id: string; mailboxId: string }[]> {
    if (ids.length === 0) return [];
    return getDb().transaction(async (tx) => {
      await withThreadLock(tx, userId);
      await unscheduleMessages(
        tx,
        userId,
        await scheduledAmong(tx, userId, inArray(messages.id, ids)),
        'deleted',
      );
      const removed = await tx
        .delete(messages)
        .where(and(eq(messages.userId, userId), inArray(messages.id, ids)))
        .returning({ ...THREAD_MEMBER_COLUMNS, id: messages.id, mailboxId: messages.mailboxId });
      await rethreadAfterDelete(tx, userId, removed);
      return removed.map((row) => ({ id: row.id, mailboxId: row.mailboxId }));
    });
  }

  /**
   * Delete up to 100 chosen messages for good, in one request. The same
   * sweep as {@link emptyMailbox} for a hand-picked set: the client used to
   * send one DELETE per message.
   */
  async bulkDeleteForever(
    userId: string,
    messageIds: string[],
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    if (messageIds.length === 0) return { matchedCount: 0, modifiedCount: 0 };
    await this.unlinkAttachmentsMatching(
      and(eq(messages.userId, userId), inArray(messages.id, messageIds)),
    );
    const removed = await this.deleteRowsForever(userId, messageIds);
    await emitEmailChangedMany({
      userId,
      changes: removed.map((row) => ({ id: row.id, mailboxIds: [row.mailboxId] })),
      reason: 'deleted',
    });
    return { matchedCount: removed.length, modifiedCount: removed.length };
  }

  /**
   * Move every message of one folder into another, in one request. This is
   * "select all" for archive, restore and move: the client no longer has to
   * hold the whole folder to act on it. Bounded transactions, like
   * {@link emptyMailbox}; one event naming both folders.
   */
  async moveMailboxMessages(
    userId: string,
    fromMailboxId: string,
    toMailboxId: string,
  ): Promise<{ moved: number }> {
    if (fromMailboxId === toMailboxId) throw new BadRequestError('Source and target are the same');
    const from = await this.getMailboxById(userId, fromMailboxId);
    if (!from) throw new NotFoundError('Mailbox not found');
    const target = await this.getMailboxById(userId, toMailboxId);
    if (!target) throw new NotFoundError('Target mailbox not found');

    const db = getDb();
    const inFolder = and(eq(messages.userId, userId), eq(messages.mailboxId, fromMailboxId));
    let moved = 0;
    for (;;) {
      const ids = await db
        .select({ id: messages.id })
        .from(messages)
        .where(inFolder)
        .orderBy(asc(messages.id))
        .limit(EMPTY_MAILBOX_BATCH_SIZE);
      if (ids.length === 0) break;
      const result = await db.transaction((tx) =>
        moveRows(
          tx,
          userId,
          inArray(
            messages.id,
            ids.map((row) => row.id),
          ),
          target,
        ),
      );
      moved += result.moved.length;
      if (ids.length < EMPTY_MAILBOX_BATCH_SIZE) break;
    }

    if (moved > 0) {
      await emitEmailChanged({
        userId,
        id: fromMailboxId,
        mailboxIds: [fromMailboxId, toMailboxId],
        reason: 'moved',
      });
    }
    return { moved };
  }

  /**
   * Empty Trash or Spam: delete for good every message the folder holds, in
   * one request. Any other folder is refused: this is the one sweep a person
   * asks for by name, and it must never reach mail they did not mean to lose.
   *
   * Attachments are unlinked first (the file manager owns blob lifecycle),
   * then rows go in bounded transactions so a large folder never holds the
   * thread lock, or one huge statement, for the whole sweep. Messages that
   * arrive meanwhile are swept too; the loop ends when the folder is empty.
   */
  async emptyMailbox(userId: string, mailboxId: string): Promise<{ deleted: number }> {
    const mailbox = await this.getMailboxById(userId, mailboxId);
    if (!mailbox) throw new NotFoundError('Mailbox not found');
    if (mailbox.specialUse !== '\\Trash' && mailbox.specialUse !== '\\Junk') {
      throw new BadRequestError('Only Trash and Spam can be emptied');
    }

    const db = getDb();
    const inFolder = and(eq(messages.userId, userId), eq(messages.mailboxId, mailboxId));
    await this.unlinkAttachmentsMatching(inFolder);

    let deleted = 0;
    for (;;) {
      const ids = await db
        .select({ id: messages.id })
        .from(messages)
        .where(inFolder)
        .limit(EMPTY_MAILBOX_BATCH_SIZE);
      if (ids.length === 0) break;
      deleted += (
        await this.deleteRowsForever(
          userId,
          ids.map((row) => row.id),
        )
      ).length;
      if (ids.length < EMPTY_MAILBOX_BATCH_SIZE) break;
    }

    // One event for the folder, not one per message: a client refetches the
    // folder it names, and a 10 000-row sweep must not send 10 000 frames.
    await emitEmailChanged({
      userId,
      id: mailboxId,
      mailboxIds: [mailboxId],
      reason: 'deleted',
    });
    return { deleted };
  }

  /**
   * Remove the draft a message was composed from, once that message has been
   * sent or scheduled. Only a row that is still the caller's draft is touched,
   * and a draft that is already gone is not an error: a retried send (same
   * Idempotency-Key) and the same draft sent from two devices both land here
   * a second time.
   */
  async deleteSentDraft(userId: string, draftId: string): Promise<void> {
    const db = getDb();
    const [draft] = await db
      .select({ id: messages.id, messageId: messages.messageId, mailboxId: messages.mailboxId })
      .from(messages)
      .where(and(eq(messages.id, draftId), eq(messages.userId, userId), eq(messages.draft, true)))
      .limit(1);
    if (!draft) return;

    // The sent copy links the same files under its own entity id, so dropping
    // the draft's links never orphans an attachment the sent message uses.
    await this.deleteMessageAttachments(draft);
    const removed = await db.transaction(async (tx) => {
      await withThreadLock(tx, userId);
      const gone = await tx
        .delete(messages)
        .where(
          and(eq(messages.id, draft.id), eq(messages.userId, userId), eq(messages.draft, true)),
        )
        .returning(THREAD_MEMBER_COLUMNS);
      // A reply draft can be the only link between two parts of a thread.
      await rethreadAfterDelete(tx, userId, gone);
      return gone;
    });
    if (removed.length === 0) return;

    await emitEmailChanged({
      userId,
      id: draft.id,
      mailboxIds: [draft.mailboxId],
      reason: 'deleted',
    });
  }

  // ─── Storing an incoming message (from SMTP inbound) ──────────────

  /** Queue the support forward of a message this mailbox already holds, unless it was spam. */
  private async forwardDeliveredCopy(
    userId: string,
    messageRowId: string,
    supportAddress: string,
  ): Promise<void> {
    const db = getDb();
    const [copy] = await db
      .select({
        mailboxId: messages.mailboxId,
        receivedAt: messages.receivedAt,
        spamScore: messages.spamScore,
      })
      .from(messages)
      .where(and(eq(messages.id, messageRowId), eq(messages.userId, userId)))
      .limit(1);
    if (!copy || isSpamScore(copy.spamScore)) return;
    await enqueueSupportEmailEvent(db, {
      ownerAccountId: userId,
      mailboxId: copy.mailboxId,
      messageId: messageRowId,
      supportAddress,
      receivedAt: copy.receivedAt,
    });
  }

  async storeIncomingMessage(params: {
    recipientUsername: string;
    /**
     * The envelope address it was sent to. Mail to a support address is also
     * queued for Gemies (`supportAddressOf`); it changes nothing else.
     */
    recipientAddress?: string;
    from: EmailAddress;
    /** The `Reply-To` header. The column existed and was read, but nothing wrote it. */
    replyTo?: EmailAddress | null;
    to: EmailAddress[];
    cc?: EmailAddress[];
    subject: string;
    text?: string;
    html?: string;
    messageId: string;
    inReplyTo?: string;
    references?: string[];
    date: Date;
    headers: Record<string, string>;
    attachments?: Array<{
      filename: string;
      contentType: string;
      content: Buffer;
      contentId?: string;
      isInline?: boolean;
    }>;
    spamScore?: number;
    spamAction?: string;
    aliasTag?: string;
    rawSize: number;
  }): Promise<MessageDto> {
    const db = getDb();
    // Resolve the recipient user. `lower(btrim(username))` matches
    // `users_lower_username_key`; a plain equality would not use it.
    const [user] = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(btrim(${users.username})) = lower(btrim(${params.recipientUsername}))`)
      .limit(1);
    if (!user) throw new NotFoundError('Recipient user not found');

    const userId = user.id;

    const isSpam = isSpamScore(params.spamScore);
    const supportAddress =
      params.recipientAddress && !isSpam ? supportAddressOf(params.recipientAddress) : null;

    // Already delivered: a sender's or Cloudflare's retry of a message this
    // user has. Answered with the stored copy and nothing else — no upload,
    // no filters, no push or emit — and before the quota check, so a retry
    // of mail that filled the mailbox is not refused as over quota.
    const delivered = await this.findDeliveredCopy(userId, params.messageId);
    if (delivered) {
      // The copy may have arrived through another address of the same mailbox
      // (`To: oxy@`, `Cc: support@`), which queued no forward.
      if (supportAddress) await this.forwardDeliveredCopy(userId, delivered, supportAddress);
      return readMessageDto(db, delivered);
    }

    await this.ensureMailboxes(userId);

    // Check quota
    await this.enforceQuota(userId, params.rawSize);

    // Determine target mailbox (Spam or Inbox)
    const targetSpecialUse = isSpam ? '\\Junk' : '\\Inbox';
    const mailbox = await this.getMailboxBySpecialUse(userId, targetSpecialUse);
    if (!mailbox) throw new NotFoundError('Target mailbox not found');

    // Upload attachments to the Oxy file manager (canonical asset storage).
    // The message persists a reference {fileId, name, contentType, size, ...};
    // the actual blob lives in the File model + S3 via assetService.
    const storedAttachments: MessageAttachment[] = [];
    const uploadedFiles: Array<{ fileId: string }> = [];
    // The files this delivery CREATED, removed again if the message is not
    // stored. `uploadFileDirect` hands back the user's own existing row when
    // they already hold these bytes — another message's attachment, or a file
    // of their own — and that row must outlive this failure.
    const createdFileIds: string[] = [];
    let storedMessageId: string;
    try {
      if (params.attachments && params.attachments.length > 0) {
        // Uploaded side by side, stored in the message's own order. Which
        // bytes the user already holds is read for every attachment first, so
        // the uploads still start in that order. A failed upload lets the ones
        // in flight finish, so every file this delivery created is in
        // `createdFileIds` before the catch below runs.
        const attachments = params.attachments;
        const heldIds = await mapWithConcurrency(
          attachments,
          INBOUND_UPLOAD_CONCURRENCY,
          async (att) => {
            const held = await findLiveFileBySha256ForOwner(
              createHash('sha256').update(att.content).digest('hex'),
              { ownerUserId: userId, systemOwner: null },
            );
            return held?.id ?? null;
          },
        );
        const uploaded = await mapWithConcurrency(
          attachments,
          INBOUND_UPLOAD_CONCURRENCY,
          async (att, index) => {
            const file = await assetService.uploadFileDirect(
              userId,
              att.content,
              att.contentType,
              att.filename,
              'private',
              { source: 'email-inbound' },
            );
            // Two attachments with the same bytes come back as the one row
            // the first of them created.
            if (file.id !== heldIds[index] && !createdFileIds.includes(file.id)) {
              createdFileIds.push(file.id);
            }
            return { att, file };
          },
        );
        for (const { att, file } of uploaded) {
          storedAttachments.push({
            fileId: file.id,
            name: file.originalName || att.filename,
            contentType: file.mime,
            size: file.size,
            ...(att.contentId ? { contentId: att.contentId } : {}),
            isInline: att.isInline ?? false,
          });
          uploadedFiles.push({ fileId: file.id });
        }
      }

      const totalSize = params.rawSize + storedAttachments.reduce((sum, a) => sum + a.size, 0);

      const sentCopyOf = await this.findOwnSentOriginal(
        userId,
        params.recipientUsername,
        params.from.address,
        params.headers,
      );

      const receivedAt = new Date();
      storedMessageId = await insertMessageWithChildren(
        db,
        {
          userId,
          mailboxId: mailbox.id,
          messageId: params.messageId,
          fromName: params.from.name?.trim() ? params.from.name.trim() : null,
          fromAddress: params.from.address.trim().toLowerCase(),
          ...(params.replyTo?.address.trim()
            ? {
                replyToName: params.replyTo.name?.trim() ? params.replyTo.name.trim() : null,
                replyToAddress: params.replyTo.address.trim().toLowerCase(),
              }
            : {}),
          subject: params.subject,
          text: params.text,
          html: params.html,
          headers: params.headers,
          spamScore: params.spamScore,
          spamAction: params.spamAction,
          size: totalSize,
          inReplyTo: params.inReplyTo,
          references: params.references ?? [],
          aliasTag: params.aliasTag,
          sentCopyOf,
          readReceiptRequested: Boolean(params.headers['disposition-notification-to']),
          date: params.date,
          receivedAt,
        },
        { to: params.to, cc: params.cc ?? [] },
        storedAttachments,
        async (transaction, messageId) => {
          await enqueueInboxMessageEvents(transaction, {
            ownerAccountId: userId,
            mailboxId: mailbox.id,
            messageId,
            senderAddress: params.from.address,
            subject: params.subject,
            headers: params.headers,
            receivedAt,
            snippet: buildSnippet(params.text, params.html),
            folder: isSpam ? 'spam' : 'inbox',
          });
          if (supportAddress) {
            await enqueueSupportEmailEvent(transaction, {
              ownerAccountId: userId,
              mailboxId: mailbox.id,
              messageId,
              supportAddress,
              receivedAt,
            });
          }
        },
      );
    } catch (err) {
      await discardInboundUploads(userId, createdFileIds);
      throw err;
    }

    // Link each uploaded file to the newly-stored Message under the oxy-mail
    // app namespace. Best-effort: if linking fails the message is already
    // persisted and the file is owned by the recipient, so the inbound path
    // must not fail.
    if (uploadedFiles.length > 0) {
      const msgIdForLink = storedMessageId;
      await Promise.all(
        uploadedFiles.map(async ({ fileId }) => {
          try {
            await assetService.linkFile(fileId, {
              applicationId: INBOX_APPLICATION_ID,
              entityType: 'message',
              entityId: msgIdForLink,
              createdByUserId: userId,
            });
          } catch (err) {
            logger.warn('Failed to link inbound attachment to message', {
              fileId,
              messageId: msgIdForLink,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }),
      );
    }

    logger.info('Incoming email stored', {
      userId,
      from: params.from.address,
      subject: params.subject,
      mailbox: mailbox.name,
    });

    // Fire-and-forget AI processing (non-blocking, only for non-spam)
    if (!isSpam) {
      aiLabelingService.enqueueClassification(userId, storedMessageId);
      cardExtractionService.extractAndUpdate(userId, storedMessageId).catch((err) => {
        logger.warn('Card extraction failed', { msgId: storedMessageId, error: String(err) });
      });
    }

    // The user's filters run BEFORE anything is announced. They used to be
    // fire-and-forget, racing the push and `email:new` below — so a message a
    // rule moved out of the Inbox, marked read or deleted still buzzed the
    // phone and toasted on every open client. A failing rule is logged and
    // delivery carries on: the message is stored, and that is what matters.
    let filedByRules: string[] = [];
    try {
      filedByRules = await this.applyFilters(userId, storedMessageId);
    } catch (err) {
      logger.warn('Email filter application failed', {
        messageId: storedMessageId,
        error: String(err),
      });
    }

    // Fire-and-forget global auto-forwarding (non-blocking, only for non-spam)
    if (!isSpam) {
      this.applyGlobalAutoForward(userId, storedMessageId).catch((err) => {
        logger.warn('Global auto-forward failed', { userId, error: String(err) });
      });
    }

    const dto = await readMessageDto(db, storedMessageId);

    // Still unread where it was delivered: the filters left it as new mail, so
    // it is announced as new mail. Anything else — moved (archived, deleted to
    // Trash, filed), or marked read — is not news to the user.
    const stillNew = dto.mailboxId === mailbox.id && !dto.flags.seen;

    if (!stillNew) {
      // The filter actions announce nothing of their own — nothing had been
      // told about this message yet — so this one event names every folder
      // they touched, the delivery folder first. No toast, no unread bump.
      await emitEmailChanged({
        userId,
        id: dto.id,
        mailboxIds: [...new Set([mailbox.id, ...filedByRules, dto.mailboxId])],
        reason: dto.mailboxId === mailbox.id ? 'flags' : 'moved',
      });
      return dto;
    }

    // Fire-and-forget push notification (non-blocking, only for non-spam)
    if (!isSpam) {
      const senderName = params.from.name || params.from.address;
      const pushBody = params.subject || '(no subject)';
      void sendInboxEmailPush({
        userId,
        title: senderName,
        body: pushBody,
        messageId: storedMessageId,
        mailboxId: mailbox.id,
      });
    }

    // Realtime fan-out lives HERE, at the one chokepoint every ingest path goes
    // through, and no longer in `routes/emailInbound.ts`. When the emit sat in
    // that route, only mail arriving via the Cloudflare Email Routing webhook
    // reached a connected client; the SMTP listener, `.eml` import and the
    // welcome message all stored a row and announced nothing. Awaited, not
    // fire-and-forget, so the ordering "row committed, then announced" is the
    // one callers and tests observe.
    await emitEmailNew({
      userId,
      id: dto.id,
      messageId: dto.messageId,
      mailboxId: dto.mailboxId,
      receivedAt: dto.receivedAt,
      from: params.from.name
        ? { name: params.from.name, address: params.from.address }
        : { address: params.from.address },
      subject: params.subject,
      text: params.text,
      html: params.html,
    });

    return dto;
  }

  // ─── Read Receipt (MDN) ────────────────────────────────────────────

  /**
   * Send an MDN (Message Disposition Notification) for a message that requested one.
   * RFC 3798 compliant: multipart/report with human-readable and machine-readable parts.
   */
  async sendReadReceipt(userId: string, messageId: string): Promise<void> {
    const db = getDb();
    // `headers` is PROTECTED: naming it is the sanctioned opt-in, and this is a
    // server-only path that needs exactly one header out of it.
    const [message] = await db
      .select({
        messageId: messages.messageId,
        subject: messages.subject,
        readReceiptRequested: messages.readReceiptRequested,
        readReceiptSent: messages.readReceiptSent,
        headers: messages.headers,
      })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.userId, userId)))
      .limit(1);
    if (!message) throw new NotFoundError('Message not found');

    if (!message.readReceiptRequested) {
      throw new BadRequestError('This message did not request a read receipt');
    }
    if (message.readReceiptSent) {
      throw new BadRequestError('Read receipt has already been sent');
    }

    // Get the Disposition-Notification-To address from headers
    const dntAddress = message.headers['disposition-notification-to'];
    if (!dntAddress) {
      throw new BadRequestError('Missing Disposition-Notification-To header');
    }

    // Parse the notification address (may be "Name <email>" or just "email")
    const emailMatch = dntAddress.match(/<([^>]+)>/) || dntAddress.match(/([^\s,]+@[^\s,]+)/);
    const notifyEmail = emailMatch ? emailMatch[1] : dntAddress.trim();

    // Get user info for the From address
    const user = await loadSenderIdentity(db, userId);
    if (!user?.username) throw new BadRequestError('User must have a username');

    const fromAddress = resolveEmailAddress(user.username);
    const fromName = resolveEmailFromName(user);

    await smtpOutbound.sendMdn({
      from: { name: fromName, address: fromAddress },
      to: notifyEmail,
      originalRecipient: fromAddress,
      originalMessageId: message.messageId,
      originalSubject: message.subject,
    });

    // Mark receipt as sent
    await db
      .update(messages)
      .set({ readReceiptSent: true })
      .where(and(eq(messages.id, messageId), eq(messages.userId, userId)));

    logger.info('Read receipt (MDN) sent', { userId, messageId, to: notifyEmail });
  }

  // ─── Compose & save draft / send ──────────────────────────────────

  async saveDraft(
    userId: string,
    draft: {
      to?: EmailAddress[];
      cc?: EmailAddress[];
      bcc?: EmailAddress[];
      subject?: string;
      text?: string;
      html?: string;
      inReplyTo?: string;
      references?: string[];
      attachments?: MessageAttachment[];
      existingDraftId?: string;
      expectedRevision?: number;
    },
  ): Promise<MessageDto> {
    await this.ensureMailboxes(userId);
    const db = getDb();
    const draftsMailbox = await this.getMailboxBySpecialUse(userId, '\\Drafts');
    if (!draftsMailbox) throw new NotFoundError('Drafts mailbox not found');

    const user = await loadSenderIdentity(db, userId);
    if (!user?.username) throw new BadRequestError('User must have a username to send email');

    const fromAddress = resolveEmailAddress(user.username);
    const size = this.calculateMessageStorageSize(draft);

    if (draft.existingDraftId) {
      // Update an existing draft, recipients included. The three headers are a
      // child table now, so "replace the arrays" is a delete plus an insert —
      // in the SAME transaction as the parent update, or a crash between them
      // leaves the draft addressed to a mixture of two edits.
      // Bound outside the closure so the narrowing survives into it.
      const existingDraftId = draft.existingDraftId;
      const replaced = await db.transaction(async (tx) => {
        // First: the thread lock comes before any message row lock.
        await withThreadLock(tx, userId);
        const [before] = await tx
          .select(THREAD_KEY_COLUMNS)
          .from(messages)
          .where(and(eq(messages.id, existingDraftId), eq(messages.userId, userId)))
          .limit(1);
        const [updated] = await tx
          .update(messages)
          .set({
            subject: draft.subject ?? '',
            text: draft.text,
            html: draft.html,
            inReplyTo: draft.inReplyTo,
            references: draft.references ?? [],
            size,
            date: new Date(),
            draftRevision: sql`${messages.draftRevision} + 1`,
          })
          .where(
            and(
              eq(messages.id, existingDraftId),
              eq(messages.userId, userId),
              eq(messages.draft, true),
              ...(draft.expectedRevision === undefined
                ? []
                : [eq(messages.draftRevision, draft.expectedRevision)]),
            ),
          )
          .returning({ id: messages.id, ...THREAD_KEY_COLUMNS });
        if (!updated) return undefined;
        // A reply draft whose In-Reply-To or References changed may have
        // moved between conversations.
        if (before && threadKeysDiffer(before, updated)) {
          await rethread(tx, userId, [updated.id]);
        }

        await tx.delete(messageRecipients).where(eq(messageRecipients.messageId, updated.id));
        const recipientRows = (['to', 'cc', 'bcc'] as const).flatMap((kind) =>
          (draft[kind] ?? []).map((address, ord) => ({
            messageId: updated.id,
            kind,
            ord,
            name: address.name?.trim() ? address.name.trim() : null,
            address: address.address.trim().toLowerCase(),
          })),
        );
        if (recipientRows.length > 0) {
          await tx.insert(messageRecipients).values(recipientRows);
        }
        await tx.delete(messageAttachments).where(eq(messageAttachments.messageId, updated.id));
        if (draft.attachments && draft.attachments.length > 0) {
          await tx.insert(messageAttachments).values(
            draft.attachments.map((attachment, ord) => ({
              messageId: updated.id,
              ord,
              fileId: attachment.fileId,
              name: attachment.name,
              contentType: attachment.contentType,
              size: attachment.size,
              contentId: attachment.contentId ?? null,
              isInline: attachment.isInline,
            })),
          );
        }
        return updated.id;
      });

      if (replaced) return readMessageDto(db, replaced);
      if (draft.expectedRevision !== undefined) {
        const [current] = await db
          .select({ draftRevision: messages.draftRevision })
          .from(messages)
          .where(
            and(
              eq(messages.id, existingDraftId),
              eq(messages.userId, userId),
              eq(messages.draft, true),
            ),
          )
          .limit(1);
        if (current) {
          throw new ConflictError('Draft changed on another device', {
            draftId: existingDraftId,
            currentRevision: current.draftRevision,
          });
        }
        // The client held a revision of this draft, so it existed; it is gone
        // now because it was sent or deleted. Creating it again would put a
        // message that already left back into Drafts.
        throw new ConflictError('Draft was sent or deleted', {
          draftId: existingDraftId,
          currentRevision: null,
        });
      }
    }

    // Create new draft
    const now = new Date();
    const created = await insertMessageWithChildren(
      db,
      {
        userId,
        mailboxId: draftsMailbox.id,
        messageId: `<${randomUUID()}@${EMAIL_DOMAIN}>`,
        fromName: resolveEmailFromName(user) || null,
        fromAddress,
        subject: draft.subject ?? '',
        text: draft.text,
        html: draft.html,
        seen: true,
        draft: true,
        size,
        inReplyTo: draft.inReplyTo,
        references: draft.references ?? [],
        date: now,
        receivedAt: now,
      },
      { to: draft.to, cc: draft.cc, bcc: draft.bcc },
      draft.attachments ?? [],
    );

    return readMessageDto(db, created);
  }

  /**
   * Where this user's sent mail is filed, and how many bytes they may store.
   * Read BEFORE a filing's transaction opens, so that transaction never waits
   * on a second pooled connection while it holds its own.
   */
  async sentFilingTarget(userId: string): Promise<SentFilingTarget> {
    await this.ensureMailboxes(userId);
    const { sentMailboxId, storageLimit } = await this.sendPreflight(userId);
    if (!sentMailboxId) throw new NotFoundError('Sent mailbox not found');
    return { mailboxId: sentMailboxId, storageLimit };
  }

  /**
   * What one send needs to know about its sender, read ONCE and handed to
   * {@link enforceSendLimit} and to the filing: the tier, the bytes it may
   * store, and its Sent folder. A send used to read the tier twice and look
   * Sent up twice, in turn.
   *
   * Per request, never cached across requests: a tier read before an upgrade
   * would go on refusing the upgraded account. (The ledger's Inbox Plus grant
   * is cached for seconds, but only a grant: a "no" is always read afresh.)
   *
   * `sentMailboxId` is null for an account with no Sent folder yet. Nothing is
   * provisioned here; the filing then takes {@link sentFilingTarget}'s path,
   * which provisions — or refuses — where it always has.
   */
  async sendPreflight(userId: string): Promise<SendPreflight> {
    const [tier, sentMailbox] = await Promise.all([
      this.getUserTier(userId),
      this.getMailboxBySpecialUse(userId, '\\Sent'),
    ]);
    return {
      tier,
      sentMailboxId: sentMailbox?.id ?? null,
      storageLimit: EMAIL_QUOTAS[tier].storage,
    };
  }

  /**
   * File a sent message in Sent on `db` — the caller's transaction when the
   * filing must commit together with its delivery claim — and link its
   * delivery in that same transaction. Announces nothing: a row in an
   * uncommitted transaction is not there yet for any other device;
   * {@link storeSentMessage} files and announces.
   *
   * Refuses a message that does not fit the storage quota (body and attachment
   * bytes) before inserting anything.
   */
  async fileSentMessage(
    db: DatabaseOrTransaction,
    userId: string,
    target: SentFilingTarget,
    messageData: SentMessageInput,
  ): Promise<string> {
    const size = this.calculateMessageStorageSize(messageData);
    refuseOverQuota(await storedBytes(db, userId), size, target.storageLimit);

    const now = new Date();
    const { deliveryId } = messageData;
    return insertMessageWithChildren(
      db,
      {
        userId,
        mailboxId: target.mailboxId,
        messageId: messageData.messageId,
        relayMessageId: messageData.relayMessageId ?? null,
        fromName: messageData.from.name?.trim() ? messageData.from.name.trim() : null,
        fromAddress: messageData.from.address.trim().toLowerCase(),
        subject: messageData.subject,
        text: messageData.text,
        html: messageData.html,
        seen: true,
        size,
        inReplyTo: messageData.inReplyTo,
        references: messageData.references ?? [],
        date: now,
        receivedAt: now,
      },
      { to: messageData.to, cc: messageData.cc, bcc: messageData.bcc },
      messageData.attachments ?? [],
      deliveryId ? (tx, created) => linkOutboxToMessage(deliveryId, created, tx) : undefined,
    );
  }

  /** File a message in Sent, and announce it. */
  async storeSentMessage(userId: string, messageData: SentMessageInput): Promise<MessageDto> {
    const db = getDb();
    const target = await this.sentFilingTarget(userId);
    const created = await this.fileSentMessage(db, userId, target, messageData);
    const dto = await readMessageDto(db, created);
    // A second device showing the Sent folder should see the message the moment
    // it is filed, not on its next refresh.
    await emitEmailChanged({
      userId,
      id: dto.id,
      mailboxIds: [dto.mailboxId],
      reason: 'sent',
    });
    return dto;
  }

  /**
   * Record the id a relay delivered a filed message under (SES replaces ours),
   * so an answer naming it joins the conversation. Only a relay that rewrote
   * the header has one to record.
   */
  async recordRelayMessageId(
    userId: string,
    messageRowId: string,
    relayMessageId: string,
  ): Promise<void> {
    await getDb().transaction(async (tx) => {
      await withThreadLock(tx, userId);
      const updated = await tx
        .update(messages)
        .set({ relayMessageId })
        .where(and(eq(messages.id, messageRowId), eq(messages.userId, userId)))
        .returning({ id: messages.id });
      // A new key: an answer that already arrived naming it joins this thread.
      if (updated.length > 0) await rethread(tx, userId, [messageRowId]);
    });
  }

  /** The mailbox one of this user's messages is in, for a change signal. */
  async mailboxOf(userId: string, messageRowId: string): Promise<string | null> {
    const [row] = await getDb()
      .select({ mailboxId: messages.mailboxId })
      .from(messages)
      .where(and(eq(messages.id, messageRowId), eq(messages.userId, userId)))
      .limit(1);
    return row?.mailboxId ?? null;
  }

  // ─── Snooze ──────────────────────────────────────────────────────────

  async snoozeMessage(userId: string, messageId: string, until: Date): Promise<MessageDto> {
    const db = getDb();
    const [message] = await db
      .select({
        id: messages.id,
        mailboxId: messages.mailboxId,
        snoozedUntil: messages.snoozedUntil,
      })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.userId, userId)))
      .limit(1);
    if (!message) throw new NotFoundError('Message not found');

    const snoozedMailbox = await this.getMailboxBySpecialUse(userId, '\\Snoozed');
    if (!snoozedMailbox) throw new NotFoundError('Snoozed mailbox not found');

    // Already snoozed — just update the time; the message is already in the
    // Snoozed folder and `snoozed_from_mailbox` still holds where it came from.
    const update = message.snoozedUntil
      ? { snoozedUntil: until }
      : {
          snoozedUntil: until,
          snoozedFromMailbox: message.mailboxId,
          mailboxId: snoozedMailbox.id,
        };
    await db.transaction(async (tx) => {
      // A scheduled message snoozed out of Sent is no longer going out.
      await unscheduleMessages(
        tx,
        userId,
        await scheduledAmong(tx, userId, eq(messages.id, message.id)),
        'kept',
      );
      await tx.update(messages).set(update).where(eq(messages.id, message.id));
    });

    logger.info('Message snoozed', { userId, messageId, until: until.toISOString() });
    return readMessageDto(db, message.id);
  }

  async unsnoozeMessage(userId: string, messageId: string): Promise<MessageDto> {
    const db = getDb();
    const [message] = await db
      .select({
        id: messages.id,
        snoozedUntil: messages.snoozedUntil,
        snoozedFromMailbox: messages.snoozedFromMailbox,
      })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.userId, userId)))
      .limit(1);
    if (!message) throw new NotFoundError('Message not found');
    if (!message.snoozedUntil || !message.snoozedFromMailbox) {
      throw new BadRequestError('Message is not snoozed');
    }

    await db
      .update(messages)
      .set({
        mailboxId: message.snoozedFromMailbox,
        snoozedUntil: null,
        snoozedFromMailbox: null,
        // Mark as unseen so it stands out when it reappears
        seen: false,
      })
      .where(eq(messages.id, message.id));

    logger.info('Message unsnoozed', { userId, messageId });
    return readMessageDto(db, message.id);
  }

  /** How many snoozed messages one pass of the cron wakes; the rest wait a minute. */
  private static readonly SNOOZE_BATCH = 200;

  /**
   * Process the snoozed messages whose snooze time has passed, longest
   * overdue first, at most {@link SNOOZE_BATCH} a pass so one backlog cannot
   * keep a pass running past the next. Through `messages_snoozed_until_idx`.
   * Called by the snooze cron job every minute.
   */
  async processSnoozedMessages(): Promise<number> {
    const now = new Date();
    const due = await getDb()
      .select({ id: messages.id, userId: messages.userId })
      .from(messages)
      .where(
        and(
          lte(messages.snoozedUntil, now),
          isNotNull(messages.snoozedUntil),
          isNotNull(messages.snoozedFromMailbox),
        ),
      )
      .orderBy(asc(messages.snoozedUntil))
      .limit(EmailService.SNOOZE_BATCH);

    let count = 0;
    for (const msg of due) {
      try {
        await this.unsnoozeMessage(msg.userId, msg.id);
        count++;
      } catch (err) {
        logger.error(
          'Failed to unsnooze message',
          err instanceof Error ? err : new Error(String(err)),
          {
            messageId: msg.id,
          },
        );
      }
    }

    if (count > 0) {
      logger.info('Snooze cron processed', { count });
    }
    return count;
  }

  // ─── Schedule Send ──────────────────────────────────────────────────

  /**
   * Store a message in the Sent mailbox as a scheduled message (not yet dispatched).
   * The cron job will send it when `scheduledAt` arrives.
   *
   * Under an Idempotency-Key it takes the same claim an immediate send takes,
   * in the transaction that files it, so a double press of Schedule — or
   * Schedule racing Send now — files and sends ONE message, and a repeat of
   * the key with a different message is refused (`refuseReusedSendKey`).
   */
  async scheduleMessage(
    userId: string,
    params: {
      from: EmailAddress;
      to: EmailAddress[];
      cc?: EmailAddress[];
      bcc?: EmailAddress[];
      subject: string;
      text?: string;
      html?: string;
      inReplyTo?: string;
      references?: string[];
      attachments?: MessageAttachment[];
      idempotencyKey?: string;
      scheduledAt: Date;
    },
  ): Promise<MessageDto> {
    await this.ensureMailboxes(userId);
    const db = getDb();
    const sentMailbox = await this.getMailboxBySpecialUse(userId, '\\Sent');
    if (!sentMailbox) throw new NotFoundError('Sent mailbox not found');

    const key = params.idempotencyKey;
    const messageId = key ? idempotentMessageId(userId, key) : `<${randomUUID()}@${EMAIL_DOMAIN}>`;
    const requested: EmailOutboxPayload = {
      from: params.from,
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      subject: params.subject,
      text: params.text,
      html: params.html,
      inReplyTo: params.inReplyTo,
      references: params.references,
      attachments: params.attachments,
    };

    if (key) {
      const claimed = await findSendClaim(userId, key);
      if (claimed) return this.answerScheduleRepeat(userId, claimed, requested);
      // Scheduled under this key before scheduled sends were claimed.
      const { sent, row: filed } = await this.sentUnderKey(userId, undefined, messageId);
      if (filed) {
        refuseReusedSendKey(await this.filedOutboundPayload(userId, filed.id), requested, sent);
        return filed;
      }
    }

    // Count body + attachment bytes toward the storage quota.
    const size = this.calculateMessageStorageSize(params);
    await this.enforceQuota(userId, size);

    const now = new Date();
    const filing = await inClaimTransaction(
      async (tx): Promise<{ repeatOf: typeof emailOutbox.$inferSelect } | { created: string }> => {
        if (key) {
          const taken = await claimSend(
            {
              userId,
              idempotencyKey: key,
              messageId,
              payload: requested,
              owner: `scheduled:${randomUUID()}`,
              scheduled: true,
            },
            tx,
          );
          if (!taken.claimed) return { repeatOf: taken.existing };
        }
        const created = await insertMessageWithChildren(
          tx,
          {
            userId,
            mailboxId: sentMailbox.id,
            messageId,
            fromName: params.from.name?.trim() ? params.from.name.trim() : null,
            fromAddress: params.from.address.trim().toLowerCase(),
            subject: params.subject,
            text: params.text,
            html: params.html,
            seen: true,
            size,
            inReplyTo: params.inReplyTo,
            references: params.references ?? [],
            scheduledAt: params.scheduledAt,
            date: now,
            receivedAt: now,
          },
          { to: params.to, cc: params.cc, bcc: params.bcc },
          params.attachments ?? [],
        );
        return { created };
      },
    );
    if ('repeatOf' in filing) return this.answerScheduleRepeat(userId, filing.repeatOf, requested);

    const dto = await readMessageDto(db, filing.created);

    logger.info('Message scheduled', {
      userId,
      messageId: dto.messageId,
      scheduledAt: params.scheduledAt.toISOString(),
    });

    return dto;
  }

  /**
   * The send an Idempotency-Key already made — its claim, when it took one —
   * as a repeat of the key is answered or refused with: its Sent row (by the
   * claim's link, else by its Message-ID) and where it stands.
   */
  async sentUnderKey(
    userId: string,
    claim: typeof emailOutbox.$inferSelect | undefined,
    messageId: string,
  ): Promise<{ sent: SentUnderKey; row: MessageDto | null }> {
    const row =
      (claim?.messageRowId
        ? await this.getMessage(userId, claim.messageRowId)
        : await this.findMessageByRfcMessageId(userId, messageId)) ?? null;
    const deliveryState = ((): SentUnderKeyState => {
      if (!claim) {
        if (row?.scheduledAt) return 'scheduled';
        // Unscheduled before scheduled sends took claims: its delivery is the
        // cancelled row recorded then, which the message reads as failed.
        if (row?.delivery?.errorCode === 'cancelled') return 'cancelled';
        return row?.delivery?.state ?? 'unknown';
      }
      if (claim.status === 'cancelled') return 'cancelled';
      // A waiting scheduled claim whose message is gone will never be sent.
      if (isWaitingScheduledClaim(claim)) return row?.scheduledAt ? 'scheduled' : 'cancelled';
      return toMessageDelivery(claim).state;
    })();
    return {
      row,
      sent: {
        id: row?.id ?? null,
        messageId,
        deliveryState,
        scheduledAt: deliveryState === 'scheduled' ? (row?.scheduledAt ?? null) : null,
      },
    };
  }

  /**
   * Answer a repeat of a scheduled send's key with the message the key already
   * made — scheduled, or sent now by a Send that won the key — if it asks for
   * the same message.
   */
  private async answerScheduleRepeat(
    userId: string,
    claim: typeof emailOutbox.$inferSelect,
    requested: EmailOutboxPayload,
  ): Promise<MessageDto> {
    const { sent, row: filed } = await this.sentUnderKey(userId, claim, claim.messageId);
    refuseReusedSendKey(claim.payload, requested, sent);
    if (!filed) {
      throw new ConflictError('This message was already sent, and its Sent copy is gone', {
        messageId: claim.messageId,
      });
    }
    return filed;
  }

  /**
   * What one of this user's filed messages asks to send, rebuilt from its row:
   * the payload a scheduled send is delivered with, and what a repeat of the
   * Idempotency-Key it was filed under is compared with.
   */
  async filedOutboundPayload(userId: string, messageRowId: string): Promise<EmailOutboxPayload> {
    const db = getDb();
    const [row] = await db
      .select(FILED_PAYLOAD_COLUMNS)
      .from(messages)
      .where(and(eq(messages.id, messageRowId), eq(messages.userId, userId)))
      .limit(1);
    if (!row) throw new NotFoundError('Message not found');
    return filedPayloadOf(db, row);
  }

  /** How many scheduled messages one pass of the cron sends; the rest wait a minute. */
  private static readonly SCHEDULED_BATCH = 100;

  /**
   * Process the scheduled messages whose send time has passed, earliest
   * first, at most {@link SCHEDULED_BATCH} a pass. Through
   * `messages_scheduled_at_idx`. Only the ids are read up front; each message's
   * body is read when its turn comes, so a backlog is never held in memory.
   * Called by the scheduled send cron job every minute.
   */
  async processScheduledMessages(): Promise<number> {
    const db = getDb();
    const now = new Date();
    const due = await db
      .select({
        id: messages.id,
        messageId: messages.messageId,
        userId: messages.userId,
        mailboxId: messages.mailboxId,
      })
      .from(messages)
      .where(and(lte(messages.scheduledAt, now), isNotNull(messages.scheduledAt)))
      .orderBy(asc(messages.scheduledAt), asc(messages.id))
      .limit(EmailService.SCHEDULED_BATCH);

    let count = 0;
    for (const msg of due) {
      try {
        const [filed] = await db
          .select(FILED_PAYLOAD_COLUMNS)
          .from(messages)
          .where(eq(messages.id, msg.id))
          .limit(1);
        // Deleted since the pass started: nothing to send.
        if (!filed) continue;
        const payload = await filedPayloadOf(db, filed);

        // Taking the message off the schedule IS the claim: of two tasks that
        // both read it as due, only one clears `scheduledAt`, and it commits
        // together with the delivery row, so a crash leaves neither. The
        // delivery is then the outbox's, like any other send — tracked on the
        // message, retried on a transient failure instead of every minute.
        const claim = await db.transaction(async (tx) => {
          // Hold the row first — the lock order of every unscheduling path
          // (row, then claim) — and see where it is now.
          const [held] = await tx
            .select({ mailboxId: messages.mailboxId })
            .from(messages)
            .where(and(eq(messages.id, msg.id), isNotNull(messages.scheduledAt)))
            .for('update');
          if (!held) return null;
          // Only a message still in Sent goes out. One the user moved away —
          // to Trash, Snoozed, any folder — is unscheduled instead, by the
          // same helper every other path uses, and says so on the message:
          // restoring it later sends nothing.
          const [folder] = await tx
            .select({ specialUse: mailboxes.specialUse })
            .from(mailboxes)
            .where(eq(mailboxes.id, held.mailboxId))
            .limit(1);
          if (folder?.specialUse !== '\\Sent') {
            await unscheduleMessages(tx, msg.userId, [msg], 'kept');
            return { unscheduled: true as const };
          }
          await tx.update(messages).set({ scheduledAt: null }).where(eq(messages.id, msg.id));
          // A send scheduled under a key holds its claim since it was filed;
          // it becomes the delivery now. One without is claimed here.
          const adopted = await adoptScheduledClaim(tx, {
            userId: msg.userId,
            messageId: msg.messageId,
            messageRowId: msg.id,
            payload,
            owner: `scheduled:${randomUUID()}`,
          });
          if (adopted) return adopted;
          return claimSend(
            {
              userId: msg.userId,
              messageId: msg.messageId,
              messageRowId: msg.id,
              payload,
              owner: `scheduled:${randomUUID()}`,
            },
            tx,
          );
        });
        if (!claim) continue;
        if ('unscheduled' in claim) {
          await emitEmailChanged({
            userId: msg.userId,
            id: msg.id,
            mailboxIds: [msg.mailboxId],
            reason: 'delivery',
          });
          continue;
        }
        if (claim.claimed) await deliverClaimed(claim.row);
        count++;
      } catch (err) {
        logger.error(
          'Failed to send scheduled message',
          err instanceof Error ? err : new Error(String(err)),
          {
            messageId: msg.id,
          },
        );
      }
    }

    if (count > 0) {
      logger.info('Scheduled send cron processed', { count });
    }
    return count;
  }

  // ─── Thread / Conversation ─────────────────────────────────────────

  /**
   * Every message in the anchor's thread, oldest first.
   *
   * The same stored `thread_id` `attachThreadMetadata` counts — one definition
   * of "same thread", so a list that says `threadCount: 5` can never open onto
   * a thread view showing three.
   *
   * The anchor always carries its own thread id, so no separate dedup-and-append
   * step is needed — the read returns it whether or not it has any counterpart.
   */
  async getThread(userId: string, messageId: string): Promise<MessageDto[]> {
    const db = getDb();
    const [anchor] = await db
      .select({ id: messages.id, threadId: messages.threadId })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.userId, userId)))
      .limit(1);
    if (!anchor) throw new NotFoundError('Message not found');

    const memberRows = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.userId, userId), eq(messages.threadId, anchor.threadId)));

    const rows = await db
      .select(MESSAGE_COLUMNS_WITH_BODY)
      .from(messages)
      .where(
        inArray(
          messages.id,
          memberRows.map((row) => row.id),
        ),
      )
      .orderBy(asc(messages.date), asc(messages.id));

    // A message the user sent to a list that included themselves arrives back
    // as a second row. The conversation shows it once: the Sent copy.
    const memberIds = new Set(rows.map((row) => row.id));
    const shown = rows.filter((row) => row.sentCopyOf === null || !memberIds.has(row.sentCopyOf));

    const thread = await toMessageDtos(db, shown);
    const stableThreadId = memberRows.map((row) => row.id).sort()[0];
    if (stableThreadId) {
      for (const message of thread) message.threadId = stableThreadId;
    }
    await EmailService.enrichWithAvatars(thread);

    return thread;
  }

  // ─── Labels ──────────────────────────────────────────────────────────

  async listLabels(userId: string): Promise<Array<LabelDto | (typeof SYSTEM_LABELS)[number]>> {
    const custom = await getDb()
      .select()
      .from(labelsTable)
      .where(eq(labelsTable.userId, userId))
      .orderBy(asc(labelsTable.order), asc(labelsTable.name));

    // A row left over from when the system labels were seeded per user is
    // shadowed by its constant, so the list never shows the same name twice.
    const own = custom
      .filter((label) => !isSystemLabel(label.name))
      .map((label) => toLabelDto(label));
    return [...SYSTEM_LABELS, ...own];
  }

  async createLabel(userId: string, name: string, color: string): Promise<LabelDto> {
    if (isSystemLabel(name)) throw new ConflictError(`Label "${name.trim()}" already exists`);
    const db = getDb();

    // `lower(name)`, matching `labels_user_id_lower_name_key`. A plain equality
    // is correct-looking, case-SENSITIVE, and will not use the index.
    const [existing] = await db
      .select({ id: labelsTable.id })
      .from(labelsTable)
      .where(and(eq(labelsTable.userId, userId), sql`lower(${labelsTable.name}) = lower(${name})`))
      .limit(1);
    if (existing) throw new ConflictError(`Label "${name}" already exists`);

    const [countRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(labelsTable)
      .where(eq(labelsTable.userId, userId));

    // The read above is a courtesy, not the guarantee: two creates racing past
    // it both reach the insert, and the index refuses the second. That refusal
    // is the same conflict, and must not surface as a 500.
    try {
      const [label] = await db
        .insert(labelsTable)
        .values({ userId, name: name.trim(), color, order: countRow?.count ?? 0 })
        .returning();
      return toLabelDto(label);
    } catch (error) {
      if (isUniqueViolation(error, LABEL_NAME_UNIQUE_INDEX)) {
        throw new ConflictError(`Label "${name.trim()}" already exists`);
      }
      throw error;
    }
  }

  /**
   * Recolour and/or rename one label.
   *
   * A label is referenced BY NAME, not by id: `messages.labels`,
   * `bundles.match_labels`, a filter's `label` action and a saved search's
   * `label` filter (and `label:` operator in its query) all hold the string.
   * Renaming only the `labels` row therefore orphaned every message carrying it
   * — the chip vanished, the label's view went empty, and the old name could no
   * longer be removed from anything. So a rename rewrites every reference in the
   * same transaction as the row, under a lock on that row.
   */
  async updateLabel(
    userId: string,
    labelId: string,
    updates: { name?: string; color?: string },
  ): Promise<LabelDto> {
    if (isSystemLabelId(labelId)) throw new BadRequestError('System labels cannot be edited');
    if (updates.name && isSystemLabel(updates.name)) {
      throw new ConflictError(`Label "${updates.name.trim()}" already exists`);
    }
    const db = getDb();

    let outcome: { label: typeof labelsTable.$inferSelect; renamedIn: string[] | null };
    try {
      outcome = await db.transaction(async (tx) => {
        const [current] = await tx
          .select()
          .from(labelsTable)
          .where(and(eq(labelsTable.id, labelId), eq(labelsTable.userId, userId)))
          .for('update')
          .limit(1);
        if (!current) throw new NotFoundError('Label not found');
        if (Object.keys(updates).length === 0) return { label: current, renamedIn: null };

        const renaming = updates.name !== undefined && updates.name !== current.name;
        if (renaming) {
          // Case-only renames (`work` → `Work`) are this label colliding with
          // itself, hence `id <>`.
          const [clash] = await tx
            .select({ id: labelsTable.id })
            .from(labelsTable)
            .where(
              and(
                eq(labelsTable.userId, userId),
                ne(labelsTable.id, current.id),
                sql`lower(${labelsTable.name}) = lower(${updates.name})`,
              ),
            )
            .limit(1);
          if (clash) throw new ConflictError(`Label "${updates.name}" already exists`);
        }

        const [label] = await tx
          .update(labelsTable)
          .set(updates)
          .where(eq(labelsTable.id, current.id))
          .returning();

        const renamedIn = renaming
          ? await renameLabelReferences(tx, userId, current.name, label.name)
          : null;
        return { label, renamedIn };
      });
    } catch (error) {
      if (isUniqueViolation(error, LABEL_NAME_UNIQUE_INDEX)) {
        throw new ConflictError(`Label "${updates.name?.trim() ?? ''}" already exists`);
      }
      throw error;
    }

    if (outcome.renamedIn) {
      // One signal for the whole rename, not one per message: a label on
      // thousands of messages would otherwise be thousands of events and as
      // many unread recounts. `id` is the label's — the client keys nothing on
      // it and re-reads every mail view, bundles included.
      await emitEmailChanged({
        userId,
        id: outcome.label.id,
        mailboxIds: outcome.renamedIn,
        reason: 'labels',
      });
    }
    return toLabelDto(outcome.label);
  }

  async deleteLabel(userId: string, labelId: string): Promise<void> {
    if (isSystemLabelId(labelId)) throw new BadRequestError('System labels cannot be deleted');
    const db = getDb();

    const [label] = await db
      .select({ id: labelsTable.id, name: labelsTable.name })
      .from(labelsTable)
      .where(and(eq(labelsTable.id, labelId), eq(labelsTable.userId, userId)))
      .limit(1);
    if (!label) throw new NotFoundError('Label not found');

    // Detaching the name from every message and deleting the row are one
    // change: a crash between them leaves messages carrying a label the user
    // can no longer see or remove.
    const detachedFrom = await db.transaction(async (tx) => {
      const detached = await tx
        .update(messages)
        .set({ labels: sql`array_remove(${messages.labels}, ${label.name})` })
        .where(
          and(eq(messages.userId, userId), sql`${messages.labels} @> array[${label.name}]::text[]`),
        )
        .returning({ mailboxId: messages.mailboxId });
      await tx.delete(labelsTable).where(eq(labelsTable.id, labelId));
      return [...new Set(detached.map((row) => row.mailboxId))];
    });

    if (detachedFrom.length > 0) {
      await emitEmailChanged({ userId, id: label.id, mailboxIds: detachedFrom, reason: 'labels' });
    }
  }

  /**
   * Add and remove labels on one message.
   *
   * The array is rewritten once, so there is no window where the message holds
   * the added labels but not yet the removals. The precedence is add first,
   * then remove, so a name in BOTH lists ends up removed.
   *
   * The order of the surviving entries is preserved — kept ones in place,
   * genuinely new ones appended.
   */
  async updateMessageLabels(
    userId: string,
    messageId: string,
    add: string[],
    remove: string[],
  ): Promise<MessageDto> {
    const updated = await this.writeMessageLabels(userId, messageId, add, remove);
    const dto = await readMessageDto(getDb(), updated.id);
    await emitEmailChanged({
      userId,
      id: dto.id,
      mailboxIds: [dto.mailboxId],
      reason: 'labels',
    });
    return dto;
  }

  /** {@link updateMessageLabels} without the read-back or the announcement. */
  private async writeMessageLabels(
    userId: string,
    messageId: string,
    add: string[],
    remove: string[],
  ): Promise<{ id: string }> {
    const db = getDb();

    // Validate that labels being added actually exist for this user. A system
    // label is valid without a row behind it — that is the whole point of it
    // being a constant — so only the rest are looked up.
    const unknown = add.filter((name) => !isSystemLabel(name));
    if (unknown.length > 0) {
      const existingLabels = await db
        .select({ name: labelsTable.name })
        .from(labelsTable)
        .where(and(eq(labelsTable.userId, userId), inArray(labelsTable.name, unknown)));
      const existingNames = new Set(existingLabels.map((l) => l.name));
      const missing = unknown.filter((name) => !existingNames.has(name));
      if (missing.length > 0) {
        throw new BadRequestError(`Labels not found: ${missing.join(', ')}`);
      }
    }

    const owned = and(eq(messages.id, messageId), eq(messages.userId, userId));
    // `$addToSet` adds each distinct value once; duplicates within the request
    // must not become duplicates in the column.
    const additions = [...new Set(add)];

    const [updated] = await db
      .update(messages)
      .set({
        labels: sql`(
          select coalesce(array_agg(entry.label order by entry.bucket, entry.idx), '{}'::text[])
          from (
              select kept.label, 0 as bucket, kept.idx
              from unnest(${messages.labels}) with ordinality as kept(label, idx)
              where kept.label <> all(${textArray(remove)})
            union all
              select added.label, 1 as bucket, added.idx
              from unnest(${textArray(additions)}) with ordinality as added(label, idx)
              where added.label <> all(${messages.labels})
                and added.label <> all(${textArray(remove)})
          ) as entry
        )`,
      })
      .where(owned)
      .returning({ id: messages.id });

    if (!updated) throw new NotFoundError('Message not found');
    return updated;
  }

  // ─── Filters ─────────────────────────────────────────────────────────

  async listFilters(userId: string): Promise<FilterDto[]> {
    const db = getDb();
    const rows = await db
      .select()
      .from(emailFilters)
      .where(eq(emailFilters.userId, userId))
      .orderBy(asc(emailFilters.order), asc(emailFilters.createdAt));
    return loadFilterChildren(db, rows);
  }

  /**
   * Create a rule and its ordered children.
   *
   * One transaction, and the "at least one condition, at least one action"
   * invariant is asserted inside it via {@link incompleteEmailFilters}: Postgres
   * cannot express "this row must have a child" as a CHECK, so the write path
   * owns it and a violation rolls the whole rule back rather than leaving a rule
   * that silently matches everything or does nothing.
   */
  async createFilter(
    userId: string,
    data: {
      name: string;
      enabled: boolean;
      conditions: FilterConditionInput[];
      matchAll: boolean;
      actions: FilterActionInput[];
      order: number;
    },
  ): Promise<FilterDto> {
    const db = getDb();
    const [countRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(emailFilters)
      .where(eq(emailFilters.userId, userId));

    const filterId = await db.transaction(async (tx) => {
      const [filter] = await tx
        .insert(emailFilters)
        .values({
          userId,
          name: data.name,
          enabled: data.enabled,
          matchAll: data.matchAll,
          order: data.order ?? countRow?.count ?? 0,
        })
        .returning({ id: emailFilters.id });

      await writeFilterChildren(tx, filter.id, data.conditions, data.actions);
      await assertFilterComplete(tx, filter.id);
      return filter.id;
    });

    const [dto] = await loadFilterChildren(db, [await readFilterRow(db, userId, filterId)]);
    return dto;
  }

  async updateFilter(
    userId: string,
    filterId: string,
    updates: {
      name?: string;
      enabled?: boolean;
      matchAll?: boolean;
      order?: number;
      conditions?: FilterConditionInput[];
      actions?: FilterActionInput[];
    },
  ): Promise<FilterDto> {
    const db = getDb();
    const { conditions, actions, ...columns } = updates;

    await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: emailFilters.id })
        .from(emailFilters)
        .where(and(eq(emailFilters.id, filterId), eq(emailFilters.userId, userId)))
        .limit(1);
      if (!existing) throw new NotFoundError('Filter not found');

      if (Object.keys(columns).length > 0) {
        await tx.update(emailFilters).set(columns).where(eq(emailFilters.id, filterId));
      }

      // A child list is REPLACED, never merged — the request carries the whole
      // ordered list.
      if (conditions) {
        await tx.delete(emailFilterConditions).where(eq(emailFilterConditions.filterId, filterId));
      }
      if (actions) {
        await tx.delete(emailFilterActions).where(eq(emailFilterActions.filterId, filterId));
      }
      await writeFilterChildren(tx, filterId, conditions, actions);
      await assertFilterComplete(tx, filterId);
    });

    const [dto] = await loadFilterChildren(db, [await readFilterRow(db, userId, filterId)]);
    return dto;
  }

  async deleteFilter(userId: string, filterId: string): Promise<void> {
    // The conditions and actions CASCADE, so this is one statement.
    const deleted = await getDb()
      .delete(emailFilters)
      .where(and(eq(emailFilters.id, filterId), eq(emailFilters.userId, userId)))
      .returning({ id: emailFilters.id });
    if (deleted.length === 0) throw new NotFoundError('Filter not found');
  }

  /**
   * Apply user's enabled email filters to an incoming message.
   * Called after the message is stored in storeIncomingMessage().
   * Batch-loads all enabled filters once, then evaluates each.
   *
   * Announces nothing: the caller announces the delivery once, naming the
   * folders answered here — every one a rule moved the message out of or
   * into, in order.
   */
  async applyFilters(userId: string, messageId: string): Promise<string[]> {
    const db = getDb();
    const filterRows = await db
      .select()
      .from(emailFilters)
      .where(and(eq(emailFilters.userId, userId), eq(emailFilters.enabled, true)))
      .orderBy(asc(emailFilters.order));

    if (filterRows.length === 0) return [];

    const filters = await loadFilterChildren(db, filterRows);

    const [row] = await db
      .select({
        id: messages.id,
        fromName: messages.fromName,
        fromAddress: messages.fromAddress,
        subject: messages.subject,
        size: messages.size,
      })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.userId, userId)))
      .limit(1);
    if (!row) return [];

    const recipients = (await loadRecipients(db, [row.id])).get(row.id) ?? emptyRecipients();
    const [attachmentCountRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(messageAttachments)
      .where(eq(messageAttachments.messageId, row.id));

    const message: FilterEvaluationMessage = {
      from: { name: row.fromName ?? '', address: row.fromAddress },
      to: recipients.to,
      subject: row.subject,
      size: row.size,
      attachmentCount: attachmentCountRow?.count ?? 0,
    };

    const touched: string[] = [];
    for (const filter of filters) {
      const matches = this.evaluateFilterConditions(message, filter.conditions, filter.matchAll);
      if (!matches) continue;

      touched.push(...(await this.executeFilterActions(userId, messageId, filter.actions)));
      // Continue to next filter — multiple filters may apply
    }
    return touched;
  }

  /**
   * Evaluate filter conditions against a message.
   */
  private evaluateFilterConditions(
    message: FilterEvaluationMessage,
    conditions: FilterConditionDto[],
    matchAll: boolean,
  ): boolean {
    const results = conditions.map((cond) => this.evaluateCondition(message, cond));
    return matchAll ? results.every(Boolean) : results.some(Boolean);
  }

  /**
   * Evaluate a single filter condition against a message.
   */
  private evaluateCondition(
    message: FilterEvaluationMessage,
    condition: FilterConditionDto,
  ): boolean {
    const { field, operator, value } = condition;

    let candidates: string[];

    switch (field) {
      case 'from':
        candidates = addressCandidates([message.from]);
        break;
      case 'to':
        candidates = addressCandidates(message.to);
        break;
      case 'subject':
        candidates = [message.subject.toLowerCase()];
        break;
      case 'has-attachment':
        // For has-attachment, operator is 'equals' and value is 'true' or 'false'
        return value === 'true' ? message.attachmentCount > 0 : message.attachmentCount === 0;
      case 'size':
        return this.evaluateNumericCondition(message.size, operator, value);
      default:
        return false;
    }

    const lowerValue = value.toLowerCase();
    const matches = (candidate: string): boolean => {
      switch (operator) {
        case 'contains':
          return candidate.includes(lowerValue);
        case 'equals':
          return candidate.trim() === lowerValue;
        case 'starts-with':
          return candidate.startsWith(lowerValue);
        case 'ends-with':
          return candidate.endsWith(lowerValue);
        default:
          return false;
      }
    };

    // An address field is matched against each address, each display name and
    // the two together — not only `"<name> <address>"`, which made "equals
    // bob@x.com" and "starts with bob@" never match a sender with a name.
    if (operator === 'not-contains') return candidates.every((c) => !c.includes(lowerValue));
    return candidates.some(matches);
  }

  /**
   * Evaluate a numeric condition (for size field).
   */
  private evaluateNumericCondition(actual: number, operator: string, value: string): boolean {
    const target = Number(value);
    if (Number.isNaN(target)) return false;

    switch (operator) {
      case 'greater-than':
        return actual > target;
      case 'less-than':
        return actual < target;
      case 'equals':
        return actual === target;
      default:
        return false;
    }
  }

  /**
   * Execute filter actions on a message, through the non-announcing halves of
   * the user-facing writes: each of those reads the message back and emits
   * `email:changed` with fresh unread counts, which for a message nothing has
   * been told about yet was work for no one. Answers the folders the actions
   * moved it out of and into.
   */
  private async executeFilterActions(
    userId: string,
    messageId: string,
    actions: FilterActionDto[],
  ): Promise<string[]> {
    const touched: string[] = [];
    for (const action of actions) {
      try {
        switch (action.type) {
          case 'move':
            if (action.value) {
              const target = await this.getMailboxById(userId, action.value);
              if (!target) throw new NotFoundError('Target mailbox not found');
              touched.push(...(await this.relocateMessage(userId, messageId, target)));
            }
            break;
          case 'label':
            if (action.value) {
              await this.writeMessageLabels(userId, messageId, [action.value], []);
            }
            break;
          case 'star':
            await this.writeMessageFlags(userId, messageId, { starred: true });
            break;
          case 'mark-read':
            await this.writeMessageFlags(userId, messageId, { seen: true });
            break;
          case 'archive': {
            const archive = await this.getMailboxBySpecialUse(userId, '\\Archive');
            if (archive) {
              touched.push(...(await this.relocateMessage(userId, messageId, archive)));
            }
            break;
          }
          case 'delete': {
            touched.push(...(await this.trashMessage(userId, messageId)));
            break;
          }
          case 'forward':
            // Forward is best-effort — fire-and-forget, log and continue on failure
            if (action.value) {
              this.forwardMessage(userId, messageId, action.value).catch((err) => {
                logger.warn('Filter forward action failed', {
                  userId,
                  messageId,
                  forwardTo: action.value,
                  error: String(err),
                });
              });
            }
            break;
        }
      } catch (err) {
        logger.warn('Filter action failed', {
          userId,
          messageId,
          action: action.type,
          error: String(err),
        });
      }
    }
    return touched;
  }

  /**
   * Forward a message to a target email address.
   * Used by filter forward actions and global auto-forwarding.
   * Preserves original headers and includes a "Forwarded by Oxy" indicator.
   * Fire-and-forget — errors are logged but not thrown to callers.
   */
  async forwardMessage(userId: string, messageId: string, forwardTo: string): Promise<void> {
    // Validate the forwarding address
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(forwardTo)) {
      logger.warn('Invalid forwarding address', { userId, messageId, forwardTo });
      return;
    }

    const db = getDb();
    // `text` and `html` are PROTECTED; a forward is exactly the path that
    // legitimately needs both, so it names them.
    const [message] = await db
      .select({
        id: messages.id,
        fromName: messages.fromName,
        fromAddress: messages.fromAddress,
        subject: messages.subject,
        text: messages.text,
        html: messages.html,
        references: messages.references,
        date: messages.date,
      })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.userId, userId)))
      .limit(1);
    if (!message) {
      logger.warn('Message not found for forwarding', { userId, messageId });
      return;
    }

    // Resolve the sender (the user whose account is forwarding)
    const user = await loadSenderIdentity(db, userId);
    if (!user?.username) {
      logger.warn('User not found for forwarding', { userId });
      return;
    }

    const fromAddress = resolveEmailAddress(user.username);
    const fromName = resolveEmailFromName(user);

    const recipients =
      (await loadRecipients(db, [message.id])).get(message.id) ?? emptyRecipients();
    const attachments = await loadOutboundAttachments(db, message.id);

    // Build forwarded subject
    const subject = message.subject.startsWith('Fwd:')
      ? message.subject
      : `Fwd: ${message.subject || '(no subject)'}`;

    // Build forwarded body with original message attribution
    const originalFrom = message.fromName
      ? `${message.fromName} <${message.fromAddress}>`
      : message.fromAddress;
    const originalTo = recipients.to
      .map((a) => (a.name ? `${a.name} <${a.address}>` : a.address))
      .join(', ');
    const originalDate = message.date.toUTCString();

    const forwardHeader = [
      '---------- Forwarded message ----------',
      `From: ${originalFrom}`,
      `Date: ${originalDate}`,
      `Subject: ${message.subject || '(no subject)'}`,
      `To: ${originalTo}`,
      '',
    ].join('\n');

    const text = message.text
      ? `${forwardHeader}\n${message.text}\n\n-- Forwarded by Oxy`
      : `${forwardHeader}\n\n-- Forwarded by Oxy`;

    const html = message.html
      ? `<div style="margin-bottom:16px;padding:12px;border-left:2px solid #ccc;color:#555;font-size:13px;">
          <strong>---------- Forwarded message ----------</strong><br/>
          From: ${originalFrom}<br/>
          Date: ${originalDate}<br/>
          Subject: ${message.subject || '(no subject)'}<br/>
          To: ${originalTo}
        </div>
        ${message.html}
        <p style="color:#999;font-size:12px;margin-top:16px;">-- Forwarded by Oxy</p>`
      : undefined;

    await smtpOutbound.sendRaw({
      userId,
      from: { name: fromName, address: fromAddress },
      to: [{ name: '', address: forwardTo }],
      subject,
      text,
      html,
      references: message.references.length ? message.references : undefined,
      attachments: attachments.length ? attachments : undefined,
    });

    logger.info('Message forwarded', {
      userId,
      messageId,
      forwardTo,
      subject: message.subject,
    });
  }

  /**
   * Apply global auto-forwarding for a user.
   * Checks if the user has autoForwardTo configured and forwards the message.
   * If autoForwardKeepCopy is false, moves the message to Trash after forwarding.
   */
  private async applyGlobalAutoForward(userId: string, messageId: string): Promise<void> {
    // `auto_forward_to` and `auto_forward_keep_copy` are PROTECTED — naming
    // them is the sanctioned opt-in for a server-only path like this one.
    const [user] = await getDb()
      .select({
        autoForwardTo: users.autoForwardTo,
        autoForwardKeepCopy: users.autoForwardKeepCopy,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user?.autoForwardTo) return;

    const forwardTo = user.autoForwardTo.trim();
    if (!forwardTo) return;

    // Forward the message
    await this.forwardMessage(userId, messageId, forwardTo);

    // If keep copy is disabled, move to trash
    if (user.autoForwardKeepCopy === false) {
      try {
        await this.deleteMessage(userId, messageId, false); // Move to Trash
      } catch (err) {
        logger.warn('Failed to move auto-forwarded message to trash', {
          userId,
          messageId,
          error: String(err),
        });
      }
    }
  }

  // ─── Export / Import ──────────────────────────────────────────────

  /**
   * Export a single message as RFC 5322 .eml format.
   * Reconstructs headers and multipart body from stored message data.
   */
  async exportMessage(userId: string, messageId: string): Promise<string> {
    const db = getDb();
    // An `.eml` export IS the body, so `text` and `html` are named explicitly.
    const [msg] = await db
      .select({
        id: messages.id,
        messageId: messages.messageId,
        fromName: messages.fromName,
        fromAddress: messages.fromAddress,
        subject: messages.subject,
        text: messages.text,
        html: messages.html,
        inReplyTo: messages.inReplyTo,
        references: messages.references,
        date: messages.date,
      })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.userId, userId)))
      .limit(1);
    if (!msg) throw new NotFoundError('Message not found');

    const recipients = (await loadRecipients(db, [msg.id])).get(msg.id) ?? emptyRecipients();

    const formatAddr = (a: EmailAddressDto) =>
      a.name ? `"${a.name.replace(/"/g, '\\"')}" <${a.address}>` : a.address;

    const lines: string[] = [];
    lines.push(`From: ${formatAddr({ name: msg.fromName ?? '', address: msg.fromAddress })}`);
    if (recipients.to.length) lines.push(`To: ${recipients.to.map(formatAddr).join(', ')}`);
    if (recipients.cc.length) lines.push(`Cc: ${recipients.cc.map(formatAddr).join(', ')}`);
    lines.push(`Subject: ${msg.subject}`);
    lines.push(`Date: ${msg.date.toUTCString()}`);
    lines.push(`Message-ID: ${msg.messageId}`);
    if (msg.inReplyTo) lines.push(`In-Reply-To: ${msg.inReplyTo}`);
    if (msg.references.length) lines.push(`References: ${msg.references.join(' ')}`);
    lines.push(`MIME-Version: 1.0`);

    const text = msg.text;
    const html = msg.html;

    if (text && html) {
      const boundary = `----=_Part_${randomUUID().replace(/-/g, '')}`;
      lines.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
      lines.push('');
      lines.push(`--${boundary}`);
      lines.push('Content-Type: text/plain; charset=utf-8');
      lines.push('Content-Transfer-Encoding: quoted-printable');
      lines.push('');
      lines.push(text);
      lines.push(`--${boundary}`);
      lines.push('Content-Type: text/html; charset=utf-8');
      lines.push('Content-Transfer-Encoding: quoted-printable');
      lines.push('');
      lines.push(html);
      lines.push(`--${boundary}--`);
    } else if (html) {
      lines.push('Content-Type: text/html; charset=utf-8');
      lines.push('Content-Transfer-Encoding: quoted-printable');
      lines.push('');
      lines.push(html);
    } else {
      lines.push('Content-Type: text/plain; charset=utf-8');
      lines.push('Content-Transfer-Encoding: quoted-printable');
      lines.push('');
      lines.push(text || '');
    }

    return lines.join('\r\n');
  }

  /**
   * Import .eml files by parsing them with mailparser and storing as incoming messages.
   * Returns the number of successfully imported messages.
   */
  async importMessages(
    userId: string,
    files: Array<{ buffer: Buffer; originalname: string }>,
  ): Promise<number> {
    const db = getDb();
    const user = await loadSenderIdentity(db, userId);
    if (!user?.username) throw new BadRequestError('User must have a username');

    await this.ensureMailboxes(userId);
    await this.enforceQuota(
      userId,
      files.reduce((total, file) => total + file.buffer.length, 0),
    );

    const inbox = await this.getMailboxBySpecialUse(userId, '\\Inbox');
    if (!inbox) throw new NotFoundError('Inbox not found');

    const tier = await this.getUserTier(userId);
    const maxAttachmentSize = EMAIL_QUOTAS[tier].maxAttachmentSize;
    let imported = 0;

    for (const file of files) {
      try {
        const mime = await parseInboundMime(file.buffer);

        const from: EmailAddress = mime.from ?? { name: '', address: 'unknown@unknown' };
        const { to, cc } = mime;

        const rawSize = file.buffer.length;

        // Upload attachments to the Oxy file manager
        const storedAttachments: MessageAttachment[] = [];
        const importedFileIds: string[] = [];
        const attachmentBytes = mime.attachments.reduce((sum, att) => sum + att.size, 0);
        for (const att of mime.attachments) {
          if (att.size > maxAttachmentSize) {
            throw new BadRequestError(
              `Attachment ${att.filename} exceeds the ${maxAttachmentSize} byte limit for your plan.`,
            );
          }
        }

        const totalSize = rawSize + attachmentBytes;
        await this.enforceQuota(userId, totalSize);

        for (const att of mime.attachments) {
          const uploadedFile = await assetService.uploadFileDirect(
            userId,
            att.content,
            att.contentType,
            att.filename,
            'private',
            { source: 'email-import' },
          );
          storedAttachments.push({
            fileId: uploadedFile.id,
            name: uploadedFile.originalName || att.filename,
            contentType: uploadedFile.mime,
            size: uploadedFile.size,
            ...(att.contentId ? { contentId: att.contentId } : {}),
            isInline: att.isInline,
          });
          importedFileIds.push(uploadedFile.id);
        }

        const msgId = await insertMessageWithChildren(
          db,
          {
            userId,
            mailboxId: inbox.id,
            messageId: mime.messageId || `<imported-${randomUUID()}@${EMAIL_DOMAIN}>`,
            fromName: from.name?.trim() ? from.name.trim() : null,
            fromAddress: from.address.trim().toLowerCase(),
            ...(mime.replyTo?.address.trim()
              ? {
                  replyToName: mime.replyTo.name.trim() || null,
                  replyToAddress: mime.replyTo.address.trim().toLowerCase(),
                }
              : {}),
            subject: mime.subject || '(no subject)',
            text: mime.text || undefined,
            html: mime.html || undefined,
            seen: true,
            size: totalSize,
            inReplyTo: mime.inReplyTo,
            references: mime.references,
            date: mime.date || new Date(),
            receivedAt: new Date(),
          },
          { to, cc },
          storedAttachments,
        );

        // Best-effort link of imported attachments to the new message
        for (const importedFileId of importedFileIds) {
          try {
            await assetService.linkFile(importedFileId, {
              applicationId: INBOX_APPLICATION_ID,
              entityType: 'message',
              entityId: msgId,
              createdByUserId: userId,
            });
          } catch (linkErr) {
            logger.warn('Failed to link imported attachment to message', {
              fileId: importedFileId,
              messageId: msgId,
              error: linkErr instanceof Error ? linkErr.message : String(linkErr),
            });
          }
        }

        // Fire-and-forget AI processing
        aiLabelingService.enqueueClassification(userId, msgId);
        cardExtractionService.extractAndUpdate(userId, msgId).catch((err) => {
          logger.warn('Card extraction failed for imported message', { msgId, error: String(err) });
        });

        imported++;
      } catch (err) {
        if (err instanceof BadRequestError) {
          throw err;
        }
        logger.warn('Failed to import .eml file', {
          filename: file.originalname,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    logger.info('Email import completed', { userId, imported, total: files.length });
    return imported;
  }

  // ─── Search ───────────────────────────────────────────────────────

  async searchMessages(
    userId: string,
    query: string,
    options: {
      limit?: number;
      offset?: number;
      mailboxId?: string;
      from?: string;
      to?: string;
      subject?: string;
      hasAttachment?: boolean;
      dateAfter?: string;
      dateBefore?: string;
      starred?: boolean;
      label?: string;
      seen?: boolean;
      cursor?: string;
    } = {},
  ): Promise<{
    data: MessageDto[];
    total: number;
    limit: number;
    offset: number;
    nextCursor?: string | null;
  }> {
    const {
      limit = 50,
      offset = 0,
      cursor: cursorToken,
      mailboxId,
      from,
      to,
      subject,
      hasAttachment,
      dateAfter,
      dateBefore,
      starred,
      label,
      seen,
    } = options;
    const cursorMode = cursorToken !== undefined;
    const cursor = cursorToken
      ? (decodeEmailPageCursor(cursorToken, 'search') as Extract<
          EmailPageCursor,
          { kind: 'search' }
        >)
      : null;

    const fromFilter = normalizeStructuredSearchFilter(from);
    const toFilter = normalizeStructuredSearchFilter(to);
    const subjectFilter = normalizeStructuredSearchFilter(subject);

    // A `tsvector` match against the GENERATED column; the RANK has to be
    // spelled out. `ts_rank` defaults to `{0.1, 0.2, 0.4, 1.0}` for D/C/B/A,
    // which is exactly the intended 10:1 subject-to-body ratio — but it is
    // passed explicitly,
    // because a default is a thing that can change underneath a search and
    // silently reorder every result.
    const tsQuery = query ? sql`websearch_to_tsquery('english', ${query})` : undefined;

    const rankExpression = tsQuery
      ? sql`ts_rank('{0.1, 0.2, 0.4, 1.0}'::float4[], ${messages.searchVector}, ${tsQuery})`
      : null;

    const baseWhere = and(
      eq(messages.userId, userId),
      ...(tsQuery ? [sql`${messages.searchVector} @@ ${tsQuery}`] : []),
      ...(mailboxId ? [eq(messages.mailboxId, mailboxId)] : []),
      ...(fromFilter ? [containsInsensitive(messages.fromAddress, fromFilter)] : []),
      // CORRELATED, so the outer reference is spelled out in full rather than
      // interpolated: a drizzle Column renders BARE when its table is not in
      // the statement's own FROM, and `where message_id = id` would compare two
      // columns of the SUBQUERY's table and match nothing — silently, with no
      // error. See `db/schema/CONVENTIONS.md`.
      ...(toFilter
        ? [
            sql`exists (
              select 1 from message_recipients r
              where r.message_id = messages.id
                and strpos(lower(r.address), lower(${toFilter})) > 0
            )`,
          ]
        : []),
      ...(subjectFilter ? [containsInsensitive(messages.subject, subjectFilter)] : []),
      ...(hasAttachment
        ? [
            sql`exists (
              select 1 from message_attachments a where a.message_id = messages.id
            )`,
          ]
        : []),
      ...(starred ? [eq(messages.starred, true)] : []),
      ...(seen !== undefined ? [eq(messages.seen, seen)] : []),
      ...(label ? [sql`${messages.labels} @> array[${label}]::text[]`] : []),
      ...(dateAfter ? [gte(messages.date, new Date(dateAfter))] : []),
      ...(dateBefore ? [lte(messages.date, new Date(dateBefore))] : []),
    );
    const where = and(
      baseWhere,
      ...(cursor
        ? [
            tsQuery && rankExpression
              ? or(
                  sql`${rankExpression} < ${cursor.rank}`,
                  and(
                    sql`${rankExpression} = ${cursor.rank}`,
                    or(
                      lt(messages.date, new Date(cursor.date)),
                      and(eq(messages.date, new Date(cursor.date)), lt(messages.id, cursor.id)),
                    ),
                  ),
                )
              : // The same row comparison as `messageListAfter`, without `pinned`.
                sql`(${messages.date}, ${messages.id}) < (${sql.param(
                  new Date(cursor.date),
                  messages.date,
                )}, ${sql.param(cursor.id, messages.id)})`,
          ]
        : []),
    );

    // `SET LOCAL statement_timeout` needs a transaction — so the page and the
    // count share one.
    const { rows, total } = await getDb().transaction(async (tx) => {
      await tx.execute(
        sql`set local statement_timeout = ${sql.raw(String(EMAIL_SEARCH_MAX_TIME_MS))}`,
      );

      const pageQuery = rankExpression
        ? tx.select({ ...PUBLIC_MESSAGE_COLUMNS, searchRank: rankExpression.as('search_rank') })
        : tx.select(PUBLIC_MESSAGE_COLUMNS);
      const page = await pageQuery
        .from(messages)
        .where(where)
        .orderBy(
          ...(rankExpression
            ? [
                desc(rankExpression),
                // A total order: equal ranks must not shuffle between pages.
                desc(messages.date),
                desc(messages.id),
              ]
            : // `nulls last`, as in MESSAGE_LIST_ORDER: the spelling indexes use.
              [sql`${messages.date} desc nulls last`, sql`${messages.id} desc nulls last`]),
        )
        .limit(cursorMode ? limit + 1 : limit)
        .offset(cursorMode ? 0 : offset);

      const [countRow] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(messages)
        .where(baseWhere);

      return { rows: page, total: countRow?.total ?? 0 };
    });

    const hasMore = cursorMode ? rows.length > limit : offset + limit < total;
    const pageRows = cursorMode ? rows.slice(0, limit) : rows;
    const data = await toMessageDtos(getDb(), pageRows);
    const last = pageRows.at(-1) as
      | ((typeof pageRows)[number] & { searchRank?: number })
      | undefined;
    return {
      data,
      total,
      limit,
      offset: cursorMode ? 0 : offset,
      ...(cursorMode
        ? {
            nextCursor:
              hasMore && last
                ? encodeEmailPageCursor({
                    version: 1,
                    kind: 'search',
                    rank: Number(last.searchRank ?? 0),
                    date: last.date.toISOString(),
                    id: last.id,
                  })
                : null,
          }
        : {}),
    };
  }

  // ─── Saved searches ─────────────────────────────────────────────

  async listSavedSearches(userId: string) {
    return getDb()
      .select({
        id: emailSavedSearches.id,
        name: emailSavedSearches.name,
        query: emailSavedSearches.query,
        filters: emailSavedSearches.filters,
        order: emailSavedSearches.order,
        createdAt: emailSavedSearches.createdAt,
        updatedAt: emailSavedSearches.updatedAt,
      })
      .from(emailSavedSearches)
      .where(eq(emailSavedSearches.userId, userId))
      .orderBy(asc(emailSavedSearches.order), asc(emailSavedSearches.createdAt));
  }

  async createSavedSearch(
    userId: string,
    input: {
      name: string;
      query: string;
      filters: SavedEmailSearchFilters;
      order?: number;
    },
  ) {
    const [created] = await getDb()
      .insert(emailSavedSearches)
      .values({
        userId,
        name: input.name.trim(),
        query: input.query.trim(),
        filters: input.filters,
        order: input.order ?? 0,
      })
      .returning({
        id: emailSavedSearches.id,
        name: emailSavedSearches.name,
        query: emailSavedSearches.query,
        filters: emailSavedSearches.filters,
        order: emailSavedSearches.order,
        createdAt: emailSavedSearches.createdAt,
        updatedAt: emailSavedSearches.updatedAt,
      });
    return created;
  }

  async deleteSavedSearch(userId: string, id: string): Promise<void> {
    const deleted = await getDb()
      .delete(emailSavedSearches)
      .where(and(eq(emailSavedSearches.id, id), eq(emailSavedSearches.userId, userId)))
      .returning({ id: emailSavedSearches.id });
    if (deleted.length === 0) throw new NotFoundError('Saved search not found');
  }

  // ─── Quota ────────────────────────────────────────────────────────

  /**
   * Bytes stored, against the tier's allowance.
   *
   * The sum of the user's folder counters. Every message belongs to exactly
   * one of that user's folders, and the counters are written by a trigger in
   * the same transaction as the messages, so they cannot drift the way the
   * hand-maintained Mongo counters did.
   */
  async getQuotaUsage(
    userId: string,
  ): Promise<{ used: number; limit: number; percentage: number; plan: EmailPlan }> {
    const used = await storedBytes(getDb(), userId);
    const { plan, tier } = await this.resolvePlan(userId);
    const limit = EMAIL_QUOTAS[tier].storage;
    return { used, limit, percentage: limit > 0 ? (used / limit) * 100 : 0, plan };
  }

  async enforceQuota(userId: string, additionalBytes: number): Promise<void> {
    const { used, limit } = await this.getQuotaUsage(userId);
    refuseOverQuota(used, additionalBytes, limit);
  }

  /**
   * The sends that count against the daily limit: every delivery started in
   * the last 24 hours, plus every scheduled send not yet due — scheduling
   * takes its slot now, not when it goes out.
   *
   * Counted from the outbox, which keeps a row for each send whatever becomes
   * of its Sent copy. Moving sent mail out of Sent (or deleting it) must not
   * give the allowance back, and the window must roll rather than jump at midnight.
   */
  async getDailySendCount(userId: string): Promise<number> {
    const since = new Date(Date.now() - DAILY_SEND_WINDOW_MS);
    const [delivered, [scheduled]] = await Promise.all([
      countDeliveriesSince(userId, since),
      getDb()
        .select({ count: sql<number>`count(*)::int` })
        .from(messages)
        .where(and(eq(messages.userId, userId), isNotNull(messages.scheduledAt))),
    ]);
    return delivered + (scheduled?.count ?? 0);
  }

  async enforceSendLimit(userId: string, preflight?: SendPreflight): Promise<void> {
    const tier = preflight?.tier ?? (await this.getUserTier(userId));
    const limit = EMAIL_QUOTAS[tier].dailySendLimit;
    const count = await this.getDailySendCount(userId);
    if (count >= limit) {
      throw new BadRequestError('Daily send limit reached');
    }
  }

  // ─── User lifecycle ───────────────────────────────────────────────

  /**
   * Delete all email data for a user (mailboxes, messages, S3 attachments).
   * Called when the Oxy account is deleted.
   */
  async deleteAllUserData(userId: string): Promise<void> {
    const db = getDb();
    // Unlink the attachment files first — the file manager owns blob lifecycle
    // and has to be told before the rows pointing at them go.
    await this.deleteAttachmentsForUser(userId);

    // Deleting the mailboxes takes their messages with them
    // (`messages.mailbox_id` CASCADEs), but a message could in principle
    // outlive its folder, so both are stated.
    await db.transaction(async (tx) => {
      await unscheduleMessages(tx, userId, await scheduledAmong(tx, userId, undefined), 'deleted');
      await tx.delete(messages).where(eq(messages.userId, userId));
      await tx.delete(mailboxes).where(eq(mailboxes.userId, userId));
    });

    logger.info('All email data deleted for user', { userId });
  }

  // `resolveRecipient` is DELETED rather than ported: nothing in `src/` called
  // it. The inbound webhook resolves its own recipients (`emailInbound.ts`) and
  // `storeIncomingMessage` resolves the username it is handed, so this was a
  // third copy of that lookup with no caller — exactly the kind of thing the
  // migration contract refuses to carry across.

  // ─── Email settings ───────────────────────────────────────────────

  async getEmailSettings(userId: string): Promise<{
    signature?: string;
    autoReply?: {
      enabled: boolean;
      subject?: string;
      body?: string;
      startDate?: Date;
      endDate?: Date;
    };
    autoForwardTo?: string;
    autoForwardKeepCopy?: boolean;
    address: string;
  }> {
    // `email_signature`, `auto_forward_to` and `auto_forward_keep_copy` are
    // PROTECTED. This endpoint serves them to their OWNER and nobody else, so
    // it names them explicitly — the sanctioned opt-in.
    const [user] = await getDb()
      .select({
        username: users.username,
        emailSignature: users.emailSignature,
        autoReplyEnabled: users.autoReplyEnabled,
        autoReplySubject: users.autoReplySubject,
        autoReplyBody: users.autoReplyBody,
        autoReplyStartDate: users.autoReplyStartDate,
        autoReplyEndDate: users.autoReplyEndDate,
        autoForwardTo: users.autoForwardTo,
        autoForwardKeepCopy: users.autoForwardKeepCopy,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) throw new NotFoundError('User not found');

    // The auto-reply settings are five columns; they are reassembled here so
    // the wire keeps the nested object, and each optional part is omitted when
    // NULL.
    const autoReply: {
      enabled: boolean;
      subject?: string;
      body?: string;
      startDate?: Date;
      endDate?: Date;
    } = {
      enabled: user.autoReplyEnabled,
    };
    if (user.autoReplySubject !== null) autoReply.subject = user.autoReplySubject;
    if (user.autoReplyBody !== null) autoReply.body = user.autoReplyBody;
    if (user.autoReplyStartDate !== null) autoReply.startDate = user.autoReplyStartDate;
    if (user.autoReplyEndDate !== null) autoReply.endDate = user.autoReplyEndDate;

    return {
      signature: user.emailSignature ?? '',
      autoReply,
      autoForwardTo: user.autoForwardTo ?? '',
      autoForwardKeepCopy: user.autoForwardKeepCopy,
      address: user.username ? resolveEmailAddress(user.username) : '',
    };
  }

  async updateEmailSettings(
    userId: string,
    settings: {
      signature?: string;
      autoReply?: {
        enabled: boolean;
        subject?: string;
        body?: string;
        startDate?: Date;
        endDate?: Date;
      };
      autoForwardTo?: string;
      autoForwardKeepCopy?: boolean;
    },
  ): Promise<void> {
    const update: Partial<typeof users.$inferInsert> = {};
    if (settings.signature !== undefined) update.emailSignature = settings.signature;
    if (settings.autoReply !== undefined) {
      // Replacing the sub-document replaced every field in it, so the flattened
      // form has to write all five — otherwise a cleared subject would survive.
      update.autoReplyEnabled = settings.autoReply.enabled;
      update.autoReplySubject = settings.autoReply.subject ?? null;
      update.autoReplyBody = settings.autoReply.body ?? null;
      update.autoReplyStartDate = settings.autoReply.startDate ?? null;
      update.autoReplyEndDate = settings.autoReply.endDate ?? null;
    }
    if (settings.autoForwardTo !== undefined) update.autoForwardTo = settings.autoForwardTo;
    if (settings.autoForwardKeepCopy !== undefined)
      update.autoForwardKeepCopy = settings.autoForwardKeepCopy;

    if (Object.keys(update).length > 0) {
      await getDb().update(users).set(update).where(eq(users.id, userId));
    }
    userCache.invalidate(userId);
  }

  // ─── Subscriptions ──────────────────────────────────────────────

  /**
   * Attach `senderAvatarPath` to each message based on sender email.
   * Uses the shared SenderAvatar cache (resolved server-side, 7-day TTL).
   */
  private static async enrichWithAvatars(
    page: Array<{ from: EmailAddressDto; senderAvatarPath?: string | null }>,
  ): Promise<void> {
    EmailService.applySenderAvatars(page, await EmailService.senderAvatarsOf(page));
  }

  /**
   * The avatar lookup of {@link enrichWithAvatars} alone, for a read that runs
   * it beside other work and applies it after.
   */
  private static async senderAvatarsOf(
    page: Array<{ from: EmailAddressDto }>,
  ): Promise<Map<string, string | null> | undefined> {
    if (page.length === 0) return undefined;
    const emails = page.map((m) => m.from.address).filter(Boolean);
    if (emails.length === 0) return undefined;
    try {
      return await getAvatarPathsBatch(emails);
    } catch {
      // Avatar enrichment is non-critical — don't fail message fetch
      return undefined;
    }
  }

  private static applySenderAvatars(
    page: Array<{ from: EmailAddressDto; senderAvatarPath?: string | null }>,
    avatarMap: Map<string, string | null> | undefined,
  ): void {
    if (!avatarMap) return;
    for (const msg of page) {
      const addr = msg.from.address.trim().toLowerCase();
      if (addr && avatarMap.has(addr)) {
        msg.senderAvatarPath = avatarMap.get(addr) ?? null;
      }
    }
  }

  /**
   * Newsletter / subscription detection patterns.
   * Matches common automated sender addresses.
   */
  private static readonly NEWSLETTER_PATTERNS = [
    /noreply/i,
    /no-reply/i,
    /donotreply/i,
    /do-not-reply/i,
    /newsletter/i,
    /marketing/i,
    /promo/i,
    /updates@/i,
    /digest@/i,
    /notification/i,
    /mailer/i,
    /news@/i,
    /info@/i,
    /announcements@/i,
    /hello@/i,
    /team@/i,
    /support@/i,
  ];

  /**
   * Aggregate subscription senders: group messages by sender address,
   * detect newsletter characteristics, and return paginated results.
   */
  async getSubscriptions(
    userId: string,
    options: { limit?: number; offset?: number } = {},
  ): Promise<{ data: SubscriptionSenderDto[]; total: number }> {
    const { limit = 50, offset = 0 } = options;
    const db = getDb();

    // Only aggregate from Inbox and Archive (received mail, not sent/drafts/trash)
    const receivedMailboxes = await db
      .select({ id: mailboxes.id })
      .from(mailboxes)
      .where(
        and(eq(mailboxes.userId, userId), inArray(mailboxes.specialUse, ['\\Inbox', '\\Archive'])),
      );
    const mailboxIds = receivedMailboxes.map((m) => m.id);

    if (mailboxIds.length === 0) {
      return { data: [], total: 0 };
    }

    // The `$group` + `$match` half, defined ONCE and used by both the page and
    // the count. `$facet` computed them together; two statements sharing one
    // fragment is the honest equivalent — a window `count(*) over ()` would
    // return no rows at all for a page past the end, losing the total exactly
    // when the caller still needs it.
    // The two dates come back as EPOCH MILLISECONDS, not as timestamps.
    //
    // `db.execute` runs raw SQL past drizzle's column mappers, and postgres.js
    // hands a `timestamptz` back as the string `2026-07-31 20:36:11.044179+00`
    // in that path — measured, not assumed. Returning it unconverted would put
    // that string on the wire where an ISO-8601 one has always been, silently,
    // because `res.json` serializes a string as happily as a Date. An integer
    // has no format to get wrong.
    const grouped = sql`
      select m.from_address as address,
             count(*)::int as message_count,
             count(*) filter (where m.seen)::int as read_count,
             (extract(epoch from max(m.date)) * 1000)::bigint as latest_date_ms,
             (extract(epoch from min(m.date)) * 1000)::bigint as oldest_date_ms,
             (array_agg(m.from_name order by m.date desc, m.id desc))[1] as name,
             (array_agg(m.id order by m.date desc, m.id desc))[1] as latest_message_id
      from messages m
      where m.user_id = ${userId} and m.mailbox_id = any(${textArray(mailboxIds)})
      group by m.from_address
      having count(*) >= 3
    `;

    // The `address asc` tiebreak below is LOAD-BEARING. Ordering on
    // `message_count` alone leaves equal-count senders in an arbitrary order
    // that can differ between two offset pages, so the same sender comes back
    // twice while another is skipped entirely. The address is the group key,
    // which makes the pair a STRICT TOTAL order and the pagination stable.
    const [senders, [totalRow]] = await Promise.all([
      db.execute<{
        address: string;
        message_count: number;
        read_count: number;
        /** Epoch milliseconds as a `bigint`, which postgres.js returns as a string. */
        latest_date_ms: string;
        oldest_date_ms: string;
        name: string | null;
        latest_message_id: string;
      }>(sql`
        with grouped as (${grouped})
        select * from grouped
        order by message_count desc, address asc
        limit ${limit} offset ${offset}
      `),
      db.execute<{ total: number }>(sql`
        with grouped as (${grouped})
        select count(*)::int as total from grouped
      `),
    ]);

    const total = totalRow?.total ?? 0;
    if (senders.length === 0) {
      return { data: [], total };
    }

    // Phase 2: fetch List-Unsubscribe headers for each sender's latest message.
    // `headers` is PROTECTED and named explicitly; the header names are already
    // stored lower-cased by the inbound parser, but a `.eml` import writes none
    // at all, so the lookup still normalizes.
    const latestMessages = await db
      .select({ id: messages.id, headers: messages.headers })
      .from(messages)
      .where(
        inArray(
          messages.id,
          senders.map((s) => s.latest_message_id),
        ),
      );

    const unsubscribedRows = await db
      .select({
        senderAddress: emailUnsubscribedSenders.senderAddress,
        unsubscribedAt: emailUnsubscribedSenders.unsubscribedAt,
      })
      .from(emailUnsubscribedSenders)
      .where(
        and(
          eq(emailUnsubscribedSenders.userId, userId),
          inArray(
            emailUnsubscribedSenders.senderAddress,
            senders.map((s) => s.address),
          ),
        ),
      );
    const unsubscribedAtBySender = new Map(
      unsubscribedRows.map((row) => [row.senderAddress, row.unsubscribedAt]),
    );

    const headerMap = new Map<string, Record<string, string>>();
    for (const msg of latestMessages) {
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(msg.headers)) {
        headers[key.toLowerCase()] = value;
      }
      headerMap.set(msg.id, headers);
    }

    // Enrich senders with unsubscribe info and type detection
    const enriched: SubscriptionSenderDto[] = senders.map((sender) => {
      const headers = headerMap.get(sender.latest_message_id) ?? {};
      const listUnsub = headers['list-unsubscribe'] || null;

      let type: SubscriptionSenderDto['type'] = 'frequent';
      if (listUnsub) {
        type = 'list-unsubscribe';
      } else if (EmailService.NEWSLETTER_PATTERNS.some((p) => p.test(sender.address))) {
        type = 'pattern-match';
      }

      return {
        _id: sender.address,
        name: sender.name || sender.address.split('@')[0],
        messageCount: sender.message_count,
        readCount: sender.read_count,
        latestDate: new Date(Number(sender.latest_date_ms)),
        oldestDate: new Date(Number(sender.oldest_date_ms)),
        latestMessageId: sender.latest_message_id,
        hasListUnsubscribe: Boolean(listUnsub),
        type,
        unsubscribed: unsubscribedAtBySender.has(sender.address),
        unsubscribedAt: unsubscribedAtBySender.get(sender.address) ?? null,
      };
    });

    // Enrich subscriptions with sender avatars
    try {
      const avatarMap = await getAvatarPathsBatch(enriched.map((s) => s._id));
      for (const sub of enriched) {
        sub.senderAvatarPath = avatarMap.get(sub._id.trim().toLowerCase()) ?? null;
      }
    } catch {
      // Non-critical
    }

    return { data: enriched, total };
  }

  /**
   * Unsubscribe from a sender via List-Unsubscribe header or by blocking, and
   * remember that it was done.
   *
   * Idempotent: a sender already unsubscribed is answered from the stored row
   * and NOTHING is sent to it again — each retry used to fire another
   * one-click POST, GET or `mailto:` message, because the subscriptions list
   * kept showing the sender as if the first attempt had failed. A `block` is
   * the exception: it only moves mail locally, so it always runs (new mail may
   * have arrived since) and upgrades the stored method to `blocked`.
   */
  async unsubscribe(
    userId: string,
    senderAddress: string,
    method: 'list-unsubscribe' | 'block' = 'list-unsubscribe',
  ): Promise<UnsubscribeResultDto> {
    const db = getDb();
    const normalizedSender = senderAddress.trim().toLowerCase();

    const [already] = await db
      .select({
        method: emailUnsubscribedSenders.method,
        unsubscribedAt: emailUnsubscribedSenders.unsubscribedAt,
      })
      .from(emailUnsubscribedSenders)
      .where(
        and(
          eq(emailUnsubscribedSenders.userId, userId),
          eq(emailUnsubscribedSenders.senderAddress, normalizedSender),
        ),
      )
      .limit(1);
    if (already && method !== 'block') {
      return {
        success: true,
        method: already.method,
        unsubscribedAt: already.unsubscribedAt,
        alreadyUnsubscribed: true,
      };
    }

    const done = async (performed: EmailUnsubscribeMethod): Promise<UnsubscribeResultDto> => {
      // Upsert: two requests racing past the read above both land here, and the
      // first `unsubscribed_at` is the one kept.
      const [row] = await db
        .insert(emailUnsubscribedSenders)
        .values({ userId, senderAddress: normalizedSender, method: performed })
        .onConflictDoUpdate({
          target: [emailUnsubscribedSenders.userId, emailUnsubscribedSenders.senderAddress],
          set: { method: performed, updatedAt: new Date() },
        })
        .returning({ unsubscribedAt: emailUnsubscribedSenders.unsubscribedAt });
      return {
        success: true,
        method: performed,
        unsubscribedAt: row.unsubscribedAt,
        alreadyUnsubscribed: Boolean(already),
      };
    };

    if (method === 'list-unsubscribe') {
      // Find the latest message from this sender. `headers` is PROTECTED and
      // named explicitly — the List-Unsubscribe header is the whole point here.
      const [latestMsg] = await db
        .select({ headers: messages.headers })
        .from(messages)
        .where(and(eq(messages.userId, userId), eq(messages.fromAddress, normalizedSender)))
        .orderBy(desc(messages.date), desc(messages.id))
        .limit(1);

      if (latestMsg) {
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(latestMsg.headers)) {
          headers[key.toLowerCase()] = value;
        }

        const listUnsub = headers['list-unsubscribe'];
        const listUnsubPost = headers['list-unsubscribe-post'];

        if (listUnsub) {
          const httpMatch = listUnsub.match(/<(https:\/\/[^>]+)>/);
          const mailtoMatch = listUnsub.match(/<mailto:([^>]+)>/);

          // RFC 8058 One-Click Unsubscribe
          if (httpMatch && listUnsubPost) {
            try {
              await this.fetchUnsubscribeUrl(httpMatch[1], {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/x-www-form-urlencoded',
                  'List-Unsubscribe': 'One-Click-Unsubscribe',
                },
              });
              return done('one-click');
            } catch (err) {
              logger.warn('One-click unsubscribe failed, trying fallback', {
                sender: senderAddress,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          }

          // HTTP GET fallback
          if (httpMatch) {
            try {
              await this.fetchUnsubscribeUrl(httpMatch[1], { method: 'GET' });
              return done('http');
            } catch (err) {
              logger.warn('HTTP unsubscribe failed, trying mailto', {
                sender: senderAddress,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          }

          // Mailto fallback
          if (mailtoMatch) {
            try {
              const [address, queryString] = mailtoMatch[1].split('?');
              const params = new URLSearchParams(queryString || '');

              const user = await loadSenderIdentity(db, userId);
              if (user?.username) {
                // Filed in Sent like any message the user sends; a relay failure
                // after this point shows on that message, not here.
                await acceptOutboundMessage({
                  userId,
                  from: {
                    name: resolveEmailFromName(user),
                    address: resolveEmailAddress(user.username),
                  },
                  to: [{ address, name: '' }],
                  subject: params.get('subject') || 'Unsubscribe',
                  text: params.get('body') || 'Unsubscribe',
                });
                return done('mailto');
              }
            } catch (err) {
              logger.warn('Mailto unsubscribe failed', {
                sender: senderAddress,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          }
        }
      }

      // Fall through to block if List-Unsubscribe methods fail
      logger.info('No List-Unsubscribe available, falling back to block', {
        sender: senderAddress,
      });
    }

    // Block sender: move all messages from this sender to Spam.
    //
    // The whole read-group-write dance this used to be existed ONLY to keep the
    // per-mailbox counters right — twenty lines of bookkeeping around one
    // `updateMany`. The counters are derived now, so the move IS the operation.
    const spamMailbox = await this.getMailboxBySpecialUse(userId, '\\Junk');
    if (spamMailbox) {
      const fromSender = and(
        eq(messages.userId, userId),
        eq(messages.fromAddress, normalizedSender),
        not(eq(messages.mailboxId, spamMailbox.id)),
      );
      await db.transaction(async (tx) => {
        // Sent mail is "from" its sender too: a scheduled message moved to
        // Junk is no longer going out.
        await unscheduleMessages(tx, userId, await scheduledAmong(tx, userId, fromSender), 'kept');
        await tx.update(messages).set({ mailboxId: spamMailbox.id }).where(fromSender);
      });
    }

    return done('blocked');
  }

  /**
   * Fetch an unsubscribe URL through the SSRF-safe primitive.
   *
   * `safeFetch` (from `@oxy.so/core/server`) performs a DNS-pinned lookup that
   * closes the DNS-rebind TOCTOU window the prior hand-rolled
   * `lookup()` + `fetch()` check left open, denies private/metadata IP ranges,
   * and re-validates every redirect hop. Redirects are disallowed here
   * (`maxRedirects: 0`) so a 3xx is treated as a failure rather than followed.
   * Restricted to https only — unsubscribe endpoints must be https.
   *
   * Throws on a non-https URL, an SSRF-blocked target, a network/timeout error,
   * or a non-2xx response, so the caller can fall through to the next method.
   */
  private async fetchUnsubscribeUrl(
    url: string,
    options: { method: 'GET' | 'POST'; headers?: Record<string, string> },
  ): Promise<void> {
    let protocol: string;
    try {
      protocol = new URL(url).protocol;
    } catch {
      throw new Error('Malformed unsubscribe URL');
    }
    if (protocol !== 'https:') {
      throw new Error('Only HTTPS unsubscribe URLs are allowed');
    }

    let result;
    try {
      result = await safeFetch(url, {
        method: options.method,
        headers: options.headers,
        maxRedirects: 0,
        headersTimeoutMs: 10_000,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      if (err instanceof SsrfRejection) {
        throw new Error(`Private network URLs are not allowed: ${err.message}`);
      }
      throw err;
    }

    // The caller does not consume the unsubscribe response body — destroy it so
    // a large body cannot be streamed into the process.
    result.response.destroy();

    if (result.status < 200 || result.status >= 300) {
      throw new Error(`Unsubscribe request failed with status ${result.status}`);
    }
  }

  // ─── Private helpers ──────────────────────────────────────────────

  /**
   * The plan the quota and send limits are read from, and the quota tier it
   * selects.
   *
   * Two sources, either of which entitles: the account's own subscription
   * (`billingSubscriptions`, which also carries Business) and Oxy's
   * product-access ledger (`inbox:plus`, granted by Oxy One Pro/Max/Ultra).
   * The larger one wins, so a Plus grant never lowers a Pro or Business
   * subscriber, and the ledger is only read for accounts the subscription
   * leaves on free.
   *
   * Both reads fail closed to free: a failure is logged rather than silently
   * downgrading a paying account without a trace, and never grants anything.
   */
  private async resolvePlan(userId: string): Promise<{ plan: EmailPlan; tier: SubscriptionTier }> {
    const subscribed = await this.getSubscriptionTier(userId);
    if (subscribed !== 'free') return { plan: subscribed, tier: subscribed };
    if (await hasInboxPlus(userId)) return { plan: 'plus', tier: INBOX_PLUS_EMAIL_TIER };
    return { plan: 'free', tier: 'free' };
  }

  private async getUserTier(userId: string): Promise<SubscriptionTier> {
    return (await this.resolvePlan(userId)).tier;
  }

  private async getSubscriptionTier(userId: string): Promise<SubscriptionTier> {
    try {
      const [subscription] = await getDb()
        .select({ planName: billingSubscriptions.planName })
        .from(billingSubscriptions)
        .where(
          and(
            eq(billingSubscriptions.userId, userId),
            inArray(billingSubscriptions.status, ['active', 'trialing']),
          ),
        )
        .limit(1);

      const planName = subscription?.planName.toLowerCase();
      if (planName === 'business') return 'business';
      if (planName === 'pro') return 'pro';
      return 'free';
    } catch (err) {
      logger.warn('Failed to resolve subscription tier; defaulting to free', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
      return 'free';
    }
  }

  /**
   * Unlink every attachment's File from this message in the Oxy file manager.
   * AssetService moves a file to trash automatically when its last link is
   * removed; the blob itself is never deleted here — the file manager owns
   * blob lifecycle.
   *
   * Links are recorded under two entityId conventions: outbound sends link by
   * the RFC Message-ID (the row id of the Sent copy is created later inside
   * storeSentMessage), while inbound/import link by the row id. Unlinking
   * is a no-op when a link doesn't exist, so we clear both.
   */
  private async deleteMessageAttachments(message: {
    id: string;
    messageId: string;
  }): Promise<void> {
    const fileIds = await getDb()
      .select({ fileId: messageAttachments.fileId })
      .from(messageAttachments)
      .where(eq(messageAttachments.messageId, message.id));
    if (fileIds.length === 0) return;

    const entityIds = [message.id];
    if (message.messageId && !entityIds.includes(message.messageId)) {
      entityIds.push(message.messageId);
    }

    for (const { fileId } of fileIds) {
      for (const entityId of entityIds) {
        try {
          await assetService.unlinkFile(fileId, {
            applicationId: INBOX_APPLICATION_ID,
            entityType: 'message',
            entityId,
          });
        } catch (error) {
          logger.error(
            'Failed to unlink attachment file from message',
            error instanceof Error ? error : new Error(String(error)),
            {
              fileId,
              entityId,
            },
          );
        }
      }
    }
  }

  /**
   * Unlink every attachment of every message matching `scope`.
   *
   * This pages by primary key rather than streaming a cursor. A cursor holds
   * a snapshot open for the whole sweep, which for a large mailbox means a long
   * transaction the vacuum cannot get past — and the sweep is issuing S3-bound
   * unlink calls the whole time.
   */
  private async unlinkAttachmentsMatching(scope: SQL | undefined): Promise<void> {
    const db = getDb();
    let after: string | undefined;

    for (;;) {
      const page = await db
        .select({ id: messages.id, messageId: messages.messageId })
        .from(messages)
        .where(after === undefined ? scope : and(scope, sql`${messages.id} > ${after}`))
        .orderBy(asc(messages.id))
        .limit(ATTACHMENT_SWEEP_PAGE_SIZE);

      if (page.length === 0) return;

      for (const message of page) {
        await this.deleteMessageAttachments(message);
      }

      after = page[page.length - 1].id;
      if (page.length < ATTACHMENT_SWEEP_PAGE_SIZE) return;
    }
  }

  private async deleteAttachmentsForUser(userId: string): Promise<void> {
    await this.unlinkAttachmentsMatching(eq(messages.userId, userId));
  }

  // ─── Bundles ─────────────────────────────────────────────────────

  /**
   * Seed the four default bundles, once per user.
   *
   * `onConflictDoNothing`: two concurrent first loads race here, and the loser
   * must proceed. Note the uniqueness is case-INSENSITIVE
   * (`bundles_user_id_lower_name_key`) — see `db/schema/bundles.ts`.
   */
  async ensureDefaultBundles(userId: string): Promise<void> {
    const db = getDb();
    const [countRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(bundles)
      .where(eq(bundles.userId, userId));
    if ((countRow?.count ?? 0) > 0) return;

    await db
      .insert(bundles)
      .values(
        EmailService.DEFAULT_BUNDLES.map((b) => ({
          userId,
          name: b.name,
          icon: b.icon,
          color: b.color,
          matchLabels: [...b.matchLabels],
          order: b.order,
          enabled: true,
          collapsed: true,
        })),
      )
      .onConflictDoNothing();
    logger.info('Default bundles seeded', { userId });
  }

  async listBundles(userId: string): Promise<BundleDto[]> {
    await this.ensureDefaultBundles(userId);
    const rows = await getDb()
      .select()
      .from(bundles)
      .where(eq(bundles.userId, userId))
      .orderBy(asc(bundles.order));
    return rows.map(toBundleDto);
  }

  async updateBundle(
    userId: string,
    bundleId: string,
    updates: { enabled?: boolean; collapsed?: boolean; matchLabels?: string[]; order?: number },
  ): Promise<BundleDto> {
    const db = getDb();
    const owned = and(eq(bundles.id, bundleId), eq(bundles.userId, userId));

    const [bundle] =
      Object.keys(updates).length === 0
        ? await db.select().from(bundles).where(owned).limit(1)
        : await db.update(bundles).set(updates).where(owned).returning();
    if (!bundle) throw new NotFoundError('Bundle not found');
    return toBundleDto(bundle);
  }

  async listBundledMessages(
    userId: string,
    mailboxId: string | null,
    options: { limit: number; offset: number },
  ): Promise<{
    primary: MessageDto[];
    bundles: Array<{ bundle: BundleDto; messages: MessageDto[]; unreadCount: number }>;
    total: number;
  }> {
    const db = getDb();

    // Get enabled bundles
    await this.ensureDefaultBundles(userId);
    const bundleRows = await db
      .select()
      .from(bundles)
      .where(and(eq(bundles.userId, userId), eq(bundles.enabled, true)))
      .orderBy(asc(bundles.order));
    const enabledBundles = bundleRows.map(toBundleDto);

    // Query all messages for this mailbox
    const where = and(
      eq(messages.userId, userId),
      ...(mailboxId ? [eq(messages.mailboxId, mailboxId)] : []),
    );

    const [rows, [countRow]] = await Promise.all([
      db
        .select(PUBLIC_MESSAGE_COLUMNS)
        .from(messages)
        .where(where)
        // `nulls last`, as in MESSAGE_LIST_ORDER: the spelling the index uses.
        .orderBy(sql`${messages.pinned} desc nulls last`, sql`${messages.date} desc nulls last`)
        .limit(options.limit)
        .offset(options.offset),
      db.select({ total: sql<number>`count(*)::int` }).from(messages).where(where),
    ]);

    const allMessages = await toMessageDtos(db, rows);

    // Partition into primary vs bundled
    const primary: MessageDto[] = [];
    const bundleMap = new Map<string, MessageDto[]>(
      enabledBundles.map((bundle) => [bundle.id, []]),
    );

    for (const msg of allMessages) {
      const matched = enabledBundles.find((bundle) =>
        bundle.matchLabels.some((label) => msg.labels.includes(label)),
      );
      // First matching bundle wins.
      const bucket = matched ? bundleMap.get(matched.id) : undefined;
      if (bucket) bucket.push(msg);
      else primary.push(msg);
    }

    const bundleResults = enabledBundles
      .map((bundle) => {
        const bundleMessages = bundleMap.get(bundle.id) ?? [];
        return {
          bundle,
          messages: bundleMessages,
          unreadCount: bundleMessages.filter((m) => !m.flags.seen).length,
        };
      })
      .filter((br) => br.messages.length > 0);

    return { primary, bundles: bundleResults, total: countRow?.total ?? 0 };
  }

  // ─── Reminders ──────────────────────────────────────────────────

  async createReminder(
    userId: string,
    data: { text: string; remindAt: string; relatedMessageId?: string },
  ): Promise<ReminderDto> {
    const [reminder] = await getDb()
      .insert(reminders)
      .values({
        userId,
        text: data.text,
        remindAt: new Date(data.remindAt),
        relatedMessageId: data.relatedMessageId || null,
      })
      .returning();
    return toReminderDto(reminder);
  }

  async listReminders(
    userId: string,
    options: { includeCompleted?: boolean; limit?: number; offset?: number } = {},
  ): Promise<{
    data: ReminderDto[];
    pagination: { total: number; limit: number; offset: number; hasMore: boolean };
  }> {
    const db = getDb();
    const where = and(
      eq(reminders.userId, userId),
      ...(options.includeCompleted ? [] : [eq(reminders.completed, false)]),
    );

    const limit = options.limit || 50;
    const offset = options.offset || 0;

    const [[countRow], rows] = await Promise.all([
      db.select({ total: sql<number>`count(*)::int` }).from(reminders).where(where),
      db
        .select()
        .from(reminders)
        .where(where)
        .orderBy(desc(reminders.pinned), asc(reminders.remindAt))
        .limit(limit)
        .offset(offset),
    ]);

    const total = countRow?.total ?? 0;
    return {
      data: rows.map(toReminderDto),
      pagination: { total, limit, offset, hasMore: offset + limit < total },
    };
  }

  async getReminder(userId: string, reminderId: string): Promise<ReminderDto> {
    const [reminder] = await getDb()
      .select()
      .from(reminders)
      .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId)))
      .limit(1);
    if (!reminder) throw new NotFoundError('Reminder not found');
    return toReminderDto(reminder);
  }

  async updateReminder(
    userId: string,
    reminderId: string,
    updates: {
      text?: string;
      remindAt?: string;
      completed?: boolean;
      pinned?: boolean;
      snoozedUntil?: string | null;
    },
  ): Promise<ReminderDto> {
    const db = getDb();
    const updateData: Partial<typeof reminders.$inferInsert> = {};
    if (updates.text !== undefined) updateData.text = updates.text;
    if (updates.remindAt !== undefined) updateData.remindAt = new Date(updates.remindAt);
    if (updates.completed !== undefined) updateData.completed = updates.completed;
    if (updates.pinned !== undefined) updateData.pinned = updates.pinned;
    if (updates.snoozedUntil !== undefined) {
      updateData.snoozedUntil = updates.snoozedUntil ? new Date(updates.snoozedUntil) : null;
    }

    const owned = and(eq(reminders.id, reminderId), eq(reminders.userId, userId));
    const [reminder] =
      Object.keys(updateData).length === 0
        ? await db.select().from(reminders).where(owned).limit(1)
        : await db.update(reminders).set(updateData).where(owned).returning();
    if (!reminder) throw new NotFoundError('Reminder not found');
    return toReminderDto(reminder);
  }

  async deleteReminder(userId: string, reminderId: string): Promise<void> {
    const deleted = await getDb()
      .delete(reminders)
      .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId)))
      .returning({ id: reminders.id });
    if (deleted.length === 0) throw new NotFoundError('Reminder not found');
  }

  /**
   * Clear the snooze on every reminder that is due.
   *
   * One statement instead of a read followed by a write per row: the update's
   * own `where` selects exactly the rows the loop used to re-test, and
   * `returning` is what the count was for.
   */
  async processDueReminders(): Promise<number> {
    const db = getDb();
    const now = new Date();
    const due = and(
      eq(reminders.completed, false),
      lte(reminders.remindAt, now),
      or(sql`${reminders.snoozedUntil} is null`, lte(reminders.snoozedUntil, now)),
    );

    const [[countRow], cleared] = await Promise.all([
      db.select({ total: sql<number>`count(*)::int` }).from(reminders).where(due),
      db
        .update(reminders)
        .set({ snoozedUntil: null })
        .where(and(due, isNotNull(reminders.snoozedUntil)))
        .returning({ id: reminders.id }),
    ]);

    logger.debug('Due reminders processed', { due: countRow?.total ?? 0, cleared: cleared.length });
    return countRow?.total ?? 0;
  }

  // ─── Templates ──────────────────────────────────────────────────

  async listTemplates(userId: string): Promise<EmailTemplateDto[]> {
    const rows = await getDb()
      .select()
      .from(emailTemplates)
      .where(eq(emailTemplates.userId, userId))
      .orderBy(asc(emailTemplates.order), asc(emailTemplates.name));
    return rows.map(toTemplateDto);
  }

  async createTemplate(
    userId: string,
    data: { name: string; subject?: string; body: string },
  ): Promise<EmailTemplateDto> {
    const db = getDb();
    // `lower(name)`, matching `email_templates_user_id_lower_name_key` — a
    // case-insensitive uniqueness.
    const [existing] = await db
      .select({ id: emailTemplates.id })
      .from(emailTemplates)
      .where(
        and(
          eq(emailTemplates.userId, userId),
          sql`lower(${emailTemplates.name}) = lower(${data.name})`,
        ),
      )
      .limit(1);
    if (existing) throw new BadRequestError(`Template "${data.name}" already exists`);

    const [countRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(emailTemplates)
      .where(eq(emailTemplates.userId, userId));

    const [template] = await db
      .insert(emailTemplates)
      .values({
        userId,
        name: data.name.trim(),
        subject: data.subject || '',
        body: data.body,
        order: countRow?.count ?? 0,
      })
      .returning();
    return toTemplateDto(template);
  }

  async updateTemplate(
    userId: string,
    templateId: string,
    updates: { name?: string; subject?: string; body?: string },
  ): Promise<EmailTemplateDto> {
    const db = getDb();
    const cleanUpdates: Partial<typeof emailTemplates.$inferInsert> = {};
    if (updates.name !== undefined) cleanUpdates.name = updates.name.trim();
    if (updates.subject !== undefined) cleanUpdates.subject = updates.subject;
    if (updates.body !== undefined) cleanUpdates.body = updates.body;

    const owned = and(eq(emailTemplates.id, templateId), eq(emailTemplates.userId, userId));
    const [template] =
      Object.keys(cleanUpdates).length === 0
        ? await db.select().from(emailTemplates).where(owned).limit(1)
        : await db.update(emailTemplates).set(cleanUpdates).where(owned).returning();
    if (!template) throw new NotFoundError('Template not found');
    return toTemplateDto(template);
  }

  async deleteTemplate(userId: string, templateId: string): Promise<void> {
    const deleted = await getDb()
      .delete(emailTemplates)
      .where(and(eq(emailTemplates.id, templateId), eq(emailTemplates.userId, userId)))
      .returning({ id: emailTemplates.id });
    if (deleted.length === 0) throw new NotFoundError('Template not found');
  }

  // ─── Contacts ──────────────────────────────────────────────────────

  /**
   * The user's address book, optionally filtered by a free-text query.
   *
   * ## Why this does NOT use `contacts_search_vector_idx`
   *
   * Contact search is an unanchored case-insensitive SUBSTRING match over
   * `name`, `email` AND `company`, which no text index can serve, so it is a
   * scan. The `tsvector` on `contacts` covers `name` and `email` only, and it
   * does prefix matching, not infix. Using it here would silently drop `company`
   * from the search and stop matching mid-word.
   *
   * `pg_trgm` WOULD reproduce the current semantics with an index, and it is
   * available — but adopting an extension is a schema decision with a
   * migration-ordering cost in every environment, not something a call site
   * gets to make. So the scan stays: it is bounded by `user_id`, i.e. one person's contacts.
   */
  async listContacts(
    userId: string,
    options: { q?: string; starred?: boolean; limit?: number; offset?: number } = {},
  ): Promise<{ data: ContactDto[]; total: number }> {
    const { q, starred, limit = 50, offset = 0 } = options;
    const db = getDb();
    const needle = q?.trim();

    const where = and(
      eq(contacts.userId, userId),
      ...(starred ? [eq(contacts.starred, true)] : []),
      ...(needle
        ? [
            or(
              containsInsensitive(contacts.name, needle),
              containsInsensitive(contacts.email, needle),
              containsInsensitive(sql`coalesce(${contacts.company}, '')`, needle),
            ),
          ]
        : []),
    );

    const [rows, [countRow]] = await Promise.all([
      db
        .select()
        .from(contacts)
        .where(where)
        // `id` makes the order TOTAL: two contacts with the same name could
        // otherwise swap sides of a page boundary between two requests, so one
        // is returned twice and the other never.
        .orderBy(desc(contacts.starred), asc(contacts.name), asc(contacts.id))
        .limit(limit)
        .offset(offset),
      db.select({ total: sql<number>`count(*)::int` }).from(contacts).where(where),
    ]);

    return { data: rows.map(toContactDto), total: countRow?.total ?? 0 };
  }

  async createContact(
    userId: string,
    data: { name: string; email: string; company?: string; notes?: string; starred?: boolean },
  ): Promise<ContactDto> {
    const db = getDb();
    // CALL-SITE OBLIGATION (`db/schema/contacts.ts`): `email` is stored
    // lower-cased and trimmed. Postgres has no column setter, so it happens here — or
    // the user gets two address-book entries for one correspondent.
    const email = data.email.trim().toLowerCase();

    const [existing] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.userId, userId), eq(contacts.email, email)))
      .limit(1);

    if (existing) {
      throw new BadRequestError('A contact with this email already exists');
    }

    const [contact] = await db
      .insert(contacts)
      .values({
        userId,
        name: data.name.trim(),
        email,
        company: data.company?.trim() || null,
        notes: data.notes?.trim() || null,
        starred: data.starred ?? false,
        autoCollected: false,
      })
      .returning();

    return toContactDto(contact);
  }

  async updateContact(
    userId: string,
    contactId: string,
    updates: { name?: string; email?: string; company?: string; notes?: string; starred?: boolean },
  ): Promise<ContactDto> {
    const db = getDb();
    const updateData: Partial<typeof contacts.$inferInsert> = {};
    if (updates.name !== undefined) updateData.name = updates.name.trim();
    if (updates.email !== undefined) updateData.email = updates.email.trim().toLowerCase();
    if (updates.company !== undefined) updateData.company = updates.company.trim() || null;
    if (updates.notes !== undefined) updateData.notes = updates.notes.trim() || null;
    if (updates.starred !== undefined) updateData.starred = updates.starred;

    const owned = and(eq(contacts.id, contactId), eq(contacts.userId, userId));
    const [contact] =
      Object.keys(updateData).length === 0
        ? await db.select().from(contacts).where(owned).limit(1)
        : await db.update(contacts).set(updateData).where(owned).returning();
    if (!contact) throw new NotFoundError('Contact not found');
    return toContactDto(contact);
  }

  async deleteContact(userId: string, contactId: string): Promise<void> {
    const deleted = await getDb()
      .delete(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)))
      .returning({ id: contacts.id });
    if (deleted.length === 0) throw new NotFoundError('Contact not found');
  }

  /**
   * Auto-collect contacts from email addresses.
   * Creates contacts with autoCollected: true for addresses that don't exist yet.
   * Fire-and-forget — errors are logged but not thrown.
   */
  async autoCollectContacts(
    userId: string,
    addresses: Array<{ name?: string; address: string }>,
  ): Promise<void> {
    const db = getDb();

    for (const addr of addresses) {
      if (!addr.address) continue;
      const email = addr.address.trim().toLowerCase();
      if (!email) continue;

      try {
        // `on conflict do update` is the `$setOnInsert` + `$set` pair: the
        // insert-only fields are simply absent from the update, so an existing
        // contact keeps the name the user gave it and only its last-contacted
        // stamp moves. One statement, so the race the upsert existed for
        // cannot happen at all.
        await db
          .insert(contacts)
          .values({
            userId,
            name: addr.name?.trim() || email.split('@')[0],
            email,
            autoCollected: true,
            starred: false,
            lastContactedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [contacts.userId, contacts.email],
            set: { lastContactedAt: new Date() },
          });
      } catch (err: unknown) {
        logger.warn('Failed to auto-collect contact', {
          email,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /**
   * Search contacts for autocomplete suggestions.
   * Returns contacts matching the query, ordered by relevance.
   *
   * Same substring semantics — and the same reason for not using the
   * `tsvector` — as {@link listContacts}.
   */
  async searchContacts(
    userId: string,
    query: string,
    limit = 10,
  ): Promise<Array<{ name: string; address: string }>> {
    const needle = query?.trim();
    if (!needle || needle.length < 2) return [];

    const rows = await getDb()
      .select({ name: contacts.name, email: contacts.email })
      .from(contacts)
      .where(
        and(
          eq(contacts.userId, userId),
          or(
            containsInsensitive(contacts.name, needle),
            containsInsensitive(contacts.email, needle),
          ),
        ),
      )
      .orderBy(
        desc(contacts.starred),
        sql`${contacts.lastContactedAt} desc nulls last`,
        asc(contacts.name),
      )
      .limit(limit);

    return rows.map((c) => ({ name: c.name, address: c.email }));
  }
}

export const emailService = new EmailService();
export default emailService;

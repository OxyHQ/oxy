import { integerCheck, utf16MaxLength, utf16MinLength } from '@oxy.so/contracts';
import { z } from 'zod';
import { rfcMessageIdSchema } from '@oxy.so/contracts';

// POST /email/mailboxes
export const createMailboxSchema = z.object({
  name: z.string().trim().check(utf16MinLength(1)),
  parentPath: z.string().trim().optional(),
});

// Params with :mailboxId
export const mailboxIdParams = z.object({
  mailboxId: z.string().trim().check(utf16MinLength(1)),
});

// Params with :messageId
export const messageIdParams = z.object({
  messageId: z.string().trim().check(utf16MinLength(1)),
});

// PUT /email/messages/:messageId/flags
export const updateFlagsSchema = z.object({
  flags: z.object({
    seen: z.boolean().optional(),
    starred: z.boolean().optional(),
    answered: z.boolean().optional(),
    forwarded: z.boolean().optional(),
    draft: z.boolean().optional(),
    pinned: z.boolean().optional(),
  }),
});

// PUT /email/messages/:messageId/labels
export const updateLabelsSchema = z.object({
  add: z.array(z.string()).optional().default([]),
  remove: z.array(z.string()).optional().default([]),
});

// POST /email/messages/:messageId/move
export const moveMessageSchema = z.object({
  mailboxId: z.string().trim().check(utf16MinLength(1)),
});

// POST /email/messages/:messageId/snooze
export const snoozeMessageSchema = z.object({
  until: z.string().trim().check(utf16MinLength(1)),
});

// POST /email/messages/bulk/flags
export const bulkUpdateFlagsSchema = z.object({
  messageIds: z
    .array(z.string().check(utf16MinLength(1)))
    .min(1)
    .max(100),
  flags: z.object({
    seen: z.boolean().optional(),
    starred: z.boolean().optional(),
    answered: z.boolean().optional(),
    forwarded: z.boolean().optional(),
    draft: z.boolean().optional(),
    pinned: z.boolean().optional(),
  }),
});

// POST /email/messages/bulk/move
export const bulkMoveMessagesSchema = z.object({
  messageIds: z
    .array(z.string().check(utf16MinLength(1)))
    .min(1)
    .max(100),
  mailboxId: z.string().trim().check(utf16MinLength(1)),
});

export const bulkDeleteMessagesSchema = z.object({
  messageIds: z
    .array(z.string().check(utf16MinLength(1)))
    .min(1)
    .max(100),
});

export const moveMailboxMessagesSchema = z.object({
  mailboxId: z.string().trim().check(utf16MinLength(1)),
});

// POST /email/labels
export const createLabelSchema = z.object({
  name: z.string().trim().check(utf16MinLength(1)),
  color: z.string().trim().optional(),
});

// Params with :labelId
export const labelIdParams = z.object({
  labelId: z.string().trim().check(utf16MinLength(1)),
});

// PUT /email/labels/:labelId
export const updateLabelSchema = z.object({
  name: z.string().trim().optional(),
  color: z.string().trim().optional(),
});

// Canonical recipient shape used across the inbound path (storeIncomingMessage),
// the stored form (`EmailAddress` in `db/schema/messages.ts`), the outbound
// transporter (smtpOutbound.send), and the inbox UI. RFC 5321 address-spec is required;
// display name is optional. We do NOT accept bare strings or "Name <addr>"
// — clients must parse and submit the canonical object.
const recipientSchema = z.object({
  name: z.string().trim().check(utf16MaxLength(255)).optional(),
  address: z
    .string()
    .trim()
    .check(utf16MinLength(3))
    .check(utf16MaxLength(320)) // RFC 5321 addr-spec maximum
    .email('Recipient address must be a valid email address'),
});

export type RecipientInput = z.infer<typeof recipientSchema>;

// Canonical attachment input — a Message attachment is just a reference into
// the Oxy File Manager. The server resolves the File record, mirrors its
// originalName/mime/size into the Message subdocument, and creates a link
// (app: 'oxy-mail') so the file isn't orphaned. Only the file owner may
// reference their own files (enforced by the controller).
const attachmentInputSchema = z.object({
  fileId: z.string().trim().check(utf16MinLength(1)),
  contentId: z.string().trim().optional(),
  isInline: z.boolean().optional(),
});

export type AttachmentInput = z.infer<typeof attachmentInputSchema>;

// POST /email/messages (send)
export const sendMessageSchema = z.object({
  to: z.array(recipientSchema).min(1).max(100),
  cc: z.array(recipientSchema).max(100).optional(),
  bcc: z.array(recipientSchema).max(100).optional(),
  subject: z.string().check(utf16MaxLength(998)).optional(), // RFC 5322 line length limit
  text: z.string().optional(),
  html: z.string().optional(),
  inReplyTo: rfcMessageIdSchema.optional(),
  references: z.array(rfcMessageIdSchema).max(100).optional(),
  attachments: z.array(attachmentInputSchema).max(20).optional(),
  scheduledAt: z.string().optional(),
  requestReadReceipt: z.boolean().optional(),
  // Row id of the draft being sent; the server removes it after the send.
  draftId: z.string().trim().check(utf16MinLength(1)).optional(),
});

// POST /email/drafts
export const saveDraftSchema = z.object({
  to: z.array(recipientSchema).max(100).optional(),
  cc: z.array(recipientSchema).max(100).optional(),
  bcc: z.array(recipientSchema).max(100).optional(),
  subject: z.string().check(utf16MaxLength(998)).optional(),
  text: z.string().optional(),
  html: z.string().optional(),
  inReplyTo: rfcMessageIdSchema.optional(),
  references: z.array(rfcMessageIdSchema).max(100).optional(),
  attachments: z.array(attachmentInputSchema).max(20).optional(),
  existingDraftId: z.string().trim().optional(),
  expectedRevision: z.number().check(integerCheck()).min(1).optional(),
});

const savedSearchFiltersSchema = z
  .object({
    q: z.string().check(utf16MaxLength(500)).optional(),
    from: z.string().check(utf16MaxLength(128)).optional(),
    to: z.string().check(utf16MaxLength(128)).optional(),
    subject: z.string().check(utf16MaxLength(128)).optional(),
    hasAttachment: z.boolean().optional(),
    dateAfter: z.string().check(utf16MaxLength(40)).optional(),
    dateBefore: z.string().check(utf16MaxLength(40)).optional(),
    mailbox: z.string().check(utf16MaxLength(255)).optional(),
    starred: z.boolean().optional(),
    unread: z.boolean().optional(),
    label: z.string().check(utf16MaxLength(255)).optional(),
  })
  .strict();

export const createSavedSearchSchema = z.object({
  name: z.string().trim().check(utf16MinLength(1)).check(utf16MaxLength(100)),
  query: z.string().trim().check(utf16MaxLength(500)),
  filters: savedSearchFiltersSchema,
  order: z.number().check(integerCheck()).min(0).max(10000).optional(),
});

export const savedSearchIdParams = z.object({
  savedSearchId: z.string().trim().check(utf16MinLength(1)),
});

export const outboxIdParams = z.object({
  outboxId: z.string().trim().check(utf16MinLength(1)),
});

// POST /email/subscriptions/unsubscribe
export const unsubscribeSchema = z.object({
  senderAddress: z.string().trim().check(utf16MinLength(1)),
  method: z.enum(['list-unsubscribe', 'block']).optional(),
});

/** How an unsubscribe was carried out. `blocked` = the sender's mail moved to Spam. */
const unsubscribeMethodSchema = z.enum(['one-click', 'http', 'mailto', 'blocked']);

const offsetPaginationSchema = z.object({
  total: z.number().check(integerCheck()),
  limit: z.number().check(integerCheck()),
  offset: z.number().check(integerCheck()),
  hasMore: z.boolean(),
});

// GET /email/subscriptions — response
export const subscriptionSenderSchema = z.object({
  /** The sender address, lower-cased. Not a row id. */
  _id: z.string(),
  name: z.string(),
  messageCount: z.number().check(integerCheck()),
  readCount: z.number().check(integerCheck()),
  latestDate: z.date(),
  oldestDate: z.date(),
  latestMessageId: z.string(),
  hasListUnsubscribe: z.boolean(),
  type: z.enum(['list-unsubscribe', 'pattern-match', 'frequent']),
  senderAvatarPath: z.string().nullable().optional(),
  /** The user already unsubscribed from this sender. */
  unsubscribed: z.boolean(),
  /** When the user first unsubscribed; null when they have not. */
  unsubscribedAt: z.date().nullable(),
});

export const listSubscriptionsResponseSchema = z.object({
  data: z.array(subscriptionSenderSchema),
  pagination: offsetPaginationSchema,
});

// POST /email/subscriptions/unsubscribe — response
export const unsubscribeResponseSchema = z.object({
  data: z.object({
    success: z.literal(true),
    method: unsubscribeMethodSchema,
    /** When the user first unsubscribed from this sender. */
    unsubscribedAt: z.date(),
    /** True when the sender was already unsubscribed and nothing was sent to it again. */
    alreadyUnsubscribed: z.boolean(),
  }),
});

// PUT /email/bundles/:bundleId
export const bundleIdParams = z.object({
  bundleId: z.string().trim().check(utf16MinLength(1)),
});

export const updateBundleSchema = z.object({
  enabled: z.boolean().optional(),
  collapsed: z.boolean().optional(),
  matchLabels: z.array(z.string()).optional(),
  order: z.number().optional(),
});

// PUT /email/settings
// `autoReply` was `z.any()`: a date arrived as a string where the service
// stores a Date, and anything at all could be written. The forwarding address
// was unchecked too — mail was then forwarded to whatever was typed.
const optionalInstant = z
  .string()
  .trim()
  .nullable()
  .optional()
  .refine(
    (value) => value == null || value === '' || !Number.isNaN(Date.parse(value)),
    'Must be a valid date',
  )
  .transform((value) => (value ? new Date(value) : undefined));

export const updateEmailSettingsSchema = z.object({
  signature: z.string().check(utf16MaxLength(10_000)).optional(),
  autoReply: z
    .object({
      enabled: z.boolean(),
      subject: z.string().check(utf16MaxLength(998)).optional(),
      body: z.string().check(utf16MaxLength(10_000)).optional(),
      startDate: optionalInstant,
      endDate: optionalInstant,
    })
    .optional(),
  autoForwardTo: z.union([z.literal(''), z.string().trim().email()]).optional(),
  autoForwardKeepCopy: z.boolean().optional(),
});

// POST /email/reminders
export const createReminderSchema = z.object({
  text: z.string().trim().check(utf16MinLength(1)),
  remindAt: z
    .string()
    .trim()
    .refine((value) => !Number.isNaN(Date.parse(value)), 'Must be a valid date'),
  relatedMessageId: z.string().optional(),
});

// Params with :reminderId
export const reminderIdParams = z.object({
  reminderId: z.string().trim().check(utf16MinLength(1)),
});

// PUT /email/reminders/:reminderId
// The fields the reminder actually has. This schema used to accept only a
// `status` that nothing read, and — because validation replaces the body with
// its parsed result — stripped the `completed`, `pinned` and `snoozedUntil`
// the controller and the Inbox client both use: ticking a reminder off
// answered 200 and changed nothing.
const instantSchema = z
  .string()
  .trim()
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Must be a valid date');

export const updateReminderSchema = z.object({
  text: z.string().trim().check(utf16MinLength(1)).optional(),
  remindAt: instantSchema.optional(),
  completed: z.boolean().optional(),
  pinned: z.boolean().optional(),
  snoozedUntil: instantSchema.nullable().optional(),
});

// ─── Contacts ──────────────────────────────────────────────────────

// POST /email/contacts
export const createContactSchema = z.object({
  name: z.string().trim().check(utf16MinLength(1)),
  email: z.string().trim().email(),
  company: z.string().trim().optional(),
  notes: z.string().trim().optional(),
  starred: z.boolean().optional(),
});

// Params with :contactId
export const contactIdParams = z.object({
  contactId: z.string().trim().check(utf16MinLength(1)),
});

// PUT /email/contacts/:contactId
export const updateContactSchema = z.object({
  name: z.string().trim().check(utf16MinLength(1)).optional(),
  email: z.string().trim().email().optional(),
  company: z.string().trim().optional(),
  notes: z.string().trim().optional(),
  starred: z.boolean().optional(),
});

// ─── Email Filters ──────────────────────────────────────────────────

const filterConditionSchema = z.object({
  field: z.enum(['from', 'to', 'subject', 'has-attachment', 'size']),
  operator: z.enum([
    'contains',
    'equals',
    'not-contains',
    'starts-with',
    'ends-with',
    'greater-than',
    'less-than',
  ]),
  value: z.string().check(utf16MinLength(1)),
});

const filterActionSchema = z.object({
  type: z.enum(['move', 'label', 'star', 'mark-read', 'archive', 'delete', 'forward']),
  value: z.string().optional(),
});

// POST /email/filters
export const createFilterSchema = z.object({
  name: z.string().trim().check(utf16MinLength(1)),
  enabled: z.boolean().optional(),
  conditions: z.array(filterConditionSchema).min(1),
  matchAll: z.boolean().optional(),
  actions: z.array(filterActionSchema).min(1),
  order: z.number().optional(),
});

// Params with :filterId
export const filterIdParams = z.object({
  filterId: z.string().trim().check(utf16MinLength(1)),
});

// PUT /email/filters/:filterId
export const updateFilterSchema = z.object({
  name: z.string().trim().optional(),
  enabled: z.boolean().optional(),
  conditions: z.array(filterConditionSchema).min(1).optional(),
  matchAll: z.boolean().optional(),
  actions: z.array(filterActionSchema).min(1).optional(),
  order: z.number().optional(),
});

// ─── Templates ──────────────────────────────────────────────────

// POST /email/templates
export const createTemplateSchema = z.object({
  name: z.string().trim().check(utf16MinLength(1)),
  subject: z.string().trim().optional(),
  body: z.string().check(utf16MinLength(1)),
});

// Params with :templateId
export const templateIdParams = z.object({
  templateId: z.string().trim().check(utf16MinLength(1)),
});

// PUT /email/templates/:templateId
export const updateTemplateSchema = z.object({
  name: z.string().trim().check(utf16MinLength(1)).optional(),
  subject: z.string().trim().optional(),
  body: z.string().check(utf16MinLength(1)).optional(),
});

/**
 * Email Routes
 *
 * RESTful API routes for the Oxy email system.
 * All routes require authentication via authMiddleware.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { emailCapabilityAuth } from '../middleware/emailCapabilityAuth';
import { getEmailAgentContext } from '../controllers/emailContext.controller';
import { asyncHandler } from '../utils/asyncHandler';
import { validate } from '../middleware/validate';
import { BadRequestError } from '../utils/error';
import inboxInferenceRoutes from './inboxInference';
import {
  createMailboxSchema,
  mailboxIdParams,
  messageIdParams,
  updateFlagsSchema,
  updateLabelsSchema,
  moveMessageSchema,
  snoozeMessageSchema,
  bulkUpdateFlagsSchema,
  bulkMoveMessagesSchema,
  bulkDeleteMessagesSchema,
  moveMailboxMessagesSchema,
  createLabelSchema,
  labelIdParams,
  updateLabelSchema,
  sendMessageSchema,
  saveDraftSchema,
  unsubscribeSchema,
  bundleIdParams,
  updateBundleSchema,
  updateEmailSettingsSchema,
  createReminderSchema,
  reminderIdParams,
  updateReminderSchema,
  createFilterSchema,
  filterIdParams,
  updateFilterSchema,
  createTemplateSchema,
  templateIdParams,
  updateTemplateSchema,
  createSavedSearchSchema,
  savedSearchIdParams,
  outboxIdParams,
  createContactSchema,
  contactIdParams,
  updateContactSchema,
} from '../schemas/email.schemas';
// Schema-only bindings consumed by generate-openapi's `@response` annotations.
// biome-ignore lint/correctness/noUnusedImports: schema-only bindings consumed by generate-openapi's `@response` annotations
import type {
  listSubscriptionsResponseSchema,
  unsubscribeResponseSchema,
} from '../schemas/email.schemas';
import {
  listMailboxes,
  createMailbox,
  deleteMailbox,
  emptyMailbox,
  bulkDeleteMessages,
  moveMailboxMessages,
  markMailboxRead,
  listMessages,
  getMessage,
  getThread,
  updateMessageFlags,
  updateMessageLabels,
  moveMessage,
  deleteMessage,
  snoozeMessage,
  unsnoozeMessage,
  listLabels,
  createLabel,
  updateLabel,
  deleteLabel,
  sendMessage,
  retryMessageDeliveryHandler,
  saveDraft,
  searchMessages,
  getQuota,
  getEmailSettings,
  updateEmailSettings,
  listSubscriptions,
  unsubscribe,
  listBundles,
  updateBundle,
  listBundledMessages,
  bulkUpdateFlags,
  bulkMoveMessages,
  suggestContacts,
  listContacts,
  createContact,
  updateContact,
  deleteContact,
  createReminder,
  listReminders,
  getReminder,
  updateReminder,
  deleteReminder,
  listFilters,
  createFilter,
  updateFilter,
  deleteFilter,
  listTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  exportMessage,
  importMessages,
  listOutboundMessages,
  retryOutboundMessage,
  cancelOutboundMessage,
  listSavedSearches,
  createSavedSearch,
  deleteSavedSearch,
} from '../controllers/email.controller';

const router = Router();

const IMPORT_MAX_FILES = 5;
const IMPORT_MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024;

// Multer for .eml uploads on POST /import (in-memory, max 25 MB / file).
// Attachment uploads no longer flow through this route — clients upload files
// to the Oxy file manager (/assets) and reference them by fileId on send.
const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: IMPORT_MAX_FILE_SIZE_BYTES,
    files: IMPORT_MAX_FILES,
    fields: 0,
    parts: IMPORT_MAX_FILES,
  },
  fileFilter: (_req, file, cb) => {
    if (!file.originalname.toLowerCase().endsWith('.eml')) {
      cb(
        new BadRequestError(
          `Invalid file type: ${file.originalname}. Only .eml files are accepted.`,
        ),
      );
      return;
    }
    cb(null, true);
  },
});

const importUploadMiddleware = (req: Request, res: Response, next: NextFunction) => {
  importUpload.array('files', IMPORT_MAX_FILES)(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      next(new BadRequestError(err.message));
      return;
    }
    next(err);
  });
};

// Point inference is human-session only; agent capability tickets continue to
// address the explicit Inbox capability catalogue, not this product UI lane.
router.use('/ai', inboxInferenceRoutes);

// All remaining email routes require authentication.
router.use(emailCapabilityAuth);

router.get('/ai-context', asyncHandler(getEmailAgentContext));

// ─── Mailboxes ────────────────────────────────────────────────────

router.get('/mailboxes', asyncHandler(listMailboxes));
router.post('/mailboxes', validate({ body: createMailboxSchema }), asyncHandler(createMailbox));
/**
 * Delete a user-created folder, keeping its messages.
 *
 * Its messages are kept: they move to Archive
 * (Inbox when there is no Archive) before the folder is removed. System
 * folders cannot be deleted.
 */
router.delete(
  '/mailboxes/:mailboxId',
  validate({ params: mailboxIdParams }),
  asyncHandler(deleteMailbox),
);

router.post(
  '/mailboxes/:mailboxId/empty',
  validate({ params: mailboxIdParams }),
  asyncHandler(emptyMailbox),
);
router.post(
  '/mailboxes/:mailboxId/move',
  validate({ params: mailboxIdParams, body: moveMailboxMessagesSchema }),
  asyncHandler(moveMailboxMessages),
);
router.post(
  '/mailboxes/:mailboxId/read',
  validate({ params: mailboxIdParams }),
  asyncHandler(markMailboxRead),
);

// ─── Messages ─────────────────────────────────────────────────────

router.get('/messages', asyncHandler(listMessages));
router.get('/messages/bundled', asyncHandler(listBundledMessages));
// ─── Bulk Operations ─────────────────────────────────────────────
// Register these before /messages/:messageId routes so "bulk" is not
// captured as a messageId by Express' first-match routing.

router.post(
  '/messages/bulk/flags',
  validate({ body: bulkUpdateFlagsSchema }),
  asyncHandler(bulkUpdateFlags),
);
router.post(
  '/messages/bulk/delete',
  validate({ body: bulkDeleteMessagesSchema }),
  asyncHandler(bulkDeleteMessages),
);
router.post(
  '/messages/bulk/move',
  validate({ body: bulkMoveMessagesSchema }),
  asyncHandler(bulkMoveMessages),
);

router.get('/messages/:messageId', validate({ params: messageIdParams }), asyncHandler(getMessage));
router.get(
  '/messages/:messageId/thread',
  validate({ params: messageIdParams }),
  asyncHandler(getThread),
);
router.get(
  '/messages/:messageId/export',
  validate({ params: messageIdParams }),
  asyncHandler(exportMessage),
);
router.put(
  '/messages/:messageId/flags',
  validate({ params: messageIdParams, body: updateFlagsSchema }),
  asyncHandler(updateMessageFlags),
);
router.put(
  '/messages/:messageId/labels',
  validate({ params: messageIdParams, body: updateLabelsSchema }),
  asyncHandler(updateMessageLabels),
);
router.post(
  '/messages/:messageId/move',
  validate({ params: messageIdParams, body: moveMessageSchema }),
  asyncHandler(moveMessage),
);
router.delete(
  '/messages/:messageId',
  validate({ params: messageIdParams }),
  asyncHandler(deleteMessage),
);
router.post(
  '/messages/:messageId/snooze',
  validate({ params: messageIdParams, body: snoozeMessageSchema }),
  asyncHandler(snoozeMessage),
);
router.post(
  '/messages/:messageId/unsnooze',
  validate({ params: messageIdParams }),
  asyncHandler(unsnoozeMessage),
);
/**
 * Deliver a message the user sent again, now, with a fresh retry budget.
 *
 * For a message whose `delivery` is `failed` (or `retrying`, to try now rather
 * than at `nextAttemptAt`). Answers with the message, its `delivery` back at
 * `sending`; the outcome follows as `email:changed` with reason `delivery`.
 * @response 400 Error A recipient has since bounced or complained; edit the message and send it as new.
 * @response 404 Error The message does not exist or has no delivery.
 * @response 409 Error It is being delivered right now, or it was delivered.
 */
router.post(
  '/messages/:messageId/delivery/retry',
  validate({ params: messageIdParams }),
  asyncHandler(retryMessageDeliveryHandler),
);

// ─── Labels ──────────────────────────────────────────────────────

router.get('/labels', asyncHandler(listLabels));
/**
 * Create a label.
 *
 * Names are unique per user, ignoring case, and may not reuse
 * a system label's name.
 * @response 409 Error A label with this name (in any case) already exists.
 */
router.post('/labels', validate({ body: createLabelSchema }), asyncHandler(createLabel));
/**
 * Rename and/or recolour a label.
 *
 * A rename is applied to every message
 * carrying the label, to bundles matching it, to filter rules that apply it
 * and to saved searches naming it, all in one transaction.
 * @response 409 Error Another label with this name (in any case) already exists.
 */
router.put(
  '/labels/:labelId',
  validate({ params: labelIdParams, body: updateLabelSchema }),
  asyncHandler(updateLabel),
);
router.delete('/labels/:labelId', validate({ params: labelIdParams }), asyncHandler(deleteLabel));

// ─── Contacts ────────────────────────────────────────────────────

router.get('/contacts/suggest', asyncHandler(suggestContacts));
router.get('/contacts', asyncHandler(listContacts));
router.post('/contacts', validate({ body: createContactSchema }), asyncHandler(createContact));
router.put(
  '/contacts/:contactId',
  validate({ params: contactIdParams, body: updateContactSchema }),
  asyncHandler(updateContact),
);
router.delete(
  '/contacts/:contactId',
  validate({ params: contactIdParams }),
  asyncHandler(deleteContact),
);

// ─── Compose ──────────────────────────────────────────────────────

router.post('/messages', validate({ body: sendMessageSchema }), asyncHandler(sendMessage));
router.post('/drafts', validate({ body: saveDraftSchema }), asyncHandler(saveDraft));
router.get('/outbox', asyncHandler(listOutboundMessages));
router.post(
  '/outbox/:outboxId/retry',
  validate({ params: outboxIdParams }),
  asyncHandler(retryOutboundMessage),
);
router.post(
  '/outbox/:outboxId/cancel',
  validate({ params: outboxIdParams }),
  asyncHandler(cancelOutboundMessage),
);

// ─── Search ───────────────────────────────────────────────────────

router.get('/search', asyncHandler(searchMessages));
router.get('/saved-searches', asyncHandler(listSavedSearches));
router.post(
  '/saved-searches',
  validate({ body: createSavedSearchSchema }),
  asyncHandler(createSavedSearch),
);
router.delete(
  '/saved-searches/:savedSearchId',
  validate({ params: savedSearchIdParams }),
  asyncHandler(deleteSavedSearch),
);

// ─── Quota ────────────────────────────────────────────────────────

router.get('/quota', asyncHandler(getQuota));

// ─── Import ───────────────────────────────────────────────────────
// .eml files are uploaded as multipart via multer; attachments inside the
// .eml are extracted server-side and persisted via the Oxy file manager
// (assetService.uploadFileDirect), exactly like inbound MIME from Cloudflare.

router.post('/import', importUploadMiddleware, asyncHandler(importMessages));

// ─── Subscriptions ───────────────────────────────────────────

/**
 * List the senders the user receives regular mail from.
 *
 * Senders with three or more received messages (Inbox and Archive), most
 * frequent first, offset-paginated with `limit` (default 50, max 100) and
 * `offset`. A sender the user already unsubscribed from stays listed with
 * `unsubscribed: true` and the time in `unsubscribedAt`.
 * @response 200 listSubscriptionsResponseSchema One page of senders, with the total.
 */
router.get('/subscriptions', asyncHandler(listSubscriptions));
/**
 * Unsubscribe from a sender, or block it.
 *
 * Unsubscribes through the sender's List-Unsubscribe header (one-click
 * POST, then GET, then mailto), falling back to moving its mail to Spam; or
 * block it outright with `method: "block"`. Idempotent: a sender already
 * unsubscribed is answered from the stored result with
 * `alreadyUnsubscribed: true` and nothing is sent to it again. A `block`
 * always runs, since it only moves mail locally.
 * @response 200 unsubscribeResponseSchema How the unsubscribe was carried out, and when.
 */
router.post(
  '/subscriptions/unsubscribe',
  validate({ body: unsubscribeSchema }),
  asyncHandler(unsubscribe),
);

// ─── Bundles ──────────────────────────────────────────────────────

router.get('/bundles', asyncHandler(listBundles));
router.put(
  '/bundles/:bundleId',
  validate({ params: bundleIdParams, body: updateBundleSchema }),
  asyncHandler(updateBundle),
);

// ─── Reminders ───────────────────────────────────────────────────

router.post('/reminders', validate({ body: createReminderSchema }), asyncHandler(createReminder));
router.get('/reminders', asyncHandler(listReminders));
router.get(
  '/reminders/:reminderId',
  validate({ params: reminderIdParams }),
  asyncHandler(getReminder),
);
router.put(
  '/reminders/:reminderId',
  validate({ params: reminderIdParams, body: updateReminderSchema }),
  asyncHandler(updateReminder),
);
router.delete(
  '/reminders/:reminderId',
  validate({ params: reminderIdParams }),
  asyncHandler(deleteReminder),
);

// ─── Filters ────────────────────────────────────────────────────

router.get('/filters', asyncHandler(listFilters));
router.post('/filters', validate({ body: createFilterSchema }), asyncHandler(createFilter));
router.put(
  '/filters/:filterId',
  validate({ params: filterIdParams, body: updateFilterSchema }),
  asyncHandler(updateFilter),
);
router.delete(
  '/filters/:filterId',
  validate({ params: filterIdParams }),
  asyncHandler(deleteFilter),
);

// ─── Templates ──────────────────────────────────────────────────

router.get('/templates', asyncHandler(listTemplates));
router.post('/templates', validate({ body: createTemplateSchema }), asyncHandler(createTemplate));
router.put(
  '/templates/:templateId',
  validate({ params: templateIdParams, body: updateTemplateSchema }),
  asyncHandler(updateTemplate),
);
router.delete(
  '/templates/:templateId',
  validate({ params: templateIdParams }),
  asyncHandler(deleteTemplate),
);

// ─── Settings ─────────────────────────────────────────────────────

router.get('/settings', asyncHandler(getEmailSettings));
router.put(
  '/settings',
  validate({ body: updateEmailSettingsSchema }),
  asyncHandler(updateEmailSettings),
);

export default router;

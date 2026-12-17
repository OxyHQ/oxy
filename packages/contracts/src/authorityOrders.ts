import { utf16MaxLength, utf16MinLength } from './stringChecks';
/**
 * `POST /authority-orders` — an order from a public authority under DSA art. 9
 * (against illegal content) or art. 10 (information about a recipient).
 *
 * Who the authority is, its member state and the contact for acknowledgements
 * are NEVER in the body: they come from the registry entry of the signed-in
 * operator's verified mailbox (docs/moderation/legal-flows-design.md §2.1).
 */
import { z } from 'zod';
import {
  AUTHORITY_KINDS,
  AUTHORITY_ORDER_ACTIONS,
  AUTHORITY_ORDER_KINDS,
  AUTHORITY_ORDER_LIMITS,
  AUTHORITY_ORDER_NOTICE_MODES,
  GEO_RESTRICTION_WORLDWIDE,
  type AuthorityOrderAction,
  type AuthorityOrderKind,
  type AuthorityOrderNoticeMode,
  type AuthorityOrderState,
  type AuthorityVerificationStatus,
} from './client/authorityOrders';

export {
  AUTHORITY_CALLBACK_CONTACT_SOURCES,
  AUTHORITY_KINDS,
  AUTHORITY_ORDER_ACTIONS,
  AUTHORITY_ORDER_ELEMENTS,
  AUTHORITY_ORDER_ERROR_CODES,
  AUTHORITY_ORDER_KINDS,
  AUTHORITY_ORDER_LIMITS,
  AUTHORITY_ORDER_NOTICE_MODES,
  AUTHORITY_ORDER_REFERENCE_PATTERN,
  AUTHORITY_ORDER_STATES,
  AUTHORITY_VERIFICATION_STATUSES,
  GEO_RESTRICTION_WORLDWIDE,
} from './client/authorityOrders';
export type {
  AuthorityKind,
  AuthorityOrderAction,
  AuthorityOrderElementCode,
  AuthorityOrderKind,
  AuthorityOrderNoticeMode,
  AuthorityOrderState,
  AuthorityVerificationStatus,
} from './client/authorityOrders';

const L = AUTHORITY_ORDER_LIMITS;
const text = (min: number, max: number) =>
  z.string().trim().check(utf16MinLength(min)).check(utf16MaxLength(max));
const isoDate = z.string().datetime({ offset: true });
const country = z.string().regex(/^[A-Z]{2}$/, 'An ISO 3166-1 alpha-2 code in capitals');

/**
 * The fields an order's elements are carried in: every one optional, because an order that lacks one
 * is not refused with a bare 400 — it is held (`needs_information`) and the sender is told exactly
 * what is missing (art. 9(2) / 10(2); `AUTHORITY_ORDER_ELEMENTS`), then completes it with
 * `POST /authority-orders/:id/supplement`.
 */
const orderElements = {
  /** The authority's own date of the order. */
  issuedAt: isoDate.optional(),
  /** By when the order must be carried out, if it says. */
  deadlineAt: isoDate.optional(),
  legalBasis: text(1, L.maxLegalBasis).optional(),
  /** The order's own statement of reasons (art. 9(2)(a)(ii)), as the authority wrote it. */
  reasons: text(1, L.maxReasons).optional(),
  /** Art. 9 only: the content, as exact https links. */
  targets: z
    .array(text(1, L.maxUrl).refine((value) => value.startsWith('https://'), 'An https URL'))
    .max(L.maxTargets)
    .default([]),
  action: z.enum(AUTHORITY_ORDER_ACTIONS).default('geo_restrict'),
  /** The territory the order covers (art. 9(2)(b)); no default: the order must say. */
  territorialScope: z.array(country).min(1).max(L.maxCountries).optional(),
  /** An art. 9 order for removal everywhere must say why the territory is not enough. */
  worldwideJustification: text(1, L.maxJustification).optional(),
  /** The redress mechanisms available to Oxy and to the person concerned (art. 9(2)(a)(v)). */
  redress: text(1, L.maxRedress).optional(),
  /** Art. 10 only: exactly one of the recipient's handle or account id. */
  subject: z
    .object({ handle: text(1, 64).optional(), accountId: text(1, 64).optional() })
    .strict()
    .optional(),
  informationRequested: text(1, L.maxInformationRequested).optional(),
};

const userNoticeSchema = z
  .object({
    mode: z.enum(AUTHORITY_ORDER_NOTICE_MODES).default('allowed'),
    /** Required for `delayed`: when Oxy may tell the person. */
    notifyAfter: isoDate.optional(),
  })
  .strict();

export const authorityOrderCreateSchema = z
  .object({
    kind: z.enum(AUTHORITY_ORDER_KINDS),
    /** The authority's own reference for the order. A resubmission of the same one is the same order. */
    orderReference: text(1, L.maxOrderReference),
    /**
     * Who the sender says the issuing authority is. Used ONLY for a sender Oxy does not know yet (it
     * is what the order waits to be verified against); for a known authority the registry decides.
     */
    issuingAuthority: z
      .object({ name: text(1, L.maxAuthorityName), country })
      .strict()
      .optional(),
    ...orderElements,
    userNotice: userNoticeSchema.default({ mode: 'allowed' }),
  })
  .strict()
  .superRefine((value, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (value.kind === 'illegal_content') {
      if (value.subject) issue(['subject'], 'Only an art. 10 order names a recipient');
      if (value.action === 'remove' && !value.worldwideJustification) {
        issue(
          ['worldwideJustification'],
          'Removal everywhere must say why the territory is not enough',
        );
      }
    } else {
      if (value.targets.length > 0) issue(['targets'], 'An art. 10 order names no content');
      const named =
        Number(Boolean(value.subject?.handle)) + Number(Boolean(value.subject?.accountId));
      if (value.subject && named !== 1) {
        issue(['subject'], 'Name the recipient by exactly one of handle or account id');
      }
    }
    if (value.userNotice.mode === 'delayed' && !value.userNotice.notifyAfter) {
      issue(['userNotice', 'notifyAfter'], 'A delayed notice says when');
    }
    if (value.userNotice.mode !== 'delayed' && value.userNotice.notifyAfter) {
      issue(['userNotice', 'notifyAfter'], 'Only a delayed notice has a date');
    }
  });

export type AuthorityOrderCreate = z.infer<typeof authorityOrderCreateSchema>;

/**
 * `POST /authority-orders/:id/supplement` — what an order that was held for missing elements is
 * completed with. Strict; every field optional, at least one present.
 */
export const authorityOrderSupplementSchema = z
  .object({
    legalBasis: orderElements.legalBasis,
    reasons: orderElements.reasons,
    targets: z
      .array(text(1, L.maxUrl).refine((v) => v.startsWith('https://'), 'An https URL'))
      .max(L.maxTargets)
      .optional(),
    territorialScope: orderElements.territorialScope,
    redress: orderElements.redress,
    subject: orderElements.subject,
    informationRequested: orderElements.informationRequested,
    issuingAuthority: z
      .object({ name: text(1, L.maxAuthorityName), country })
      .strict()
      .optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: 'Send at least one element',
  });

export type AuthorityOrderSupplement = z.infer<typeof authorityOrderSupplementSchema>;

/** `POST /authority-orders/internal/authorities` — register an authority once verified (first-party services only). */
export const authorityRegisterSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .max(64)
      .optional(),
    name: text(1, L.maxAuthorityName),
    englishName: text(1, L.maxAuthorityName),
    country,
    /** The authority's PUBLISHED contact page: where a callback goes (never a contact from an order). */
    contactUrl: text(1, L.maxUrl).refine((value) => value.startsWith('https://'), 'An https URL'),
    kind: z.enum(AUTHORITY_KINDS),
    allowedEmailDomains: z
      .array(z.string().regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/))
      .min(1)
      .max(L.maxDomains),
    orderKinds: z.array(z.enum(AUTHORITY_ORDER_KINDS)).min(1).default(['illegal_content']),
  })
  .strict();

export type AuthorityRegister = z.infer<typeof authorityRegisterSchema>;

/**
 * `POST /authority-orders/internal/:id/callback` — a callback through the authority's published
 * contact was made and the authority confirmed the order. The contact is NEVER in the request: it
 * is the registry's, and a body that names one is refused (strict).
 */
export const authorityCallbackSchema = z.object({ note: text(1, L.maxNote).optional() }).strict();

export type AuthorityCallback = z.infer<typeof authorityCallbackSchema>;

/** `POST /authority-orders/internal/:id/reject` — the sender is not the authority it says. */
export const authorityRejectSchema = z.object({ reason: text(1, L.maxNote) }).strict();

export type AuthorityReject = z.infer<typeof authorityRejectSchema>;

/** One target as the authority reads it. */
export interface AuthorityOrderTargetView {
  id: string;
  url: string | null;
  resolution: 'file' | 'app_resource' | 'unresolved';
  enforcedAt: string | null;
  note: string | null;
}

/** An order as the authority that sent it reads it. */
export interface AuthorityOrderView {
  id: string;
  reference: string;
  kind: AuthorityOrderKind;
  orderReference: string;
  state: AuthorityOrderState;
  action: AuthorityOrderAction;
  territorialScope: string[];
  userNotice: AuthorityOrderNoticeMode;
  receivedAt: string;
  deadlineAt: string | null;
  appliedAt: string | null;
  confirmedAt: string | null;
  /** The `AUTHORITY_ORDER_ELEMENTS` codes still missing while the order is `needs_information`. */
  missing: string[];
  verification: {
    status: AuthorityVerificationStatus;
    senderDomain: string;
    senderDomainOfficial: boolean;
    senderDomainMatchesAuthority: boolean;
    eidasSignatureValid: boolean;
    callbackConfirmed: boolean;
    /** Always `registry` when a callback was recorded. */
    callbackContactSource: 'registry' | null;
  };
  /** Whether the effect was confirmed before the order's deadline (null: no deadline). */
  withinDeadline: boolean | null;
  targets: AuthorityOrderTargetView[];
  events: { type: string; at: string }[];
}

/** What an art. 10 order gets: a closed set of account data. */
export interface AuthorityOrderInformation {
  accountId: string;
  username: string | null;
  email: string | null;
  accountCreatedAt: string;
  accountStatus: string;
}

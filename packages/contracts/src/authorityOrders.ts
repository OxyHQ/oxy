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
  AUTHORITY_ORDER_ACTIONS,
  AUTHORITY_ORDER_KINDS,
  AUTHORITY_ORDER_LIMITS,
  AUTHORITY_ORDER_NOTICE_MODES,
  GEO_RESTRICTION_WORLDWIDE,
  type AuthorityOrderAction,
  type AuthorityOrderKind,
  type AuthorityOrderNoticeMode,
  type AuthorityOrderState,
} from './client/authorityOrders';

export {
  AUTHORITY_KINDS,
  AUTHORITY_ORDER_ACTIONS,
  AUTHORITY_ORDER_ERROR_CODES,
  AUTHORITY_ORDER_KINDS,
  AUTHORITY_ORDER_LIMITS,
  AUTHORITY_ORDER_NOTICE_MODES,
  AUTHORITY_ORDER_REFERENCE_PATTERN,
  AUTHORITY_ORDER_STATES,
  GEO_RESTRICTION_WORLDWIDE,
} from './client/authorityOrders';
export type {
  AuthorityKind,
  AuthorityOrderAction,
  AuthorityOrderKind,
  AuthorityOrderNoticeMode,
  AuthorityOrderState,
} from './client/authorityOrders';

const L = AUTHORITY_ORDER_LIMITS;
const text = (min: number, max: number) =>
  z.string().trim().check(utf16MinLength(min)).check(utf16MaxLength(max));
const isoDate = z.string().datetime({ offset: true });
const country = z.string().regex(/^[A-Z]{2}$/, 'An ISO 3166-1 alpha-2 code in capitals');

export const authorityOrderCreateSchema = z
  .object({
    kind: z.enum(AUTHORITY_ORDER_KINDS),
    /** The authority's own reference for the order. A resubmission of the same one is the same order. */
    orderReference: text(1, L.maxOrderReference),
    legalBasis: text(1, L.maxLegalBasis),
    /** The order's own statement of reasons (art. 9(2)(a)), as the authority wrote it. */
    reasons: text(1, L.maxReasons),
    issuedAt: isoDate,
    /** By when the order must be carried out, if it says. */
    deadlineAt: isoDate.optional(),
    /** Art. 9 only. */
    targets: z
      .array(text(1, L.maxUrl).refine((value) => value.startsWith('https://'), 'An https URL'))
      .max(L.maxTargets)
      .default([]),
    action: z.enum(AUTHORITY_ORDER_ACTIONS).default('geo_restrict'),
    /** The territory the order covers; defaults to the authority's own member state. */
    territorialScope: z.array(country).min(1).max(L.maxCountries).optional(),
    /** An art. 9 order for removal everywhere must say why the territory is not enough. */
    worldwideJustification: text(1, L.maxJustification).optional(),
    userNotice: z
      .object({
        mode: z.enum(AUTHORITY_ORDER_NOTICE_MODES).default('allowed'),
        /** Required for `delayed`: when Oxy may tell the person. */
        notifyAfter: isoDate.optional(),
      })
      .strict()
      .default({ mode: 'allowed' }),
    /** Art. 10 only: exactly one of the recipient's handle or account id. */
    subject: z
      .object({ handle: text(1, 64).optional(), accountId: text(1, 64).optional() })
      .strict()
      .optional(),
    informationRequested: text(1, L.maxInformationRequested).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (value.kind === 'illegal_content') {
      if (value.targets.length === 0) issue(['targets'], 'An art. 9 order names the content');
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
      if (named !== 1)
        issue(['subject'], 'Name the recipient by exactly one of handle or account id');
      if (!value.informationRequested) {
        issue(['informationRequested'], 'Say what information the order asks for');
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

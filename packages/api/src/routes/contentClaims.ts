/**
 * `/content-claims` — rights and privacy claims, and the takedown (ADR 0043
 * D10).
 *
 * - `POST /` is PUBLIC: the Oxy website's "Report content / rights claim" page
 *   (`oxy.so/transparency/legal`) posts here, signed in or not. A valid bearer
 *   records the submitting account; none is needed. CORS is the registry's
 *   (`config/cors.ts`): `oxy.so` is a first-party application origin. Limited
 *   per IP ({@link SUBMIT_PER_IP}) and per claimant email
 *   ({@link SUBMIT_PER_EMAIL}), 429 with `Retry-After`.
 * - Everything else is the staff review, behind the `content:claims` staff
 *   capability (`middleware/requireStaff.ts`): the queue, a claim in full (the
 *   claimant's statement opened), and the actions on it.
 * - `POST /referrals` is an Oxy SERVICE's (ADR 0043 D14): a first-party
 *   workload refers content it hosts, on a reason from a closed list. No
 *   person is named and none is told; the staff are. A customer key or a
 *   third-party application is refused.
 * - `POST /counter-notices` is the OWNER's: a signed-in account disputes a
 *   claim that took down its files (17 U.S.C. § 512(g)). Limited per network
 *   ({@link COUNTER_NOTICE_PER_IP}) and per account
 *   ({@link COUNTER_NOTICE_PER_ACCOUNT}).
 * - `GET /:id/targets/:targetId/content` streams a claimed file to a reviewer
 *   on a short-lived token the review minted (`claimPreviewToken.ts`) — a
 *   blocked or private file is otherwise served to nobody.
 */

import express, { type Request, type Response } from 'express';
import {
  CONTENT_CLAIM_COUNTER_NOTICE_LIMITS,
  CONTENT_CLAIM_ERROR_CODES,
  CONTENT_CLAIM_LIMITS,
  type ContentClaimCounterNotice,
  type ContentClaimCounterNoticeValidationKey,
  type ContentClaimSubmission,
  type ContentClaimValidationKey,
  type ContentReferral,
  contentClaimCounterNoticeSchema,
  contentClaimSubmissionSchema,
  contentReferralResponseSchema,
  contentReferralSchema,
  dmcaNoticeSchema,
  proofOfSuitSchema,
  type DmcaNotice,
  type ProofOfSuit,
} from '@oxy.so/contracts';
import {
  authMiddleware,
  serviceAuthMiddleware,
  type AuthRequest,
  type ServiceAuthRequest,
} from '../middleware/auth';
import { resolveOperatorId } from '../middleware/operator';
import { optionalAuthMiddleware } from '../middleware/optionalAuth';
import { rateLimit } from '../middleware/rateLimiter';
import { hasStaffCapability, requireStaffCapability } from '../middleware/requireStaff';
import { validate } from '../middleware/validate';
import {
  contentClaimAttachTargetsSchema,
  contentClaimBlockSchema,
  contentClaimIdParamsSchema,
  contentClaimListQuerySchema,
  contentClaimOptionalNoteSchema,
  contentClaimPreviewQuerySchema,
  contentClaimRejectSchema,
  contentClaimRequiredNoteSchema,
  contentClaimTargetParamsSchema,
  type ContentClaimListQuery,
} from '../schemas/contentClaims.schemas';
import { s3Service } from '../services/s3ServiceSingleton';
import {
  CLAIM_PREVIEW_TOKEN_PARAM,
  signClaimPreviewToken,
  verifyClaimPreviewToken,
} from '../services/contentClaims/claimPreviewToken';
import {
  addContentClaimNote,
  attachClaimTargets,
  blockClaimTargets,
  findClaimTarget,
  getContentClaim,
  listContentClaims,
  recordCounterNotice,
  reinstateContentClaim,
  rejectContentClaim,
  startContentClaimReview,
  intakeClaim,
  submitContentClaim,
  submitContentReferral,
  submitCounterNotice,
  upholdContentClaim,
} from '../services/contentClaims/contentClaim.service';
import { submitProofOfSuit } from '../services/contentClaims/counterNoticeClock';
import { OXY_API_HOSTS } from '../services/contentClaims/contentClaimUrls';
import { findFileById } from '../services/fileRepository';
import { asyncHandler } from '../utils/asyncHandler';
import { ForbiddenError, NotFoundError, UnauthorizedError } from '../utils/error';
import { hashedIpKey } from '../utils/ipKey';
import { logger } from '../utils/logger';
import { SERVER_KEY_LABELS, serverHmacHex } from '../utils/serverKey';

const router = express.Router();

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Reports one network may file per hour. */
export const SUBMIT_PER_IP = 10;
/** Reports one claimant email may file per day. */
export const SUBMIT_PER_EMAIL = 5;

const RATE_LIMITED_MESSAGE = 'Too many reports in a short time. Try again later.';

const submitIpLimiter = rateLimit({
  prefix: 'rl:content-claims:submit:ip:',
  windowMs: HOUR_MS,
  max: SUBMIT_PER_IP,
  message: RATE_LIMITED_MESSAGE,
  keyGenerator: (req: Request): string => `content-claims:submit:ip:${hashedIpKey(req)}`,
});

/**
 * Keyed by the claimant's email as an HMAC under its own server key — the
 * address never reaches Redis. Runs AFTER validation, so `req.body` is the
 * parsed submission.
 */
const submitEmailLimiter = rateLimit({
  prefix: 'rl:content-claims:submit:email:',
  windowMs: DAY_MS,
  max: SUBMIT_PER_EMAIL,
  message: RATE_LIMITED_MESSAGE,
  keyGenerator: (req: Request): string =>
    `content-claims:submit:email:${serverHmacHex(
      SERVER_KEY_LABELS.contentClaimRateLimit,
      (req.body as ContentClaimSubmission).claimant.email.trim().toLowerCase(),
    )}`,
});

/** Counter-notices one network may send per hour. */
export const COUNTER_NOTICE_PER_IP = 10;
/** Counter-notices one account may send per day. */
export const COUNTER_NOTICE_PER_ACCOUNT = 5;

const counterNoticeIpLimiter = rateLimit({
  prefix: 'rl:content-claims:counter-notice:ip:',
  windowMs: HOUR_MS,
  max: COUNTER_NOTICE_PER_IP,
  message: 'Too many counter-notices in a short time. Try again later.',
  keyGenerator: (req: Request): string => `content-claims:counter-notice:ip:${hashedIpKey(req)}`,
});

const counterNoticeAccountLimiter = rateLimit({
  prefix: 'rl:content-claims:counter-notice:account:',
  windowMs: DAY_MS,
  max: COUNTER_NOTICE_PER_ACCOUNT,
  message: 'Too many counter-notices in a short time. Try again later.',
  keyGenerator: (req: Request): string => {
    const userId = (req as AuthRequest).user?._id;
    return userId
      ? `content-claims:counter-notice:account:${userId}`
      : `content-claims:counter-notice:ip:${hashedIpKey(req)}`;
  },
});

const staffLimiter = rateLimit({
  prefix: 'rl:content-claims:staff:',
  windowMs: 15 * 60 * 1000,
  max: 600,
  keyGenerator: (req: Request): string => {
    const userId = (req as AuthRequest).user?._id;
    return userId
      ? `content-claims:staff:${userId}`
      : `content-claims:staff:ip:${hashedIpKey(req)}`;
  },
});

const requireClaimsCapability = requireStaffCapability('content:claims');

/** Each validation key, as the sentence the API answers for it. */
const VALIDATION_MESSAGES: Record<ContentClaimValidationKey, string> = {
  'contentClaim.errors.kind': 'Choose what you are reporting.',
  'contentClaim.errors.contentUrlsRequired': 'Add at least one link to the content.',
  'contentClaim.errors.contentUrlsTooMany': `Add no more than ${CONTENT_CLAIM_LIMITS.maxUrls} links.`,
  'contentClaim.errors.contentUrlInvalid':
    'Each link must be a full address that starts with https://.',
  'contentClaim.errors.descriptionShort': `Describe the content in at least ${CONTENT_CLAIM_LIMITS.minDescription} characters.`,
  'contentClaim.errors.descriptionLong': `Keep the description to ${CONTENT_CLAIM_LIMITS.maxDescription} characters or fewer.`,
  'contentClaim.errors.originalWorkUrl': 'Enter a full address that starts with https://.',
  'contentClaim.errors.name': 'Enter your full name.',
  'contentClaim.errors.email': 'Enter an email we can reply to.',
  'contentClaim.errors.organization': `Keep the organization name to ${CONTENT_CLAIM_LIMITS.maxOrganization} characters or fewer.`,
  'contentClaim.errors.relationship': 'Choose your relationship to the content.',
  'contentClaim.errors.goodFaith': 'Confirm the good-faith statement.',
  'contentClaim.errors.accurate': 'Confirm that the information is accurate.',
  'contentClaim.errors.signature': 'Type your full name as your signature.',
};

function sentenceFor(message: string): string {
  return (VALIDATION_MESSAGES as Record<string, string>)[message] ?? 'This value is not valid.';
}

/**
 * Parse the submission; on failure answer `400 { error, code, fields }` —
 * `fields` maps each body path (`claimant.email`, `contentUrls.3`) to one
 * sentence, the shape the website maps onto its form.
 */
function validateSubmission(req: Request, res: Response, next: express.NextFunction): void {
  const parsed = contentClaimSubmissionSchema.safeParse(req.body ?? {});
  if (parsed.success) {
    req.body = parsed.data;
    next();
    return;
  }
  const fields: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const path = issue.path.length > 0 ? issue.path.join('.') : 'body';
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        const keyPath = path === 'body' ? key : `${path}.${key}`;
        fields[keyPath] ??= 'This field is not part of a report.';
      }
      continue;
    }
    fields[path] ??= sentenceFor(issue.message);
  }
  res.status(400).json({
    error: 'Some details of your report need attention.',
    code: CONTENT_CLAIM_ERROR_CODES.invalid,
    fields,
  });
}

const N = CONTENT_CLAIM_COUNTER_NOTICE_LIMITS;

/** Each counter-notice validation key, as the sentence the API answers for it. */
const COUNTER_NOTICE_MESSAGES: Record<ContentClaimCounterNoticeValidationKey, string> = {
  'contentClaim.counterNotice.errors.claim':
    'Give the reference from the email you received, or the files that were removed.',
  'contentClaim.counterNotice.errors.reference':
    'Enter the reference exactly as it appears in the email, like OXY-7K3M-9Q2D.',
  'contentClaim.counterNotice.errors.claimId': 'This claim id is not valid.',
  'contentClaim.counterNotice.errors.fileIds': `Name between 1 and ${N.maxFileIds} removed files.`,
  'contentClaim.counterNotice.errors.name': 'Enter your full name.',
  'contentClaim.counterNotice.errors.address': 'Enter your postal address.',
  'contentClaim.counterNotice.errors.phone': 'Enter a telephone number we can reach you on.',
  'contentClaim.counterNotice.errors.email': 'Enter an email we can reply to.',
  'contentClaim.counterNotice.errors.materialDescription': `Describe what was removed in at least ${N.minMaterial} characters.`,
  'contentClaim.counterNotice.errors.materialLocation':
    'Say where the material appeared before it was removed.',
  'contentClaim.counterNotice.errors.explanation': `Explain why the removal was a mistake in at least ${N.minExplanation} characters.`,
  'contentClaim.counterNotice.errors.perjury':
    'Confirm the statement made under penalty of perjury.',
  'contentClaim.counterNotice.errors.jurisdiction': 'Confirm your consent to jurisdiction.',
  'contentClaim.counterNotice.errors.serviceOfProcess':
    'Confirm that you will accept service of process.',
  'contentClaim.counterNotice.errors.disclosure':
    'Confirm that you understand your counter-notice is sent to the person who made the claim.',
  'contentClaim.counterNotice.errors.signature': 'Type your full name as your signature.',
};

/** As {@link validateSubmission}, for an owner's counter-notice. */
function validateCounterNotice(req: Request, res: Response, next: express.NextFunction): void {
  const parsed = contentClaimCounterNoticeSchema.safeParse(req.body ?? {});
  if (parsed.success) {
    req.body = parsed.data;
    next();
    return;
  }
  const fields: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const path = issue.path.length > 0 ? issue.path.join('.') : 'body';
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        const keyPath = path === 'body' ? key : `${path}.${key}`;
        fields[keyPath] ??= 'This field is not part of a counter-notice.';
      }
      continue;
    }
    fields[path] ??=
      (COUNTER_NOTICE_MESSAGES as Record<string, string>)[issue.message] ??
      'This value is not valid.';
  }
  res.status(400).json({
    error: 'Some details of your counter-notice need attention.',
    code: CONTENT_CLAIM_ERROR_CODES.counterNoticeInvalid,
    fields,
  });
}

/** The hosts this API answers on: the request's own and the canonical ones. */
function apiHostsFor(req: Request): string[] {
  const own = req.get('host');
  return [...OXY_API_HOSTS, ...(own ? [own.toLowerCase()] : [])];
}

/**
 * @openapi
 * /content-claims:
 *   post:
 *     tags: [Safety]
 *     summary: Report content, or make a rights or privacy claim
 *     security:
 *       - {}
 *       - bearerAuth: []
 *     description: >
 *       Public. The Oxy website's "Report content" page posts here; a valid
 *       bearer records the submitting account but is not needed. A person
 *       reviews every claim. The claimant gets a confirmation email with the
 *       reference. Limited per network (10 an hour) and per claimant email
 *       (5 a day); over that, 429 with `Retry-After`. A privacy claim by the
 *       affected person is a GDPR erasure request and is answered within 30
 *       days. The body is `contentClaimSubmissionSchema` in `@oxy.so/contracts`.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [kind, contentUrls, description, claimant, statements, signature]
 *             additionalProperties: false
 *             properties:
 *               kind: { type: string, enum: [copyright, trademark, privacy, illegal_content, other] }
 *               contentUrls:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 20
 *                 items: { type: string, format: uri, maxLength: 2048, description: An https URL }
 *               description: { type: string, minLength: 20, maxLength: 5000 }
 *               originalWorkUrl: { type: string, format: uri, maxLength: 2048 }
 *               claimant:
 *                 type: object
 *                 required: [name, email, relationship]
 *                 additionalProperties: false
 *                 properties:
 *                   name: { type: string, minLength: 1, maxLength: 200 }
 *                   email: { type: string, format: email, maxLength: 254 }
 *                   organization: { type: string, maxLength: 200 }
 *                   relationship: { type: string, enum: [rights_holder, authorized_agent, affected_person, other] }
 *               statements:
 *                 type: object
 *                 required: [goodFaith, accurate]
 *                 additionalProperties: false
 *                 properties:
 *                   goodFaith: { type: boolean, enum: [true] }
 *                   accurate: { type: boolean, enum: [true] }
 *               signature: { type: string, minLength: 1, maxLength: 200 }
 *     responses:
 *       201:
 *         description: Received.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [id, reference]
 *               properties:
 *                 id: { type: string }
 *                 reference: { type: string, example: OXY-7K3M-9Q2D }
 *       400:
 *         description: >
 *           The claim has errors: `{ error, code: CONTENT_CLAIM_INVALID, fields }`,
 *           `fields` mapping each body path to a sentence.
 *       429:
 *         description: Too many reports from this network or this email; see `Retry-After`.
 */
router.post(
  '/',
  submitIpLimiter,
  optionalAuthMiddleware,
  validateSubmission,
  submitEmailLimiter,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const created = await submitContentClaim(req.body as ContentClaimSubmission, {
      submittedByUserId: req.user?._id ?? null,
      apiHosts: apiHostsFor(req),
    });
    res.status(201).json(created);
  }),
);

/**
 * @openapi
 * /content-claims/counter-notices:
 *   post:
 *     tags: [Safety]
 *     summary: Dispute a claim that removed your content (counter-notice)
 *     security:
 *       - bearerAuth: []
 *     description: >
 *       The owner of files a content claim took down disputes it (17 U.S.C.
 *       § 512(g)(3)). Name the claim by its `reference` (from the email you
 *       were sent), its `claimId`, or the removed `fileIds`; the notice covers
 *       the named files, or every file of yours the claim blocked. Only files
 *       you own answer: anything else is 404, as if there were no claim. The
 *       claim moves to `counter_noticed` (409 from any state but `actioned` or
 *       `counter_noticed`; 409 `CONTENT_CLAIM_COUNTER_NOTICE_EXISTS` for a
 *       second notice from the same account; 400
 *       `CONTENT_CLAIM_COUNTER_NOTICE_AMBIGUOUS` when the files were removed
 *       after more than one claim and none is named). Staff are alerted, you
 *       get a confirmation, and for a copyright claim the claimant is sent a
 *       copy of the notice, your name and contact details included. The body
 *       is `contentClaimCounterNoticeSchema` in `@oxy.so/contracts`. Limited
 *       per network (10 an hour) and per account (5 a day).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [subscriber, material, explanation, statements, signature]
 *             additionalProperties: false
 *             properties:
 *               reference: { type: string, example: OXY-7K3M-9Q2D }
 *               claimId: { type: string, format: uuid }
 *               fileIds: { type: array, minItems: 1, maxItems: 50, items: { type: string } }
 *               subscriber:
 *                 type: object
 *                 required: [name, address, phone, email]
 *                 additionalProperties: false
 *                 properties:
 *                   name: { type: string, maxLength: 200 }
 *                   address: { type: string, maxLength: 500 }
 *                   phone: { type: string, minLength: 5, maxLength: 40 }
 *                   email: { type: string, format: email, maxLength: 254 }
 *               material:
 *                 type: object
 *                 required: [description, location]
 *                 additionalProperties: false
 *                 properties:
 *                   description: { type: string, minLength: 10, maxLength: 2000 }
 *                   location: { type: string, maxLength: 2048 }
 *               explanation: { type: string, minLength: 20, maxLength: 5000 }
 *               statements:
 *                 type: object
 *                 required: [perjury, jurisdiction, serviceOfProcess, disclosure]
 *                 additionalProperties: false
 *                 properties:
 *                   perjury: { type: boolean, enum: [true] }
 *                   jurisdiction: { type: boolean, enum: [true] }
 *                   serviceOfProcess: { type: boolean, enum: [true] }
 *                   disclosure: { type: boolean, enum: [true] }
 *               signature: { type: string, maxLength: 200 }
 *     responses:
 *       201:
 *         description: Received.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [id, reference, state, fileIds]
 *               properties:
 *                 id: { type: string }
 *                 reference: { type: string }
 *                 state: { type: string, enum: [counter_noticed] }
 *                 fileIds: { type: array, items: { type: string } }
 *       400:
 *         description: >
 *           `{ error, code: CONTENT_CLAIM_COUNTER_NOTICE_INVALID, fields }`, or
 *           `CONTENT_CLAIM_COUNTER_NOTICE_AMBIGUOUS`.
 *       401:
 *         description: Not signed in.
 *       404:
 *         description: No claim removed files of yours by that reference, id or file.
 *       409:
 *         description: The claim cannot be disputed now, or you already did.
 *       429:
 *         description: Too many counter-notices; see `Retry-After`.
 */
router.post(
  '/counter-notices',
  counterNoticeIpLimiter,
  authMiddleware,
  counterNoticeAccountLimiter,
  validateCounterNotice,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const subjectUserId = req.user?._id;
    if (!subjectUserId) throw new UnauthorizedError();
    const operatorUserId = await resolveOperatorId(req);
    const created = await submitCounterNotice(req.body as ContentClaimCounterNotice, {
      subjectUserId,
      operatorUserId: operatorUserId === subjectUserId ? null : operatorUserId,
    });
    res.status(201).json(created);
  }),
);

/** Proofs of suit one network may send per hour. */
export const PROOF_OF_SUIT_PER_IP = 20;

const proofOfSuitLimiter = rateLimit({
  prefix: 'rl:content-claims:proof-of-suit:',
  windowMs: HOUR_MS,
  max: PROOF_OF_SUIT_PER_IP,
  keyGenerator: (req: Request): string => `content-claims:proof-of-suit:ip:${hashedIpKey(req)}`,
});

/** As the submission's per-email budget, for a notice that may have no email at all. */
const dmcaEmailLimiter = rateLimit({
  prefix: 'rl:content-claims:dmca-notice:email:',
  windowMs: DAY_MS,
  max: SUBMIT_PER_EMAIL,
  message: RATE_LIMITED_MESSAGE,
  keyGenerator: (req: Request): string => {
    const email = (req.body as DmcaNotice).claimant?.email?.trim().toLowerCase();
    return email
      ? `content-claims:dmca-notice:email:${serverHmacHex(SERVER_KEY_LABELS.contentClaimRateLimit, email)}`
      : `content-claims:dmca-notice:ip:${hashedIpKey(req)}`;
  },
});

/**
 * A copyright notice from a client that may have left elements out. It is checked at once
 * against 17 U.S.C. § 512(c)(3)(A): complete, the content is removed immediately with no
 * person reviewing it; incomplete, the reply lists exactly what is missing. Both answer 200
 * with `outcome`.
 *
 * @openapi
 * /content-claims/dmca-notices:
 *   post:
 *     tags: [Safety]
 *     summary: Send a copyright notice (checked and acted on automatically)
 *     description: >
 *       The body is `dmcaNoticeSchema` in `@oxy.so/contracts`: every element is optional, so a
 *       notice that lacks one gets the list of what is missing (`missing`, codes from
 *       `DMCA_NOTICE_ELEMENTS`) instead of a bare 400, and an email saying so when it carries an
 *       address. A complete notice is acted on immediately.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object }
 *     responses:
 *       200:
 *         description: Acted on, or incomplete.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [reference, outcome, missing]
 *               properties:
 *                 reference: { type: string, example: OXY-7K3M-9Q2D }
 *                 outcome: { type: string, enum: [actioned, incomplete] }
 *                 missing: { type: array, items: { type: string } }
 *       400:
 *         description: The body is not a notice.
 *       429:
 *         description: Too many notices from this network or this email.
 */
router.post(
  '/dmca-notices',
  submitIpLimiter,
  optionalAuthMiddleware,
  validate({ body: dmcaNoticeSchema }),
  dmcaEmailLimiter,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const body = req.body as DmcaNotice;
    const result = await intakeClaim(
      {
        kind: 'copyright',
        contentUrls: (body.contentUrls ?? []).filter((url) => url.length > 0),
        description: body.description ?? '',
        originalWorkUrl: body.originalWorkUrl ?? null,
        claimant: {
          name: body.claimant?.name ?? '',
          email: body.claimant?.email ?? '',
          organization: body.claimant?.organization ?? null,
          relationship: body.claimant?.relationship ?? 'other',
        },
        goodFaith: body.statements?.goodFaith === true,
        accurate: body.statements?.accurate === true,
        authorizedUnderPerjury: body.statements?.authorizedUnderPerjury === true,
        signature: body.signature ?? '',
      },
      { submittedByUserId: req.user?._id ?? null, apiHosts: apiHostsFor(req) },
    );
    res.set('Cache-Control', 'no-store');
    res.json({
      reference: result.reference,
      outcome: result.missing.length > 0 ? 'incomplete' : 'actioned',
      missing: result.missing,
    });
  }),
);

/**
 * The claimant's notice that they filed a court action against the person who sent a
 * counter-notice (17 U.S.C. § 512(g)(2)(C)): the content stays removed instead of coming back
 * on the tenth business day. Authenticated by the token in the claimant's copy of the notice.
 *
 * @openapi
 * /content-claims/proof-of-suit:
 *   post:
 *     tags: [Safety]
 *     summary: Tell us you filed a court action (keeps the content removed)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { type: object }
 *     responses:
 *       200:
 *         description: Recorded; the content stays removed.
 *       400:
 *         description: Not a valid proof (`PROOF_OF_SUIT_INVALID`).
 *       409:
 *         description: The content was already restored (`PROOF_OF_SUIT_TOO_LATE`).
 */
router.post(
  '/proof-of-suit',
  proofOfSuitLimiter,
  validate({ body: proofOfSuitSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const recorded = await submitProofOfSuit(req.body as ProofOfSuit);
    res.set('Cache-Control', 'no-store');
    res.json(recorded);
  }),
);

/** Referrals a service's network may send per minute: a busy report queue, not a flood. */
export const REFERRALS_PER_MINUTE = 120;

const referralLimiter = rateLimit({
  prefix: 'rl:content-claims:referrals:',
  windowMs: 60 * 1000,
  max: REFERRALS_PER_MINUTE,
});

/**
 * An Oxy service refers content it hosts to the claim review (ADR 0043 D14).
 *
 * The referring application is the verified workload's, never a body field.
 * Idempotent: the same reason and targets from the same application answer
 * with the open claim they already have.
 * @response 200 contentReferralResponseSchema The claim's id and reference.
 * @response 400 Error The referral is malformed or names a file Oxy does not hold.
 * @response 403 Error The caller is not a first-party workload.
 */
router.post(
  '/referrals',
  referralLimiter,
  serviceAuthMiddleware,
  validate({ body: contentReferralSchema }),
  asyncHandler(async (req: ServiceAuthRequest, res: Response) => {
    const principal = req.serviceApp;
    if (principal?.authority !== 'first_party' || !principal.appId)
      throw new ForbiddenError('A first-party workload is required.');
    res.set('Cache-Control', 'no-store');
    res.json(
      contentReferralResponseSchema.parse(
        await submitContentReferral(req.body as ContentReferral, {
          applicationId: principal.appId,
        }),
      ),
    );
  }),
);

/**
 * Whether the signed-in account may review claims — the console asks before it
 * shows the queue. Answers `{ canReview }` to anyone signed in; never a 403.
 */
router.get(
  '/access',
  authMiddleware,
  staffLimiter,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const userId = req.user?._id;
    if (!userId) throw new UnauthorizedError();
    res.json({ canReview: await hasStaffCapability(userId, 'content:claims') });
  }),
);

/**
 * Streams a claimed file to the reviewer a preview token was minted for —
 * whatever the file's status (blocked, trashed, private, or deleted with its
 * bytes held as evidence). Never cached, never interpreted by the browser as
 * anything but the file.
 */
router.get(
  '/:id/targets/:targetId/content',
  validate({ params: contentClaimTargetParamsSchema, query: contentClaimPreviewQuerySchema }),
  asyncHandler(async (req, res) => {
    const { id, targetId } = req.params as { id: string; targetId: string };
    const token = String((req.query as Record<string, unknown>)[CLAIM_PREVIEW_TOKEN_PARAM] ?? '');
    const granted = verifyClaimPreviewToken(token, { claimId: id, targetId });
    if (!granted) throw new ForbiddenError('This preview link is not valid or has expired');
    // Still a reviewer: a revoked capability ends a preview within its link's life.
    if (!(await hasStaffCapability(granted.userId, 'content:claims'))) {
      throw new ForbiddenError('This preview link is not valid or has expired');
    }
    const target = await findClaimTarget(id, targetId);
    if (!target || target.fileId !== granted.fileId) throw new NotFoundError('No such file');
    const file = await findFileById(granted.fileId);
    if (!file) throw new NotFoundError('No such file');
    let object: Awaited<ReturnType<typeof s3Service.getObjectStreamRange>>;
    try {
      object = await s3Service.getObjectStreamRange(file.storageKey);
    } catch (error) {
      logger.warn('[ContentClaims] Preview object unavailable', {
        claimId: id,
        fileId: file.id,
        error: error instanceof Error ? error.message : String(error),
      });
      throw new NotFoundError('The bytes of this file are no longer stored');
    }
    res.setHeader('Content-Type', file.mime);
    if (object.contentLength !== undefined)
      res.setHeader('Content-Length', String(object.contentLength));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.status(200);
    (object.body as NodeJS.ReadableStream).pipe(res);
  }),
);

// Everything below is the staff review.
router.use(authMiddleware, staffLimiter, requireClaimsCapability);

/**
 * The queue. `state` and `kind` filter (comma-separated); `deadline`
 * (`overdue`, `due_soon`, `any`) lists only open erasure requests, soonest due
 * first. Otherwise newest first. Paged by the opaque `cursor`.
 */
router.get(
  '/',
  validate({ query: contentClaimListQuerySchema }),
  asyncHandler(async (req, res) => {
    const query = req.query as unknown as ContentClaimListQuery;
    res.json(
      await listContentClaims({
        states: query.state,
        kinds: query.kind,
        referralReasons: query.referral,
        deadline: query.deadline,
        limit: query.limit,
        cursor: query.cursor,
      }),
    );
  }),
);

/** One claim in full: the claimant's statement, every target, the audit trail. */
router.get(
  '/:id',
  validate({ params: contentClaimIdParamsSchema }),
  asyncHandler(async (req, res) => {
    res.json(await getContentClaim(req.params.id));
  }),
);

function actor(req: AuthRequest): string {
  const userId = req.user?._id;
  if (!userId) throw new UnauthorizedError();
  return userId;
}

/** `received → reviewing`. */
router.post(
  '/:id/review',
  validate({ params: contentClaimIdParamsSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    await startContentClaimReview(req.params.id, { actorUserId: actor(req) });
    res.json(await getContentClaim(req.params.id));
  }),
);

/** Attach files by id (what a page URL shows). */
router.post(
  '/:id/targets',
  validate({ params: contentClaimIdParamsSchema, body: contentClaimAttachTargetsSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const body = req.body as { fileIds: string[]; url?: string };
    const result = await attachClaimTargets(req.params.id, {
      actorUserId: actor(req),
      fileIds: body.fileIds,
      url: body.url ?? null,
    });
    res.json({ ...result, claim: await getContentClaim(req.params.id) });
  }),
);

/** A short-lived link to preview one target's file. */
router.post(
  '/:id/targets/:targetId/preview',
  validate({ params: contentClaimTargetParamsSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id, targetId } = req.params as { id: string; targetId: string };
    const target = await findClaimTarget(id, targetId);
    if (!target?.fileId) throw new NotFoundError('This target names no file');
    const { token, expiresAt } = signClaimPreviewToken({
      claimId: id,
      targetId,
      fileId: target.fileId,
      userId: actor(req),
    });
    const url = new URL(
      `${req.protocol}://${req.get('host') ?? ''}${req.baseUrl}/${encodeURIComponent(id)}/targets/${encodeURIComponent(targetId)}/content`,
    );
    url.searchParams.set(CLAIM_PREVIEW_TOKEN_PARAM, token);
    res.json({ url: url.toString(), expiresAt: expiresAt.toISOString() });
  }),
);

/** Block targets (all unblocked file targets when `targetIds` is absent). */
router.post(
  '/:id/block',
  validate({ params: contentClaimIdParamsSchema, body: contentClaimBlockSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const body = req.body as { targetIds?: string[]; note?: string };
    const result = await blockClaimTargets(req.params.id, {
      actorUserId: actor(req),
      targetIds: body.targetIds,
      note: body.note,
    });
    res.json({ ...result, claim: await getContentClaim(req.params.id) });
  }),
);

/** `received | reviewing → rejected`; the reason is sent to the claimant. */
router.post(
  '/:id/reject',
  validate({ params: contentClaimIdParamsSchema, body: contentClaimRejectSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    await rejectContentClaim(req.params.id, {
      actorUserId: actor(req),
      reason: (req.body as { reason: string }).reason,
    });
    res.json(await getContentClaim(req.params.id));
  }),
);

/** `actioned → counter_noticed`; the note (staff's summary) is sent to the claimant. */
router.post(
  '/:id/counter-notice',
  validate({ params: contentClaimIdParamsSchema, body: contentClaimRequiredNoteSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    await recordCounterNotice(req.params.id, {
      actorUserId: actor(req),
      note: (req.body as { note: string }).note,
    });
    res.json(await getContentClaim(req.params.id));
  }),
);

/** `counter_noticed → reinstated`: this claim's blocks are lifted. */
router.post(
  '/:id/reinstate',
  validate({ params: contentClaimIdParamsSchema, body: contentClaimOptionalNoteSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const result = await reinstateContentClaim(req.params.id, {
      actorUserId: actor(req),
      note: (req.body as { note?: string }).note,
    });
    res.json({ ...result, claim: await getContentClaim(req.params.id) });
  }),
);

/** `counter_noticed → upheld`: the blocks stand. */
router.post(
  '/:id/uphold',
  validate({ params: contentClaimIdParamsSchema, body: contentClaimOptionalNoteSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    await upholdContentClaim(req.params.id, {
      actorUserId: actor(req),
      note: (req.body as { note?: string }).note,
    });
    res.json(await getContentClaim(req.params.id));
  }),
);

/** A note on the audit trail. */
router.post(
  '/:id/notes',
  validate({ params: contentClaimIdParamsSchema, body: contentClaimRequiredNoteSchema }),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    await addContentClaimNote(req.params.id, {
      actorUserId: actor(req),
      note: (req.body as { note: string }).note,
    });
    res.json(await getContentClaim(req.params.id));
  }),
);

export default router;

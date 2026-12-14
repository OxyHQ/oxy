/**
 * The statement of reasons (DSA art. 17) a content claim's block produces for
 * the owner of the blocked files.
 *
 * A claim's block is Oxy removing content because someone said it infringes or
 * is illegal; art. 17 says the owner is told what, why, how it was decided and
 * how to contest. The owner's contest is the counter-notice form
 * (`counterNoticeUrl`), whatever the claim's kind. The words come from
 * `legalModeration/statementText.ts`; this module only says WHAT the statement
 * states for each kind of claim.
 */

import crypto from 'node:crypto';
import type { ContentClaimKind, StatementOfReasonsCreate } from '@oxy.so/contracts';
import { STATEMENT_LIMITS } from '@oxy.so/contracts';
import { truncate } from '../legalModeration/statementText';

/** What a claim's kind makes the ground of a removal. */
export function groundForClaimKind(kind: ContentClaimKind): StatementOfReasonsCreate['ground'] {
  switch (kind) {
    case 'copyright':
      return {
        kind: 'illegal_content',
        code: 'copyright.dmca_512c',
        legal:
          'Copyright infringement: notice and takedown under 17 U.S.C. § 512(c) and the equivalent copyright law of the member states.',
      };
    case 'trademark':
      return {
        kind: 'illegal_content',
        code: 'trademark.claim',
        legal: 'Trademark infringement under the applicable trademark law.',
      };
    case 'privacy':
      return {
        kind: 'illegal_content',
        code: 'privacy.claim',
        legal:
          'Unlawful processing of personal data, art. 17 of the General Data Protection Regulation.',
      };
    case 'illegal_content':
      return {
        kind: 'illegal_content',
        code: 'illegal_content.claim',
        legal: 'Content that is illegal under the applicable law.',
      };
    case 'other':
      return {
        kind: 'terms_violation',
        code: 'terms.claim',
        terms: 'The Oxy Terms of Service, Acceptable Use: https://oxy.so/terms',
      };
  }
}

const CLAIM_KIND_WORDS: Record<ContentClaimKind, string> = {
  copyright: 'a copyright claim',
  trademark: 'a trademark claim',
  privacy: 'a privacy and personal data report',
  illegal_content: 'a report of illegal content',
  other: 'a content report',
};

/**
 * The statement for ONE owner whose files `fileIds` a claim's staff-reviewed
 * block removed. The idempotency key includes the files, so a second block of
 * the same claim that reaches new files is a new statement and a retry of the
 * same block is the same one.
 */
export function claimBlockStatement(input: {
  claimId: string;
  claimReference: string;
  claimKind: ContentClaimKind;
  ownerId: string;
  files: readonly { id: string; originalName: string | null }[];
  reviewedByStaff: boolean;
  now: Date;
}): StatementOfReasonsCreate {
  const fileIds = input.files.map((file) => file.id).sort();
  const digest = crypto.createHash('sha256').update(fileIds.join(',')).digest('hex').slice(0, 16);
  const names = input.files.map((file) => file.originalName || `File ${file.id}`);
  const listed = names.slice(0, 5).join(', ');
  const summary = truncate(
    names.length > 5 ? `${listed} and ${names.length - 5} more files` : listed,
    STATEMENT_LIMITS.maxSummary,
  );
  return {
    idempotencyKey: `content-claim:${input.claimId}:block:${input.ownerId}:${digest}`,
    subjectUserId: input.ownerId,
    restrictionType: 'content_removed',
    trigger: 'content_claim',
    decisionBasis: input.reviewedByStaff ? 'staff' : 'automated',
    detectionAutomated: false,
    decisionAutomated: !input.reviewedByStaff,
    ground: groundForClaimKind(input.claimKind),
    facts: truncate(
      `Oxy received ${CLAIM_KIND_WORDS[input.claimKind]} (reference ${input.claimReference}) about these files. ${
        input.reviewedByStaff
          ? 'A person at Oxy reviewed it and removed the files from every Oxy service.'
          : 'The claim met the formal requirements, so the files were removed from every Oxy service automatically, without a person reviewing them.'
      } The files stay in your account, where you can delete them, and they cannot be uploaded again by anyone while the removal stands.`,
      STATEMENT_LIMITS.maxFacts,
    ),
    content: {
      entityType: 'file',
      entityId: fileIds[0] ?? input.claimId,
      fileIds: fileIds.slice(0, STATEMENT_LIMITS.maxFileIds),
      summary,
    },
    territorialScope: null,
    expiresAt: null,
    contest: { kind: 'counter_notice', handler: 'oxy' },
    sourceType: 'content_claim',
    sourceId: input.claimId,
    language: 'en',
  } as StatementOfReasonsCreate;
}

/**
 * The statement for the author of a PAGE of an application (a Mention post) a claim's
 * `restrict` directive took down, written when the application acknowledged the directive
 * and named them. `fileIds` are the Oxy files the page showed, now blocked too.
 */
export function claimPageStatement(input: {
  claimId: string;
  claimReference: string;
  claimKind: ContentClaimKind;
  authorId: string;
  applicationName: string;
  entityType: string;
  entityId: string;
  fileIds: readonly string[];
  reviewedByStaff: boolean;
}): StatementOfReasonsCreate {
  const base = claimBlockStatement({
    claimId: input.claimId,
    claimReference: input.claimReference,
    claimKind: input.claimKind,
    ownerId: input.authorId,
    files: input.fileIds.map((id) => ({ id, originalName: null })),
    reviewedByStaff: input.reviewedByStaff,
    now: new Date(0),
  });
  return {
    ...base,
    idempotencyKey:
      `content-claim:${input.claimId}:page:${input.entityType}:${input.entityId}`.slice(0, 200),
    facts: truncate(
      `Oxy received ${CLAIM_KIND_WORDS[input.claimKind]} (reference ${input.claimReference}) about your ${input.entityType} on ${input.applicationName}. ${
        input.reviewedByStaff
          ? 'A person at Oxy reviewed it and the item was removed.'
          : 'The claim met the formal requirements, so the item was removed automatically, without a person reviewing it.'
      } It stays in your account, where you can delete it.`,
      STATEMENT_LIMITS.maxFacts,
    ),
    content: {
      entityType: input.entityType,
      entityId: input.entityId,
      fileIds: [...input.fileIds].slice(0, STATEMENT_LIMITS.maxFileIds),
      summary: truncate(
        `Your ${input.entityType} on ${input.applicationName}`,
        STATEMENT_LIMITS.maxSummary,
      ),
    },
  } as StatementOfReasonsCreate;
}

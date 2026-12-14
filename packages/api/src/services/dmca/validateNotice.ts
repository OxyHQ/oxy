/**
 * The automatic completeness check of a copyright notice (17 U.S.C. §
 * 512(c)(3)(A)): no person looks at it. A notice that passes is acted on at once;
 * one that does not gets a reply listing exactly what it lacks.
 *
 * The checks are deliberately about FORM — are the required elements present and
 * internally consistent — never about whether the claim is right. Whether the
 * work is the claimant's is the claimant's statement under penalty of perjury,
 * and the owner's remedy is the counter-notice (docs/moderation/legal-flows-design.md §3).
 */

import { DMCA_NOTICE_ELEMENTS, type DmcaNoticeElementCode } from '@oxy.so/contracts';

/** What the validator reads of a notice. Every field may be absent. */
export interface NoticeToValidate {
  signature?: string | null;
  claimantName?: string | null;
  claimantEmail?: string | null;
  relationship?: string | null;
  description?: string | null;
  originalWorkUrl?: string | null;
  goodFaith?: boolean | null;
  accurate?: boolean | null;
  authorizedUnderPerjury?: boolean | null;
  /** How many of the notice's URLs Oxy can locate (an Oxy file or a first-party page). */
  locatableUrls: number;
  /** Whether every file the notice resolves to was already restored after a counter-notice. */
  allRestoredAfterCounterNotice: boolean;
}

export const MIN_WORK_DESCRIPTION = 20;
export const MIN_SIGNATURE = 2;

/** Lowercase, no diacritics, single spaces: how two spellings of a name are compared. */
export function normalizeName(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Whether a signature is the claimant's: one spelling's words are all in the other. */
export function signatureMatchesName(signature: string, name: string): boolean {
  const s = normalizeName(signature);
  const n = normalizeName(name);
  if (s.length < MIN_SIGNATURE || n.length < MIN_SIGNATURE) return false;
  // Every word of the shorter spelling appears in the longer one: "Grace M. Hopper" signs for "Grace Hopper".
  const a = new Set(s.split(' '));
  const b = new Set(n.split(' '));
  const [short, long] = a.size <= b.size ? [a, b] : [b, a];
  return [...short].every((word) => long.has(word));
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The codes of the elements the notice lacks, in the statute's order. Empty: the
 * notice is complete.
 */
export function validateCopyrightNotice(notice: NoticeToValidate): DmcaNoticeElementCode[] {
  const missing = new Set<DmcaNoticeElementCode>();
  const name = notice.claimantName?.trim() ?? '';
  const signature = notice.signature?.trim() ?? '';

  if (signature.length < MIN_SIGNATURE || !signatureMatchesName(signature, name)) {
    missing.add('signature');
  }
  const described = (notice.description?.trim().length ?? 0) >= MIN_WORK_DESCRIPTION;
  const linked = notice.originalWorkUrl ? isHttpsUrl(notice.originalWorkUrl.trim()) : false;
  if (!described && !linked) missing.add('work_identification');
  if (notice.locatableUrls < 1) missing.add('material_identification');
  if (name.length === 0 || !EMAIL.test(notice.claimantEmail?.trim() ?? '')) {
    missing.add('contact_information');
  }
  if (notice.goodFaith !== true) missing.add('good_faith_statement');
  if (notice.accurate !== true) missing.add('accuracy_statement');
  // Authority under penalty of perjury: its own statement, or the accuracy statement of a rights holder / agent.
  const rightsRelationship =
    notice.relationship === 'rights_holder' || notice.relationship === 'authorized_agent';
  if (!rightsRelationship || (notice.authorizedUnderPerjury !== true && notice.accurate !== true)) {
    missing.add('authority_statement');
  }
  if (notice.allRestoredAfterCounterNotice) missing.add('prior_counter_notice');

  return DMCA_NOTICE_ELEMENTS.map((element) => element.code).filter((code) => missing.has(code));
}

/** The lines of the reply to a claimant whose notice was incomplete. */
export function missingElementLines(codes: readonly DmcaNoticeElementCode[]): string[] {
  return DMCA_NOTICE_ELEMENTS.filter((element) => codes.includes(element.code)).map(
    (element) => `- (${element.section}) ${element.text}`,
  );
}

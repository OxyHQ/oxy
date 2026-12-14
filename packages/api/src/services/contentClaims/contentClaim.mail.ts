/**
 * The emails a content claim sends (ADR 0043 D10): to the claimant, about
 * their report, and to the accounts whose files a block reached.
 *
 * Plain text and the minimal HTML part every Oxy system email has
 * (`accountEmail.mail.ts`), from `noreply@`. Nothing here names the other
 * party: the owner is never told who complained, and the claimant is never
 * told whose content it was — staff summarize a counter-notice in their own
 * words. Replies about a claim go to {@link LEGAL_CONTACT}, quoting the
 * reference; an owner disputes a removal on the website's counter-notice page
 * ({@link counterNoticeUrl}), which carries the reference in its link.
 */

import { COUNTER_NOTICE_STATEMENTS, type ContentClaimKind } from '@oxy.so/contracts';
import type { ContentClaimNotificationKind } from '../../db/schema';
import { escapeHtml, htmlPage } from '../accountEmail.mail';

/** Where a claimant or an owner writes about a claim. */
export const LEGAL_CONTACT = 'legal@oxy.so';

/**
 * The website's counter-notice form (OxyHQ/website#176). It reads `reference`
 * from the query and fills it in; a signed-in owner sends the notice from
 * there (`POST /content-claims/counter-notices`).
 */
export const COUNTER_NOTICE_PAGE_URL = 'https://oxy.so/transparency/legal/counter-notice/';

/** The counter-notice form with the claim's reference filled in. */
export function counterNoticeUrl(reference: string): string {
  return `${COUNTER_NOTICE_PAGE_URL}?reference=${encodeURIComponent(reference)}`;
}

/** File names an owner email lists before "and N more". */
export const MAX_LISTED_FILES = 20;

export interface ContentClaimMail {
  subject: string;
  text: string;
  html: string;
}

export interface ContentClaimMailContext {
  reference: string;
  claimKind: ContentClaimKind;
  /** The claimant's name (claimant emails) or the account's handle (owner emails). */
  greetingName: string | null;
  /** What staff wrote, for the kinds that carry it. */
  note: string | null;
  /** The owner's files the email is about (owner emails). */
  fileNames: string[];
  /** URLs the report named (the confirmation). */
  targetCount: number;
  /**
   * An owner's counter-notice, opened, for the claimant's copy — only for a
   * copyright claim, where the law requires the copy (17 U.S.C. § 512(g)(2)(B)).
   */
  counterNotice?: {
    name: string;
    address: string;
    phone: string;
    email: string;
    materialDescription: string;
    materialLocation: string;
    explanation: string;
    signature: string;
    sentAt: string;
  } | null;
  /** How many files a counter-notice covers (the staff alert). */
  fileCount?: number;
  /** The claim is handled by the system alone (an automated copyright notice): no person reviews it. */
  automated?: boolean;
  /** A scheduled counter-notice: the statutory date its content is restored (ISO). */
  reinstateAt?: string | null;
  /** The claimant's proof-of-suit form for the notice. */
  proofOfSuitUrl?: string | null;
}

const CLAIM_KIND_TEXT: Record<ContentClaimKind, string> = {
  copyright: 'a copyright claim',
  trademark: 'a trademark claim',
  privacy: 'a privacy and personal data report',
  illegal_content: 'a report of illegal content',
  other: 'a content report',
};

function fileList(names: readonly string[]): string[] {
  const shown = names.slice(0, MAX_LISTED_FILES).map((name) => `- ${name}`);
  if (names.length > MAX_LISTED_FILES) shown.push(`- and ${names.length - MAX_LISTED_FILES} more`);
  return shown;
}

function write(
  subject: string,
  paragraphs: string[],
  links: readonly string[] = [],
): ContentClaimMail {
  // A list is one block of lines in the text part and one paragraph per line in HTML.
  let html = htmlPage(paragraphs.flatMap((paragraph) => paragraph.split('\n')));
  // A URL this module built is a link in the HTML part (the text part shows it bare).
  for (const url of links) {
    const escaped = escapeHtml(url);
    html = html.replaceAll(escaped, `<a href="${escaped}">${escaped}</a>`);
  }
  return { subject, text: paragraphs.join('\n\n'), html };
}

/** Render one email. */
export function renderContentClaimMail(
  kind: ContentClaimNotificationKind,
  context: ContentClaimMailContext,
): ContentClaimMail {
  const greeting = context.greetingName ? `Hi ${context.greetingName},` : 'Hi,';
  const quote = `Quote the reference ${context.reference} if you write to us at ${LEGAL_CONTACT}.`;
  const what = CLAIM_KIND_TEXT[context.claimKind];

  switch (kind) {
    case 'claim_received':
      if (context.automated) {
        return write(`We received your notice ${context.reference}`, [
          greeting,
          `We received your copyright notice (${context.targetCount} ${context.targetCount === 1 ? 'link' : 'links'}). Your reference is ${context.reference}.`,
          'It is checked automatically against what the law requires (17 U.S.C. § 512(c)(3)). If it has everything, the content is removed at once and we email you; if it lacks something we email you what.',
          quote,
        ]);
      }
      return write(`We received your report ${context.reference}`, [
        greeting,
        `We received your report (${what}, ${context.targetCount} ${context.targetCount === 1 ? 'link' : 'links'}). Your reference is ${context.reference}.`,
        'A person on our team will review it and email you at this address when we have decided.',
        quote,
      ]);
    case 'claim_actioned':
      if (context.automated) {
        return write(`We acted on your notice ${context.reference}`, [
          greeting,
          'Your notice has everything the law requires, so the content it names was removed from Oxy immediately. No person reviewed it. It is no longer shown on any Oxy service, and it cannot be uploaded again.',
          'The person who posted it has been told and may send a counter-notice. If they do, we send you a copy at once. Unless you tell us within 10 business days that you have filed a court action, we restore the content (17 U.S.C. § 512(g)(2)(C)).',
          quote,
        ]);
      }
      return write(`We acted on your report ${context.reference}`, [
        greeting,
        'We reviewed your report and removed the content it names from Oxy. It is no longer shown on any Oxy service, and it cannot be uploaded again.',
        'The person or service that posted it has been told and may respond. If they do, we will let you know.',
        quote,
      ]);
    case 'claim_rejected':
      return write(`Your report ${context.reference}`, [
        greeting,
        'We reviewed your report and did not remove the content.',
        `Why: ${context.note ?? 'the report did not show that the content should be removed.'}`,
        `If you have more information, write to us at ${LEGAL_CONTACT} quoting the reference ${context.reference}.`,
      ]);
    case 'claim_counter_noticed':
      return write(`A response to your report ${context.reference}`, [
        greeting,
        'The person or service that posted the content you reported disputes your report.',
        `What they told us: ${context.note ?? ''}`.trim(),
        `We will review their response. If you have started legal proceedings about this content, tell us at ${LEGAL_CONTACT} quoting the reference ${context.reference}.`,
      ]);
    case 'claim_reinstated':
      return write(`Update on your report ${context.reference}`, [
        greeting,
        'After reviewing the response to your report, we have restored the content.',
        ...(context.note ? [`Why: ${context.note}`] : []),
        quote,
      ]);
    case 'claim_upheld':
      return write(`Update on your report ${context.reference}`, [
        greeting,
        'After reviewing the response to your report, the content stays removed.',
        quote,
      ]);
    case 'content_blocked': {
      const form = counterNoticeUrl(context.reference);
      return write(
        'Some of your content on Oxy was removed',
        [
          greeting,
          `We removed the following from Oxy after ${what} (reference ${context.reference}):`,
          fileList(context.fileNames).join('\n'),
          'It is no longer shown on any Oxy service and cannot be uploaded again. It stays in your account, where you can delete it.',
          `If you believe this is a mistake, you can send a counter-notice explaining why the content should be restored: ${form}`,
          `Sign in with the account that posted the content; the reference is filled in for you. If the form does not work for you, write to ${LEGAL_CONTACT} quoting the reference ${context.reference}.`,
        ],
        [form],
      );
    }
    case 'content_reinstated':
      return write('Your content on Oxy is back', [
        greeting,
        `After reviewing your response to ${what} (reference ${context.reference}), we restored the following:`,
        fileList(context.fileNames).join('\n'),
        'It is shown again wherever you used it.',
      ]);
    case 'content_upheld':
      return write('A decision on your counter-notice', [
        greeting,
        `After reviewing your response to ${what} (reference ${context.reference}), the content stays removed.`,
        quote,
      ]);
    case 'claim_counter_notice_copy': {
      const notice = context.counterNotice;
      if (!notice) {
        // Not a copyright claim: the owner's identity is not the claimant's to have.
        return write(`A response to your report ${context.reference}`, [
          greeting,
          'The person who posted the content you reported disputes your report and has asked us to restore it.',
          `We will review their response and tell you what we decide. ${quote}`,
        ]);
      }
      return write(
        `Counter-notice to your report ${context.reference}`,
        [
          greeting,
          'The person who posted the content you reported sent us the counter-notice below. The law requires us to send you a copy (17 U.S.C. § 512(g)(2)(B)).',
          [
            `Name: ${notice.name}`,
            `Address: ${notice.address}`,
            `Telephone: ${notice.phone}`,
            `Email: ${notice.email}`,
            `Material removed: ${notice.materialDescription}`,
            `Where it appeared: ${notice.materialLocation}`,
            `Their explanation: ${notice.explanation}`,
            `Statement: ${COUNTER_NOTICE_STATEMENTS.perjury}`,
            `Consent: ${COUNTER_NOTICE_STATEMENTS.jurisdiction}`,
            `Service of process: ${COUNTER_NOTICE_STATEMENTS.serviceOfProcess}`,
            `Signed: ${notice.signature}, ${notice.sentAt}`,
          ].join('\n'),
          context.reinstateAt && context.proofOfSuitUrl
            ? `Unless you tell us first that you have filed an action seeking a court order to restrain the person from engaging in the infringing activity, the material is restored automatically on ${context.reinstateAt.slice(0, 10)} (10 business days after we received this counter-notice; 17 U.S.C. § 512(g)(2)(C)). To tell us, use this link — it is for you alone, do not share it: ${context.proofOfSuitUrl}`
            : `We may restore the material no less than 10 and no more than 14 business days after we received this counter-notice, unless you first tell us at ${LEGAL_CONTACT}, quoting the reference ${context.reference}, that you have filed an action seeking a court order to restrain the person from engaging in the infringing activity.`,
        ],
        context.proofOfSuitUrl ? [context.proofOfSuitUrl] : [],
      );
    }
    case 'counter_notice_received':
      return write(`We received your counter-notice (${context.reference})`, [
        greeting,
        `We received your counter-notice to ${what} (reference ${context.reference}) about:`,
        fileList(context.fileNames).join('\n'),
        context.reinstateAt
          ? `Nobody at Oxy reviews it. We sent a copy to the person who made the claim, as the law requires. If they do not tell us by then that they have gone to court, your content is restored on ${context.reinstateAt.slice(0, 10)} (10 business days after we received it). A jury of reviewers also looks at your dispute and we will tell you what it finds; that does not change the date.`
          : 'A person on our team will review it. For a copyright claim, we send a copy to the person who made the claim, as the law requires; if they do not tell us within 10 business days that they have gone to court, we may restore the content.',
        quote,
      ]);
    case 'referral_staff':
      return write(`Content referred for review: ${context.reference}`, [
        `An Oxy service referred content for review (${what}, reference ${context.reference}): ${context.fileCount ?? 0} ${context.fileCount === 1 ? 'file' : 'files'}, ${context.targetCount} ${context.targetCount === 1 ? 'target' : 'targets'} in all.`,
        'Review it on the claim in the console (Staff → Content claims). Nothing is blocked until a person acts on it.',
      ]);
    case 'counter_notice_staff':
      return write(`Counter-notice received: ${context.reference}`, [
        `The owner of content removed after ${what} (reference ${context.reference}) sent a counter-notice covering ${context.fileCount ?? 0} ${context.fileCount === 1 ? 'file' : 'files'}.`,
        'Review it on the claim in the console (Staff → Content claims). The claimant has been sent their copy.',
      ]);
  }
}

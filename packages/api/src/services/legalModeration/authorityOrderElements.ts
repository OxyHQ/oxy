/**
 * What an authority order must state, and what the sender is told is missing
 * (DSA art. 9(2) and art. 10(2); docs/moderation/legal-flows-design.md §2.5).
 *
 * An order that lacks an element is NOT applied and NOT refused: it is held (`needs_information`), the
 * sender is told exactly what is missing by an automatic reply, and it resumes when the elements
 * arrive (`POST /authority-orders/:id/supplement`). This module is the pure check.
 */

import {
  AUTHORITY_ORDER_ELEMENTS,
  type AuthorityOrderElementCode,
  type AuthorityOrderKind,
} from '@oxy.so/contracts';

/** What the check reads of an order as it stands. */
export interface OrderContent {
  kind: AuthorityOrderKind;
  legalBasis: string | null;
  reasons: string | null;
  territorialScope: readonly string[] | null;
  redress: string | null;
  /** Art. 9: how many links the order names and how many of them Oxy can locate. */
  targetsNamed: number;
  targetsLocatable: number;
  /** Art. 10: the recipient was named (by handle or id) and matches an Oxy account. */
  recipientNamed: boolean;
  recipientFound: boolean;
  informationRequested: string | null;
}

const blank = (value: string | null): boolean => value === null || value.trim().length === 0;

/** The elements the order lacks, in the order the statute lists them. */
export function missingOrderElements(content: OrderContent): AuthorityOrderElementCode[] {
  const missing = new Set<AuthorityOrderElementCode>();
  if (blank(content.legalBasis)) missing.add('legal_basis');
  if (blank(content.reasons)) missing.add('statement_of_reasons');
  if (content.kind === 'illegal_content') {
    if (!content.territorialScope || content.territorialScope.length === 0) {
      missing.add('territorial_scope');
    }
    // Unambiguous identification: at least one link, and one Oxy can find.
    if (content.targetsNamed === 0 || content.targetsLocatable === 0) {
      missing.add('content_identification');
    }
    if (blank(content.redress)) missing.add('redress_information');
  } else {
    if (blank(content.informationRequested)) missing.add('information_sought');
    if (!content.recipientNamed || !content.recipientFound) missing.add('recipient_identification');
  }
  return AUTHORITY_ORDER_ELEMENTS.map((element) => element.code).filter((code) =>
    missing.has(code),
  );
}

/** The lines of the reply to a sender whose order lacks elements. */
export function missingElementLines(codes: readonly string[]): string[] {
  return AUTHORITY_ORDER_ELEMENTS.filter((element) => codes.includes(element.code)).map(
    (element) => `- ${element.text}`,
  );
}

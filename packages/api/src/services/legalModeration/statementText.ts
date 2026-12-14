/**
 * The words of a statement of reasons: the in-app notification (a title and a
 * message that fit `notifications`' CHECKs) and the email.
 *
 * Deterministic English, built only from the statement's own structured
 * fields, so the text a person was sent can be re-derived from the record. An
 * application that wants another language localises from the structured view.
 */

import {
  OXY_SYSTEM_NOTIFICATION_MESSAGE_MAX,
  OXY_SYSTEM_NOTIFICATION_TITLE_MAX,
  type StatementContestOutcome,
  type StatementDecisionBasis,
  type StatementRedressView,
  type StatementRestrictionType,
} from '@oxy.so/contracts';

const RESTRICTION_TITLE: Record<StatementRestrictionType, string> = {
  content_removed: 'Your content was removed',
  content_disabled: 'Access to your content was disabled',
  content_demoted: 'Your content was shown less',
  content_geo_restricted: 'Your content is hidden in some countries',
  account_limited: 'Your account was limited',
  account_suspended: 'Your account was suspended',
  account_terminated: 'Your account was terminated',
};

const RESTRICTION_VERB: Record<StatementRestrictionType, string> = {
  content_removed: 'was removed',
  content_disabled: 'was made inaccessible',
  content_demoted: 'is shown to fewer people',
  content_geo_restricted: 'is no longer available in some countries',
  account_limited: 'was limited',
  account_suspended: 'was suspended',
  account_terminated: 'was terminated',
};

const DECIDED_BY: Record<StatementDecisionBasis, string> = {
  automated: 'This decision was taken by automated means.',
  jury: 'This decision was taken by a jury of people, not by a machine.',
  authority: "This decision was taken by a public authority's order, not by Oxy.",
  staff: 'This decision was taken by a person at Oxy, not by a machine.',
};

export function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(max - 1, 0)).trimEnd()}…`;
}

/** The fields the text needs; a `StatementOfReasonsRow` satisfies it. */
export interface StatementTextInput {
  reference: string;
  restrictionType: StatementRestrictionType;
  decisionBasis: StatementDecisionBasis;
  detectionAutomated: boolean;
  decisionAutomated: boolean;
  groundKind: 'illegal_content' | 'terms_violation';
  groundCode: string;
  legalGround: string | null;
  termsGround: string | null;
  facts: string;
  contentSummary: string | null;
  territorialScope: string[] | null;
  effectiveAt: Date;
  expiresAt: Date | null;
  redress: readonly StatementRedressView[];
  contestUrl: string | null;
}

/** The in-app notification: a short title and message and where to read the rest. */
export function statementNotificationText(statement: StatementTextInput): {
  title: string;
  message: string;
} {
  const what = statement.contentSummary ?? 'Your account';
  const ground =
    statement.groundKind === 'illegal_content'
      ? `Reason: ${statement.legalGround ?? 'illegal content'}.`
      : `Reason: ${statement.termsGround ?? 'it does not follow the rules'}.`;
  const how = statement.contestUrl
    ? ' Open to read the full statement and contest it.'
    : ' Open to read the full statement and how to challenge it.';
  return {
    title: truncate(
      RESTRICTION_TITLE[statement.restrictionType],
      OXY_SYSTEM_NOTIFICATION_TITLE_MAX,
    ),
    message: truncate(
      `${what} ${RESTRICTION_VERB[statement.restrictionType]}. ${ground}${how}`,
      OXY_SYSTEM_NOTIFICATION_MESSAGE_MAX,
    ),
  };
}

function redressLines(redress: readonly StatementRedressView[]): string[] {
  return redress.map((entry) => (entry.url ? `- ${entry.text} ${entry.url}` : `- ${entry.text}`));
}

/** The email. DSA art. 17(3)(a)-(f), in that order. */
export function statementEmail(statement: StatementTextInput): {
  subject: string;
  paragraphs: string[];
} {
  const what = statement.contentSummary ?? 'Your account';
  const scope = statement.territorialScope
    ? `Where: in ${statement.territorialScope.join(', ')} only.`
    : 'Where: everywhere.';
  const duration = statement.expiresAt
    ? `From ${statement.effectiveAt.toISOString().slice(0, 10)} until ${statement.expiresAt.toISOString().slice(0, 10)}.`
    : `From ${statement.effectiveAt.toISOString().slice(0, 10)}, with no end date.`;
  const ground =
    statement.groundKind === 'illegal_content'
      ? `Ground: the content was found to be illegal. ${statement.legalGround ?? ''}`.trim()
      : `Ground: the content or the account is incompatible with the terms. ${statement.termsGround ?? ''}`.trim();
  const automation = [
    statement.detectionAutomated
      ? 'The content was identified by automated means.'
      : 'The content was not identified by automated means.',
    statement.decisionAutomated
      ? 'The decision was taken by automated means.'
      : DECIDED_BY[statement.decisionBasis],
  ].join(' ');
  return {
    subject: `${RESTRICTION_TITLE[statement.restrictionType]} (${statement.reference})`,
    paragraphs: [
      'Hi,',
      `${what} ${RESTRICTION_VERB[statement.restrictionType]}. This is the statement of reasons Oxy owes you under art. 17 of the Digital Services Act. Reference: ${statement.reference}.`,
      `${scope} ${duration}`,
      `Facts and circumstances: ${statement.facts}`,
      ground,
      automation,
      `How to contest it:\n${redressLines(statement.redress).join('\n')}`,
    ],
  };
}

const OUTCOME_TEXT: Record<StatementContestOutcome, string> = {
  upheld: 'The decision stands.',
  overturned: 'The decision was overturned.',
  inconclusive: 'The review was inconclusive and the decision stands.',
};

/** The email for something that happened after the statement. */
export function statementEventEmail(
  reference: string,
  event:
    | { type: 'contest_opened' }
    | { type: 'contest_decided'; outcome: StatementContestOutcome; factsSummary?: string }
    | { type: 'restriction_lifted' }
    | { type: 'notice_released' },
): { subject: string; paragraphs: string[]; title: string; message: string } {
  switch (event.type) {
    case 'contest_opened':
      return {
        subject: `We received your appeal (${reference})`,
        title: 'We received your appeal',
        message: `Your appeal of ${reference} is with a jury of reviewers. We will tell you the result.`,
        paragraphs: [
          'Hi,',
          `Your appeal of the decision in statement ${reference} was received and sent to a jury of reviewers. We will tell you the result, with the reasons.`,
        ],
      };
    case 'contest_decided': {
      const outcome = OUTCOME_TEXT[event.outcome];
      return {
        subject: `Result of your appeal (${reference})`,
        title: truncate(
          `Result of your appeal: ${event.outcome}`,
          OXY_SYSTEM_NOTIFICATION_TITLE_MAX,
        ),
        message: truncate(
          `${outcome} Statement ${reference}.`,
          OXY_SYSTEM_NOTIFICATION_MESSAGE_MAX,
        ),
        paragraphs: [
          'Hi,',
          `The review of the decision in statement ${reference} is finished. ${outcome}`,
          ...(event.factsSummary ? [`Reasons: ${event.factsSummary}`] : []),
          ...(event.outcome === 'overturned'
            ? []
            : [
                'You may still bring the decision before a court or an out-of-court dispute settlement body.',
              ]),
        ],
      };
    }
    case 'restriction_lifted':
      return {
        subject: `The restriction was lifted (${reference})`,
        title: 'The restriction was lifted',
        message: `The restriction in statement ${reference} no longer applies.`,
        paragraphs: [
          'Hi,',
          `The restriction described in statement ${reference} was lifted. What was restricted is available again.`,
        ],
      };
    case 'notice_released':
      return {
        subject: `Statement of reasons ${reference}`,
        title: 'A decision about your account',
        message: `You can now read statement ${reference}.`,
        paragraphs: ['Hi,', `You can now read statement ${reference}.`],
      };
  }
}

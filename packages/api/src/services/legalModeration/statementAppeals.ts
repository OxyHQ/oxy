/**
 * The appeal of a statement Oxy itself wrote (`contest.handler = 'oxy'`, `kind = 'jury_appeal'`):
 * today the upload suspension of the repeat-infringer policy. The person asks from the appeal
 * screen (`POST /moderation/statements/:id/appeal`); Oxy opens a jury case about it
 * (`juryCases.service.ts`) and tells them it was received. A statement an APPLICATION wrote is
 * appealed through that application, which holds the CrowdSource case.
 */

import { eq } from '@oxy.so/db/drizzle';
import { STATEMENT_ERROR_CODES, type StatementAppeal } from '@oxy.so/contracts';
import { getDb } from '../../config/postgres';
import { moderationJuryCases, statementsOfReasons } from '../../db/schema';
import { ApiError, NotFoundError } from '../../utils/error';
import { openJuryCase } from './juryCases.service';
import { appendStatementEvent } from './statementOfReasons.service';

export async function appealStatement(
  statementId: string,
  userId: string,
  input: StatementAppeal,
  now: Date = new Date(),
): Promise<{ id: string }> {
  const db = getDb();
  const [statement] = await db
    .select()
    .from(statementsOfReasons)
    .where(eq(statementsOfReasons.id, statementId))
    .limit(1);
  // Held-back notices are not appealable yet: the person has not been told.
  if (!statement || statement.subjectUserId !== userId || statement.notice === 'withheld') {
    throw new NotFoundError('Statement not found');
  }
  if (statement.contest.kind !== 'jury_appeal' || statement.contest.handler !== 'oxy') {
    throw new ApiError(
      409,
      'This statement is not appealed here.',
      STATEMENT_ERROR_CODES.notAppealableHere,
    );
  }
  if (statement.contest.deadlineAt && new Date(statement.contest.deadlineAt) <= now) {
    throw new ApiError(
      410,
      'The time to appeal this decision is over.',
      STATEMENT_ERROR_CODES.appealClosed,
    );
  }
  const [existing] = await db
    .select({ id: moderationJuryCases.id })
    .from(moderationJuryCases)
    .where(eq(moderationJuryCases.statementId, statementId))
    .limit(1);
  if (existing) {
    throw new ApiError(
      409,
      'You already appealed this decision.',
      STATEMENT_ERROR_CODES.appealExists,
    );
  }
  const id = await db.transaction((tx) =>
    openJuryCase(tx, {
      kind: 'statement_appeal',
      subjectUserId: userId,
      statementId,
      appealText: input.statement,
      now,
    }),
  );
  await appendStatementEvent(
    statementId,
    { idempotencyKey: `appeal:${id}`, type: 'contest_opened', data: {} },
    { applicationId: null },
    now,
  );
  return { id };
}

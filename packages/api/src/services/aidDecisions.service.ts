/**
 * Aid decisions (ADR 0071): recorded by Oxy staff, read by their applicant.
 *
 * Nothing here reads ethos, civic standing or vouches, and nothing here
 * may: they never decide who receives aid (EU AI Act art. 5; GDPR art. 22).
 * No decision is computed: a person writes it, and a person signs it.
 */
import { and, desc, eq, inArray } from '@oxy.so/db/drizzle';
import type { AidDecision, RecordAidDecisionInput, StaffAidDecision } from '@oxy.so/contracts';
import { isUniqueViolation } from '@oxy.so/db';
import { getDb } from '../config/postgres';
import { aidDecisions } from '../db/schema/aidDecisions';
import { users } from '../db/schema/users';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../utils/error';
import { namesPerson } from '../utils/namesPerson';

type AidDecisionRow = typeof aidDecisions.$inferSelect;

/** The newest decisions a person or a staff member reads at once. */
const DECISION_LIST_LIMIT = 100;

export function toAidDecision(row: AidDecisionRow, supersededById: string | null): AidDecision {
  return {
    id: row.id,
    program: { key: row.programKey, name: row.programName },
    outcome: row.outcome,
    criteriaVersion: row.criteriaVersion,
    rules: row.rules.map((rule) => ({ id: rule.id, text: rule.text })),
    reason: row.reason,
    language: row.language,
    signedByStaff: row.signedByAccountId !== null,
    decidedAt: row.createdAt.toISOString(),
    supersedesDecisionId: row.supersedesDecisionId,
    supersededByDecisionId: supersededById,
  };
}

function toStaffDecision(row: AidDecisionRow, supersededById: string | null): StaffAidDecision {
  return {
    ...toAidDecision(row, supersededById),
    applicantAccountId: row.applicantAccountId,
    signedByAccountId: row.signedByAccountId,
  };
}

/** Which of `ids` a later decision replaced, and which one. */
async function supersessions(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await getDb()
    .select({ id: aidDecisions.id, replaced: aidDecisions.supersedesDecisionId })
    .from(aidDecisions)
    .where(inArray(aidDecisions.supersedesDecisionId, ids));
  return new Map(rows.flatMap((row) => (row.replaced ? [[row.replaced, row.id]] : [])));
}

async function decisionsOf(applicantAccountId: string) {
  const rows = await getDb()
    .select()
    .from(aidDecisions)
    .where(eq(aidDecisions.applicantAccountId, applicantAccountId))
    .orderBy(desc(aidDecisions.createdAt), desc(aidDecisions.id))
    .limit(DECISION_LIST_LIMIT);
  const replaced = await supersessions(rows.map((row) => row.id));
  return rows.map((row) => ({ row, supersededById: replaced.get(row.id) ?? null }));
}

export async function listOwnAidDecisions(accountId: string): Promise<AidDecision[]> {
  return (await decisionsOf(accountId)).map(({ row, supersededById }) =>
    toAidDecision(row, supersededById),
  );
}

/** The applicant's own decision; anybody else's is not found. */
export async function readOwnAidDecision(
  accountId: string,
  decisionId: string,
): Promise<AidDecision> {
  const [row] = await getDb()
    .select()
    .from(aidDecisions)
    .where(and(eq(aidDecisions.id, decisionId), eq(aidDecisions.applicantAccountId, accountId)))
    .limit(1);
  if (!row) throw new NotFoundError('Aid decision not found');
  return toAidDecision(row, (await supersessions([row.id])).get(row.id) ?? null);
}

export async function listStaffAidDecisions(
  applicantAccountId: string,
): Promise<StaffAidDecision[]> {
  return (await decisionsOf(applicantAccountId)).map(({ row, supersededById }) =>
    toStaffDecision(row, supersededById),
  );
}

/**
 * Record a decision signed by `staffAccountId`. The caller has established
 * that the signer is Oxy staff.
 */
export async function recordAidDecision(
  staffAccountId: string,
  input: RecordAidDecisionInput,
): Promise<StaffAidDecision> {
  if (staffAccountId === input.applicantAccountId) {
    throw new ForbiddenError('Nobody signs a decision about themselves.');
  }
  const db = getDb();
  const [applicant] = await db
    .select({
      kind: users.kind,
      type: users.type,
      status: users.accountStatus,
      username: users.username,
      nameFirst: users.nameFirst,
      nameLast: users.nameLast,
      nameDisplay: users.nameDisplay,
    })
    .from(users)
    .where(eq(users.id, input.applicantAccountId))
    .limit(1);
  if (
    applicant?.kind !== 'personal' ||
    applicant.type !== 'local' ||
    applicant.status !== 'active'
  ) {
    throw new NotFoundError('The applicant is not an active personal account.');
  }
  if (
    [input.reason, ...input.rules.map((rule) => rule.text)].some((t) => namesPerson(t, applicant))
  ) {
    throw new ValidationError(
      'Write the reason and the rules without the applicant’s name or handle: a review jury reads them.',
    );
  }
  if (input.supersedesDecisionId) {
    const [previous] = await db
      .select({ id: aidDecisions.id })
      .from(aidDecisions)
      .where(
        and(
          eq(aidDecisions.id, input.supersedesDecisionId),
          eq(aidDecisions.applicantAccountId, input.applicantAccountId),
          eq(aidDecisions.programKey, input.program.key),
        ),
      )
      .limit(1);
    if (!previous) {
      throw new NotFoundError('The superseded decision is not this applicant’s in this program.');
    }
  }
  try {
    const [row] = await db
      .insert(aidDecisions)
      .values({
        programKey: input.program.key,
        programName: input.program.name,
        applicantAccountId: input.applicantAccountId,
        outcome: input.outcome,
        criteriaVersion: input.criteriaVersion,
        rules: input.rules.map((rule) => ({ id: rule.id, text: rule.text })),
        reason: input.reason,
        language: input.language,
        signedByAccountId: staffAccountId,
        supersedesDecisionId: input.supersedesDecisionId ?? null,
      })
      .returning();
    return toStaffDecision(row, null);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('That decision has already been superseded.');
    }
    throw error;
  }
}

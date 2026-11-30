/**
 * Who may be shown as a trending person, against a real Postgres (ADR 0067/0068).
 * The answer is the eligible subset; every case below is an account that is
 * missing from it for a different reason, so each one is pinned on its own.
 */
import { randomBytes } from 'node:crypto';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema/users';
import { accountsEligibleForTrends } from '../trendEligibility.service';

const AT = new Date('2026-12-01T12:00:00.000Z');

function bornYearsBefore(years: number): string {
  return new Date(Date.UTC(AT.getUTCFullYear() - years, 0, 15)).toISOString().slice(0, 10);
}

async function account(overrides: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({
      color: 'teal',
      username: `t${randomBytes(6).toString('hex')}`,
      dateOfBirth: bornYearsBefore(30),
      ...overrides,
    })
    .returning({ id: users.id });
  return row.id;
}

beforeAll(connectPostgres);
afterAll(closePostgres);

describe('accountsEligibleForTrends', () => {
  it('lets a public adult personal account through, and an unknown age too', async () => {
    const adult = await account();
    const unknownAge = await account({ dateOfBirth: null });
    const eligible = await accountsEligibleForTrends([adult, unknownAge], AT);
    expect([...eligible].sort()).toEqual([adult, unknownAge].sort());
  });

  it('keeps out minors of every band, private accounts, hidden profiles and accounts that refuse mentions', async () => {
    const teen = await account({ dateOfBirth: bornYearsBefore(15) });
    const child = await account({ dateOfBirth: bornYearsBefore(10) });
    const isPrivate = await account({ privacyIsPrivateAccount: true });
    const hidden = await account({ privacyProfileVisibility: false });
    const noMentions = await account({ privacyAllowMentions: false });
    const eligible = await accountsEligibleForTrends(
      [teen, child, isPrivate, hidden, noMentions],
      AT,
    );
    expect([...eligible]).toEqual([]);
  });

  it('is for people: a project or organization account, a federated actor, an archived or restricted account are out', async () => {
    const org = await account({ kind: 'project' });
    const federated = await account({ type: 'federated' });
    const archived = await account({ accountStatus: 'archived' });
    const restricted = await account({ reputationTier: 'restricted' });
    const eligible = await accountsEligibleForTrends([org, federated, archived, restricted], AT);
    expect([...eligible]).toEqual([]);
  });

  it('turns 18 into an adult on the birthday, not before', async () => {
    const turnsEighteenTomorrow = await account({
      dateOfBirth: new Date(Date.UTC(2008, 11, 2)).toISOString().slice(0, 10),
    });
    const turnedEighteenToday = await account({
      dateOfBirth: new Date(Date.UTC(2008, 11, 1)).toISOString().slice(0, 10),
    });
    const eligible = await accountsEligibleForTrends(
      [turnsEighteenTomorrow, turnedEighteenToday],
      AT,
    );
    expect([...eligible]).toEqual([turnedEighteenToday]);
  });

  it('answers nothing for no accounts or an unknown one, and each account once', async () => {
    expect((await accountsEligibleForTrends([], AT)).size).toBe(0);
    expect((await accountsEligibleForTrends(['no-such-account'], AT)).size).toBe(0);
    const adult = await account();
    expect([...(await accountsEligibleForTrends([adult, adult], AT))]).toEqual([adult]);
  });
});

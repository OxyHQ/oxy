/**
 * Migrations 0305–0310 (Reputation → Ethos) against a REAL Postgres: the
 * compatibility they leave for the image still serving during the rollout.
 *
 * The writes under the former names are plain SQL, which is what that image
 * sends.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applicationModerationTrust } from '../schema/applicationModerationTrust';
import { ethosBalances } from '../schema/ethosBalances';
import { ethosTransactions } from '../schema/ethosTransactions';
import { peopleSearchDocuments } from '../schema/peopleSearch';
import { users } from '../schema/users';

const unique = () => randomUUID().replace(/-/g, '');

async function account(): Promise<string> {
  const [row] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  return row.id;
}

/** The mirrored columns, read by name: the former ones are no longer in the schema. */
async function standing(userId: string) {
  const [row] = await getDb().execute<{
    ethos_tier: string;
    ethos_rank_weight: number;
    reputation_tier: string;
    reputation_rank_weight: number;
  }>(sql`
    select ethos_tier, ethos_rank_weight, reputation_tier, reputation_rank_weight
    from users where id = ${userId}`);
  return row;
}

async function listable(userId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ listable: peopleSearchDocuments.listable })
    .from(peopleSearchDocuments)
    .where(eq(peopleSearchDocuments.userId, userId));
  return row.listable;
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

describe('the former table names', () => {
  it('write to the Ethos tables, defaults and ON CONFLICT included', async () => {
    const userId = await account();
    const id = unique();

    await getDb().execute(sql`
      insert into reputation_transactions (id, user_id, points, action_type, category, status)
      values (${id}, ${userId}, 5, 'post_created', 'content', default)`);
    for (const total of [5, 9]) {
      await getDb().execute(sql`
        insert into reputation_balances (id, user_id, total)
        values (${unique()}, ${userId}, ${total})
        on conflict (user_id) do update set total = excluded.total`);
    }

    const [txn] = await getDb()
      .select()
      .from(ethosTransactions)
      .where(eq(ethosTransactions.id, id));
    expect(txn).toMatchObject({ userId, points: 5, status: 'active' });
    const balances = await getDb()
      .select()
      .from(ethosBalances)
      .where(eq(ethosBalances.userId, userId));
    expect(balances.map((balance) => balance.total)).toEqual([9]);
  });

  it('read what was written under the Ethos names', async () => {
    const userId = await account();
    await getDb().insert(ethosBalances).values({ userId, total: 42 });

    const [row] = await getDb().execute<{ total: number }>(
      sql`select total from reputation_balances where user_id = ${userId} for update`,
    );

    expect(Number(row.total)).toBe(42);
  });
});

describe('a login granted the ledger by its former name', () => {
  // Roles belong to the server, not to this suite's database: name it uniquely
  // and drop it.
  const role = `ethos_reader_${unique().slice(0, 16)}`;

  afterAll(async () => {
    await getDb().execute(sql.raw(`drop owned by ${role}`));
    await getDb().execute(sql.raw(`drop role ${role}`));
  });

  it('reads the view as far as it reads the table, and no further (0314)', async () => {
    await getDb().execute(sql.raw(`create role ${role}`));
    await getDb().execute(sql.raw(`grant select on ethos_transactions to ${role}`));
    const migration = readFileSync(
      join(__dirname, '..', '..', '..', 'drizzle', '0314_ethos_view_grants.sql'),
      'utf8',
    );

    await getDb().execute(sql.raw(migration));

    const [held] = await getDb().execute<{ view: boolean; write: boolean; other: boolean }>(sql`
      select has_table_privilege(${role}, 'reputation_transactions', 'select') as view,
             has_table_privilege(${role}, 'reputation_transactions', 'insert') as write,
             has_table_privilege(${role}, 'reputation_balances', 'select') as other`);
    expect(held).toEqual({ view: true, write: false, other: false });
  });
});

describe('the mirrored users columns', () => {
  it('follow a write under the former names, people search included', async () => {
    const userId = await account();

    await getDb().execute(sql`
      update users set reputation_tier = 'restricted', reputation_rank_weight = 2.5
      where id = ${userId}`);

    expect(await standing(userId)).toMatchObject({
      ethos_tier: 'restricted',
      ethos_rank_weight: 2.5,
    });
    expect(await listable(userId)).toBe(false);
  });

  it('follow a write under the Ethos names', async () => {
    const userId = await account();

    await getDb()
      .update(users)
      .set({ ethosTier: 'trusted', ethosRankWeight: 3 })
      .where(eq(users.id, userId));

    expect(await standing(userId)).toMatchObject({
      reputation_tier: 'trusted',
      reputation_rank_weight: 3,
    });
    expect(await listable(userId)).toBe(true);
  });

  it('agree after an insert naming either spelling', async () => {
    const former = unique();
    await getDb().execute(sql`
      insert into users (id, color, reputation_tier) values (${former}, 'teal', 'high_trust')`);
    const [current] = await getDb()
      .insert(users)
      .values({ color: 'teal', ethosTier: 'verified' })
      .returning({ id: users.id });

    expect(await standing(former)).toMatchObject({ ethos_tier: 'high_trust' });
    expect(await standing(current.id)).toMatchObject({ reputation_tier: 'verified' });
  });
});

describe('the mirrored moderation gate', () => {
  it('follows either column, and stays closed by default', async () => {
    const [application] = await getDb().execute<{ id: string }>(sql`
      insert into applications (id, name, owner_account_id)
      values (${unique()}, 'ethos-mirror', ${await account()}) returning id`);
    const gate = async () => {
      const [row] = await getDb().execute<{ current: boolean; former: boolean }>(sql`
        select global_ethos_effects_allowed as current,
               global_reputation_effects_allowed as former
        from application_moderation_trust where application_id = ${application.id}`);
      return row;
    };
    await getDb().insert(applicationModerationTrust).values({ applicationId: application.id });
    expect(await gate()).toEqual({ current: false, former: false });

    await getDb().execute(sql`
      update application_moderation_trust set global_reputation_effects_allowed = true
      where application_id = ${application.id}`);
    expect(await gate()).toEqual({ current: true, former: true });

    await getDb()
      .update(applicationModerationTrust)
      .set({ globalEthosEffectsAllowed: false })
      .where(eq(applicationModerationTrust.applicationId, application.id));
    expect(await gate()).toEqual({ current: false, former: false });
  });
});

/**
 * The Reputation → Ethos migrations (0305–0319) against a REAL Postgres: what
 * the contract removes, and what it leaves working.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { peopleSearchDocuments } from '../schema/peopleSearch';
import { users } from '../schema/users';

const unique = () => randomUUID().replace(/-/g, '');

async function account(): Promise<string> {
  const [row] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  return row.id;
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

describe('the contract (0317–0319)', () => {
  it('leaves no database object named after the former feature', async () => {
    const named = await getDb().execute<{ kind: string; name: string }>(sql`
      select 'relation' as kind, relname as name from pg_class
       where relnamespace = 'public'::regnamespace and relname ~ 'reputation'
      union all
      select 'column', table_name || '.' || column_name from information_schema.columns
       where table_schema = 'public' and column_name ~ 'reputation'
      union all
      select 'constraint', conname from pg_constraint
       where connamespace = 'public'::regnamespace and conname ~ 'reputation'
      union all
      select 'function', proname from pg_proc
       where pronamespace = 'public'::regnamespace and (proname ~ 'reputation' or prosrc ~ 'reputation_(tier|rank_weight|balances|transactions)')
      union all
      select 'trigger', tgname from pg_trigger where not tgisinternal and tgname ~ 'reputation'`);

    expect(named.map((object) => `${object.kind} ${object.name}`)).toEqual([]);
  });

  it('leaves users with the Ethos columns alone', async () => {
    const columns = await getDb().execute<{ name: string }>(sql`
      select column_name as name from information_schema.columns
      where table_name = 'users' and column_name ~ '^(ethos|reputation)_'
      order by 1`);

    expect(columns.map((column) => column.name)).toEqual(['ethos_rank_weight', 'ethos_tier']);
  });

  it('keeps a restricted account out of people search', async () => {
    const userId = await account();

    await getDb().update(users).set({ ethosTier: 'restricted' }).where(eq(users.id, userId));

    const [row] = await getDb()
      .select({ listable: peopleSearchDocuments.listable })
      .from(peopleSearchDocuments)
      .where(eq(peopleSearchDocuments.userId, userId));
    expect(row.listable).toBe(false);
  });

  it('renames stored reputation:* scopes, once each and in place', async () => {
    const owner = await account();
    const [former] = await getDb().execute<{ id: string }>(sql`
      insert into applications (id, name, owner_account_id, scopes)
      values (${unique()}, 'ethos-scopes', ${owner},
        array['user:read', 'reputation:write', 'ethos:write', 'reputation:binding:register', 'files:read'])
      returning id`);
    const [untouched] = await getDb().execute<{ id: string }>(sql`
      insert into applications (id, name, owner_account_id, scopes)
      values (${unique()}, 'ethos-scopes-none', ${owner}, array['files:read', 'user:read'])
      returning id`);
    const statements = readFileSync(
      join(__dirname, '..', '..', '..', 'drizzle', '0318_ethos_scope_strings.sql'),
      'utf8',
    ).split('--> statement-breakpoint');

    for (const statement of statements) await getDb().execute(sql.raw(statement));

    const rows = await getDb().execute<{ id: string; scopes: string }>(sql`
      select id, array_to_string(scopes, ' ') as scopes from applications
      where id in (${former.id}, ${untouched.id})`);
    const scopes = new Map(rows.map((row) => [row.id, row.scopes]));
    expect(scopes.get(former.id)).toBe('user:read ethos:write ethos:binding:register files:read');
    expect(scopes.get(untouched.id)).toBe('files:read user:read');
  });
});

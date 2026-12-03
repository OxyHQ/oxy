import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';
import { createTestDatabase, dropTestDatabase } from '../testDatabase';

const migration = readFileSync(
  join(__dirname, '../../../drizzle/0282_rename_central_billing_application.sql'),
  'utf8',
);
const centralBilling = 'e3d486b7-e529-4ba5-bf2f-63a20c6b948a';
let databaseUrl: string;
let sql: postgres.Sql;
jest.setTimeout(60_000);

beforeAll(async () => {
  databaseUrl = await createTestDatabase();
  sql = postgres(databaseUrl, { max: 1 });
  await sql`INSERT INTO users (id, color) VALUES ('rename-owner', 'teal')`;
});
afterAll(async () => {
  try {
    if (sql) await sql.end({ timeout: 5 });
  } finally {
    if (databaseUrl) await dropTestDatabase(databaseUrl);
  }
});
beforeEach(async () => {
  await sql`DELETE FROM application_workload_identities`;
  await sql`DELETE FROM applications WHERE owner_account_id = 'rename-owner'`;
});

async function seedCentralBilling() {
  await sql`INSERT INTO applications (id, name, owner_account_id, is_official, is_internal)
    VALUES (${centralBilling}, 'Oxy Central Billing', 'rename-owner', true, true)`;
  await sql`INSERT INTO application_workload_identities
    (id, application_id, provider, subject, environment)
    VALUES ('rename-binding', ${centralBilling}, 'aws-iam',
      'arn:aws:iam::237343248947:role/oxy-central-billing', 'production')`;
}

it('accepts a database that never had the application', async () => {
  await sql.unsafe(migration);
  expect(
    await sql`SELECT id FROM applications WHERE owner_account_id = 'rename-owner'`,
  ).toHaveLength(0);
});

it('renames only the display name: the id and the workload binding stay', async () => {
  await seedCentralBilling();
  await sql`INSERT INTO applications (id, name, owner_account_id, is_official)
    VALUES ('rename-other', 'Oxy Accounts', 'rename-owner', true)`;
  await sql.unsafe(migration);
  const [renamed] =
    await sql`SELECT id, name, is_internal FROM applications WHERE id = ${centralBilling}`;
  expect(renamed).toMatchObject({ id: centralBilling, name: 'Oxy', is_internal: true });
  const bindings = await sql`SELECT application_id, subject FROM application_workload_identities`;
  expect(bindings).toEqual([
    {
      application_id: centralBilling,
      subject: 'arn:aws:iam::237343248947:role/oxy-central-billing',
    },
  ]);
  const [other] = await sql`SELECT name FROM applications WHERE id = 'rename-other'`;
  expect(other.name).toBe('Oxy Accounts');
});

it('repeats unchanged, and never renames an application that is not that id', async () => {
  await seedCentralBilling();
  await sql`INSERT INTO applications (id, name, owner_account_id, is_official)
    VALUES ('rename-lookalike', 'Oxy Central Billing', 'rename-owner', true)`;
  await sql.unsafe(migration);
  const once = await sql`SELECT id, name, updated_at FROM applications ORDER BY id`;
  await sql.unsafe(migration);
  expect(await sql`SELECT id, name, updated_at FROM applications ORDER BY id`).toEqual(once);
  const [lookalike] = await sql`SELECT name FROM applications WHERE id = 'rename-lookalike'`;
  expect(lookalike.name).toBe('Oxy Central Billing');
});

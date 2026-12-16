/**
 * seed-oxy-applications.ts, run for real against PostgreSQL over a row somebody
 * registered by hand in the Console: the one case where the seed takes over an
 * application the platform owner did not create (`adoptFromCreatorUsername`).
 * The client id the app already ships has to survive it.
 */

import { spawnSync } from 'node:child_process';
import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applicationCredentials } from '../../db/schema/applicationCredentials';
import { applications } from '../../db/schema/applications';
import { users } from '../../db/schema/users';
import { createTestDatabase, dropTestDatabase } from '../../db/testDatabase';
import { VIBBR_APPLICATION_ID } from '../seedOxyApplicationsSpecs';

const CLIENT_ID = `oxy_dk_${'a1'.repeat(24)}`;
const ORIGINAL_DATABASE_URL = process.env.DATABASE_URL;
let ownDatabaseUrl: string | undefined;
let platformOwner: string;
let registrant: string;
let somebodyElse: string;

jest.setTimeout(120_000);

function seed(dryRun: boolean): { status: number | null; output: string } {
  const child = spawnSync('bun', ['run', 'scripts/seed-oxy-applications.ts'], {
    cwd: `${__dirname}/../../..`,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      DATABASE_URL: process.env.DATABASE_URL ?? '',
      NODE_ENV: 'test',
      ONLY_APP_IDS: VIBBR_APPLICATION_ID,
      DRY_RUN: String(dryRun),
    },
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { status: child.status, output: `${child.stdout}\n${child.stderr}` };
}

async function account(username: string): Promise<string> {
  const [user] = await getDb().insert(users).values({ username, color: 'teal' }).returning();
  return user.id;
}

async function registerByHand(createdByUserId: string): Promise<void> {
  await getDb().insert(applications).values({
    id: VIBBR_APPLICATION_ID,
    name: 'Vibbr',
    ownerAccountId: createdByUserId,
    createdByUserId,
  });
  await getDb().insert(applicationCredentials).values({
    applicationId: VIBBR_APPLICATION_ID,
    name: 'Production',
    publicKey: CLIENT_ID,
    secretHash: null,
    type: 'public',
    environment: 'production',
    scopes: [],
    status: 'active',
    createdByUserId,
  });
}

async function application() {
  const [row] = await getDb()
    .select()
    .from(applications)
    .where(eq(applications.id, VIBBR_APPLICATION_ID));
  return row;
}

async function clientIds(): Promise<string[]> {
  const rows = await getDb()
    .select({ publicKey: applicationCredentials.publicKey })
    .from(applicationCredentials)
    .where(eq(applicationCredentials.applicationId, VIBBR_APPLICATION_ID));
  return rows.map((row) => row.publicKey);
}

beforeAll(async () => {
  ownDatabaseUrl = await createTestDatabase();
  await connectPostgres();
  platformOwner = await account('oxy');
  registrant = await account('nate');
  somebodyElse = await account('somebody');
});

afterAll(async () => {
  try {
    await closePostgres();
  } finally {
    try {
      if (ownDatabaseUrl) await dropTestDatabase(ownDatabaseUrl);
    } finally {
      if (ORIGINAL_DATABASE_URL === undefined) Reflect.deleteProperty(process.env, 'DATABASE_URL');
      else process.env.DATABASE_URL = ORIGINAL_DATABASE_URL;
    }
  }
});

beforeEach(async () => {
  await getDb().delete(applications).where(eq(applications.id, VIBBR_APPLICATION_ID));
});

it('reports the adoption in a dry run and writes nothing', async () => {
  await registerByHand(registrant);
  const before = await application();

  const run = seed(true);

  expect(run.status).toBe(0);
  expect(run.output).toContain('Adopting hand-registered application');
  expect(await application()).toEqual(before);
  expect(await clientIds()).toEqual([CLIENT_ID]);
});

it('adopts the row once, keeping its client id', async () => {
  await registerByHand(registrant);

  const first = seed(false);

  expect(first.status).toBe(0);
  expect(first.output).toContain('Adopting hand-registered application');
  const adopted = await application();
  expect(adopted).toMatchObject({
    createdByUserId: platformOwner,
    ownerAccountId: platformOwner,
    type: 'first_party',
    isOfficial: true,
  });
  expect(await clientIds()).toEqual([CLIENT_ID]);

  const second = seed(false);

  expect(second.status).toBe(0);
  expect(second.output).not.toContain('Adopting hand-registered application');
  expect(second.output).not.toContain('Planned application changes');
  expect(await application()).toEqual(adopted);
  expect(await clientIds()).toEqual([CLIENT_ID]);
});

it('refuses a row another account created, naming both accounts', async () => {
  await registerByHand(somebodyElse);
  const before = await application();

  const run = seed(false);

  expect(run.status).toBe(1);
  expect(run.output).toContain('refusing to rebind it');
  expect(run.output).toContain(somebodyElse);
  expect(run.output).toContain(registrant);
  expect(await application()).toEqual(before);
});

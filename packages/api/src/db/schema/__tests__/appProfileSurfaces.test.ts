/**
 * The profile-surface registry and its seed (OxyHQ/oxy#2602): `ensureAppProfileSurfaces`
 * and migration `0296_app_profile_surfaces_seed.sql` write the same rows, from the same
 * identities, the way the same code would.
 *
 * ## Why its own database
 *
 * Both writers are keyed by the production application ids and are unscoped, so they
 * would otherwise act on whatever other suites left in the worker's shared database.
 * The database is created, migrated and dropped by this file alone.
 *
 * ## The migration is executed, not copied
 *
 * The SQL is read out of the migration file and run verbatim, once with the
 * `applications` rows it joins to and once without them.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, inArray } from '@oxy.so/db/drizzle';
import { drizzle } from '@oxy.so/db/drizzle/postgres-js';
import postgres, { type Sql } from 'postgres';
import { DATABASE_CASING } from '@oxy.so/db';
import type { Database } from '../../../config/postgres';
import {
  ALLO_APPLICATION_ID,
  MENTION_APPLICATION_ID,
} from '../../../scripts/seedOxyApplicationsSpecs';
import {
  APP_PROFILE_SURFACE_SEEDS,
  ensureAppProfileSurfaces,
} from '../../../services/appProfileSurfaces.service';
import { createTestDatabase, dropTestDatabase } from '../../testDatabase';
import * as schema from '../index';
import { appProfileSurfaces } from '../appProfileSurfaces';
import { applications } from '../applications';
import { users } from '../users';

jest.setTimeout(60_000);

const MIGRATION = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'drizzle',
  '0296_app_profile_surfaces_seed.sql',
);

let databaseUrl: string;
let sql: Sql;
let db: Database;
let ownerId: string;

beforeAll(async () => {
  databaseUrl = await createTestDatabase({ assignEnv: false });
  sql = postgres(databaseUrl, { max: 1 });
  db = drizzle(sql, { schema, casing: DATABASE_CASING });
  const [owner] = await db.insert(users).values({}).returning({ id: users.id });
  ownerId = owner.id;
});

afterAll(async () => {
  await sql?.end();
  if (databaseUrl) await dropTestDatabase(databaseUrl);
});

/** Every test starts with no application and no surface. */
beforeEach(async () => {
  await db.delete(appProfileSurfaces);
  await db.delete(applications);
});

async function seedApplication(id: string): Promise<void> {
  await db.insert(applications).values({ id, name: `App ${id}`, ownerAccountId: ownerId });
}

async function surfaces() {
  return db
    .select({
      applicationId: appProfileSurfaces.applicationId,
      displayName: appProfileSurfaces.supportsDisplayName,
      avatar: appProfileSurfaces.supportsAvatar,
      bio: appProfileSurfaces.supportsBio,
      links: appProfileSurfaces.supportsLinks,
      bioMaxLength: appProfileSurfaces.bioMaxLength,
      linksMax: appProfileSurfaces.linksMax,
    })
    .from(appProfileSurfaces)
    .orderBy(appProfileSurfaces.applicationId);
}

const MENTION = {
  applicationId: MENTION_APPLICATION_ID,
  displayName: true,
  avatar: true,
  bio: true,
  links: true,
  bioMaxLength: null,
  linksMax: null,
};
const ALLO = {
  applicationId: ALLO_APPLICATION_ID,
  displayName: false,
  avatar: false,
  bio: true,
  links: false,
  bioMaxLength: null,
  linksMax: null,
};

describe('APP_PROFILE_SURFACE_SEEDS', () => {
  it('is exactly Mention (display name, avatar, bio, links) and Allo (bio only)', () => {
    expect(APP_PROFILE_SURFACE_SEEDS).toEqual([
      {
        applicationId: MENTION_APPLICATION_ID,
        supportsDisplayName: true,
        supportsAvatar: true,
        supportsBio: true,
        supportsLinks: true,
      },
      {
        applicationId: ALLO_APPLICATION_ID,
        supportsDisplayName: false,
        supportsAvatar: false,
        supportsBio: true,
        supportsLinks: false,
      },
    ]);
  });
});

describe('ensureAppProfileSurfaces', () => {
  it('is a no-op when the applications are not seeded', async () => {
    expect(await ensureAppProfileSurfaces(db)).toBe(0);
    expect(await surfaces()).toEqual([]);
  });

  it('writes only the row of an application that exists', async () => {
    await seedApplication(MENTION_APPLICATION_ID);
    expect(await ensureAppProfileSurfaces(db)).toBe(1);
    expect(await surfaces()).toEqual([MENTION]);
  });

  it('writes both seeded surfaces with the exact flags, and nobody else a surface', async () => {
    const other = '0123456789abcdef01234567';
    await seedApplication(MENTION_APPLICATION_ID);
    await seedApplication(ALLO_APPLICATION_ID);
    await seedApplication(other);

    expect(await ensureAppProfileSurfaces(db)).toBe(2);

    const rows = await surfaces();
    expect(rows).toEqual(
      [MENTION, ALLO].sort((a, b) => a.applicationId.localeCompare(b.applicationId)),
    );
    expect(rows.map((row) => row.applicationId)).not.toContain(other);
  });

  it('is idempotent: a second run writes nothing and changes nothing', async () => {
    await seedApplication(MENTION_APPLICATION_ID);
    await seedApplication(ALLO_APPLICATION_ID);
    await ensureAppProfileSurfaces(db);
    const before = await db
      .select()
      .from(appProfileSurfaces)
      .orderBy(appProfileSurfaces.applicationId);

    expect(await ensureAppProfileSurfaces(db)).toBe(0);

    expect(
      await db.select().from(appProfileSurfaces).orderBy(appProfileSurfaces.applicationId),
    ).toEqual(before);
  });

  it('never overwrites a surface that staff adjusted', async () => {
    await seedApplication(MENTION_APPLICATION_ID);
    await ensureAppProfileSurfaces(db);
    await db
      .update(appProfileSurfaces)
      .set({ supportsLinks: false, supportsAvatar: false, bioMaxLength: 200, linksMax: 3 })
      .where(eq(appProfileSurfaces.applicationId, MENTION_APPLICATION_ID));

    expect(await ensureAppProfileSurfaces(db)).toBe(0);

    expect(await surfaces()).toEqual([
      { ...MENTION, links: false, avatar: false, bioMaxLength: 200, linksMax: 3 },
    ]);
  });

  it('fills in a surface that is missing while leaving the adjusted one alone', async () => {
    await seedApplication(MENTION_APPLICATION_ID);
    await ensureAppProfileSurfaces(db);
    await db
      .update(appProfileSurfaces)
      .set({ supportsBio: false })
      .where(eq(appProfileSurfaces.applicationId, MENTION_APPLICATION_ID));
    await seedApplication(ALLO_APPLICATION_ID);

    expect(await ensureAppProfileSurfaces(db)).toBe(1);

    const rows = await db
      .select({ id: appProfileSurfaces.applicationId, bio: appProfileSurfaces.supportsBio })
      .from(appProfileSurfaces)
      .where(
        inArray(appProfileSurfaces.applicationId, [MENTION_APPLICATION_ID, ALLO_APPLICATION_ID]),
      );
    expect(Object.fromEntries(rows.map((row) => [row.id, row.bio]))).toEqual({
      [MENTION_APPLICATION_ID]: false,
      [ALLO_APPLICATION_ID]: true,
    });
  });
});

describe('migration 0296_app_profile_surfaces_seed.sql', () => {
  const migrationSql = readFileSync(MIGRATION, 'utf8');

  /** The `('<id>', b, b, b, b)` tuples of the VALUES list, in file order. */
  function migrationSeeds() {
    return [
      ...migrationSql.matchAll(
        /\('([0-9a-f]{24})', (true|false), (true|false), (true|false), (true|false)\)/g,
      ),
    ].map(([, applicationId, displayName, avatar, bio, links]) => ({
      applicationId,
      supportsDisplayName: displayName === 'true',
      supportsAvatar: avatar === 'true',
      supportsBio: bio === 'true',
      supportsLinks: links === 'true',
    }));
  }

  it('names the same identities and flags as APP_PROFILE_SURFACE_SEEDS (the two cannot drift)', () => {
    expect(migrationSeeds()).toEqual([...APP_PROFILE_SURFACE_SEEDS]);
  });

  it('is a single INSERT ... ON CONFLICT DO NOTHING joined to applications', () => {
    const code = migrationSql
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    expect(code.match(/\bINSERT INTO\b/g)).toHaveLength(1);
    expect(code).toMatch(/JOIN "applications" ON "applications"\."id" = "seed"\."application_id"/);
    expect(code).toMatch(/ON CONFLICT \("application_id"\) DO NOTHING/);
    expect(code).not.toMatch(/\b(UPDATE|DELETE|DROP|ALTER)\b/);
  });

  it('is a no-op where the application rows do not exist', async () => {
    await sql.unsafe(migrationSql);
    expect(await surfaces()).toEqual([]);
  });

  it('writes the Mention and Allo surfaces where the applications exist, and no other', async () => {
    const other = '0123456789abcdef01234567';
    await seedApplication(MENTION_APPLICATION_ID);
    await seedApplication(ALLO_APPLICATION_ID);
    await seedApplication(other);

    await sql.unsafe(migrationSql);

    expect(await surfaces()).toEqual(
      [MENTION, ALLO].sort((a, b) => a.applicationId.localeCompare(b.applicationId)),
    );
  });

  it('writes the row of whichever application exists (a partial database)', async () => {
    await seedApplication(ALLO_APPLICATION_ID);
    await sql.unsafe(migrationSql);
    expect(await surfaces()).toEqual([ALLO]);
  });

  it('is idempotent and leaves a staff-adjusted row alone', async () => {
    await seedApplication(MENTION_APPLICATION_ID);
    await sql.unsafe(migrationSql);
    await db
      .update(appProfileSurfaces)
      .set({ supportsDisplayName: false, linksMax: 4 })
      .where(eq(appProfileSurfaces.applicationId, MENTION_APPLICATION_ID));

    await sql.unsafe(migrationSql);

    expect(await surfaces()).toEqual([{ ...MENTION, displayName: false, linksMax: 4 }]);
  });

  it('and ensureAppProfileSurfaces agree: either order yields the same registry', async () => {
    await seedApplication(MENTION_APPLICATION_ID);
    await seedApplication(ALLO_APPLICATION_ID);
    await sql.unsafe(migrationSql);
    const fromMigration = await surfaces();
    await db.delete(appProfileSurfaces);

    await ensureAppProfileSurfaces(db);

    expect(await surfaces()).toEqual(fromMigration);
  });
});

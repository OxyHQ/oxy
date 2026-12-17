/**
 * Constraint behaviour of the per-application profile tables and of the widened
 * `account_events` (OxyHQ/oxy#2602), against a REAL Postgres through the application's
 * own pool: what the shipped DDL accepts and refuses, and what a delete takes with it.
 *
 * Every row carries random ids, so no assertion depends on a table being empty.
 */

import { randomUUID } from 'node:crypto';
import { eq, sql } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../../config/postgres';
import { accountEvents } from '../accountEvents';
import { appProfileSurfaces } from '../appProfileSurfaces';
import { appProfiles } from '../appProfiles';
import { applications } from '../applications';
import { users } from '../users';

jest.setTimeout(60_000);

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';

beforeAll(connectPostgres);
afterAll(closePostgres);

/** The SQLSTATE a driver error carries, walking drizzle's `cause` chain. */
function pgErrorCode(error: unknown): string | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code: unknown = Reflect.get(current, 'code');
    if (typeof code === 'string') return code;
  }
  return undefined;
}

async function rejectionCode(query: Promise<unknown>): Promise<string | undefined> {
  try {
    await query;
  } catch (error) {
    return pgErrorCode(error);
  }
  throw new Error('Expected the statement to be rejected by a constraint, but it succeeded.');
}

async function owner(): Promise<string> {
  const [row] = await getDb().insert(users).values({}).returning({ id: users.id });
  return row.id;
}

async function application(ownerId: string): Promise<string> {
  const [row] = await getDb()
    .insert(applications)
    .values({ name: `App ${randomUUID().slice(0, 8)}`, ownerAccountId: ownerId })
    .returning({ id: applications.id });
  return row.id;
}

/** A user, an application and nothing else. */
async function pair(): Promise<{ userId: string; applicationId: string }> {
  const userId = await owner();
  return { userId, applicationId: await application(userId) };
}

/** `app_profiles` columns by raw SQL, for values the typed schema would not let a test write. */
function insertRaw(
  userId: string,
  applicationId: string,
  columns: Record<string, string | number | null>,
  jsonLinks?: unknown,
) {
  const names = Object.keys(columns);
  const columnList = sql.raw(
    ['user_id', 'application_id', ...names, ...(jsonLinks === undefined ? [] : ['links'])].join(
      ', ',
    ),
  );
  const values = [
    sql`${userId}`,
    sql`${applicationId}`,
    ...names.map((name) => sql`${columns[name]}`),
    ...(jsonLinks === undefined ? [] : [sql`${JSON.stringify(jsonLinks)}::jsonb`]),
  ];
  return getDb().execute(
    sql`insert into app_profiles (${columnList}) values (${sql.join(values, sql`, `)})`,
  );
}

async function count(
  table: 'app_profiles' | 'app_profile_surfaces',
  where: string,
): Promise<number> {
  const rows = await getDb().execute<{ n: number }>(
    sql`select count(*)::int as n from ${sql.raw(table)} where ${sql.raw(where)}`,
  );
  return rows[0]?.n ?? 0;
}

describe('app_profile_surfaces', () => {
  it('accepts NULL bounds and the inclusive ends of both ranges', async () => {
    const { applicationId } = await pair();
    await expect(
      getDb().insert(appProfileSurfaces).values({ applicationId }),
    ).resolves.toBeDefined();
    const second = await pair();
    await expect(
      getDb()
        .insert(appProfileSurfaces)
        .values({ applicationId: second.applicationId, bioMaxLength: 5000, linksMax: 10 }),
    ).resolves.toBeDefined();
    const third = await pair();
    await expect(
      getDb()
        .insert(appProfileSurfaces)
        .values({ applicationId: third.applicationId, bioMaxLength: 1, linksMax: 1 }),
    ).resolves.toBeDefined();
  });

  it.each([0, -1, 5001])('refuses bio_max_length %i', async (bioMaxLength) => {
    const { applicationId } = await pair();
    expect(
      await rejectionCode(
        getDb().insert(appProfileSurfaces).values({ applicationId, bioMaxLength }),
      ),
    ).toBe(CHECK_VIOLATION);
  });

  it.each([0, -1, 11])('refuses links_max %i', async (linksMax) => {
    const { applicationId } = await pair();
    expect(
      await rejectionCode(getDb().insert(appProfileSurfaces).values({ applicationId, linksMax })),
    ).toBe(CHECK_VIOLATION);
  });

  it('defaults every field to unsupported', async () => {
    const { applicationId } = await pair();
    const [row] = await getDb().insert(appProfileSurfaces).values({ applicationId }).returning();
    expect(row).toMatchObject({
      supportsDisplayName: false,
      supportsAvatar: false,
      supportsBio: false,
      supportsLinks: false,
    });
  });

  it('is one row per application and needs a real application', async () => {
    const { applicationId } = await pair();
    await getDb().insert(appProfileSurfaces).values({ applicationId });
    expect(await rejectionCode(getDb().insert(appProfileSurfaces).values({ applicationId }))).toBe(
      UNIQUE_VIOLATION,
    );
    expect(
      await rejectionCode(
        getDb()
          .insert(appProfileSurfaces)
          .values({ applicationId: 'c'.repeat(24) }),
      ),
    ).toBe(FOREIGN_KEY_VIOLATION);
  });

  it('is deleted with its application', async () => {
    const { applicationId } = await pair();
    await getDb().insert(appProfileSurfaces).values({ applicationId });
    await getDb().delete(applications).where(eq(applications.id, applicationId));
    expect(await count('app_profile_surfaces', `application_id = '${applicationId}'`)).toBe(0);
  });
});

describe('app_profiles', () => {
  it('defaults to every field "oxy", version 1 and no cross-profile link', async () => {
    const { userId, applicationId } = await pair();
    const [row] = await getDb().insert(appProfiles).values({ userId, applicationId }).returning();
    expect(row).toMatchObject({
      displayNameSource: 'oxy',
      avatarSource: 'oxy',
      bioSource: 'oxy',
      linksSource: 'oxy',
      linkToOtherProfiles: false,
      version: 1,
      displayName: null,
      avatar: null,
      bio: null,
      links: null,
    });
  });

  it.each(['display_name_source', 'avatar_source', 'bio_source', 'links_source'])(
    'refuses an unknown %s',
    async (column) => {
      const { userId, applicationId } = await pair();
      expect(await rejectionCode(insertRaw(userId, applicationId, { [column]: 'both' }))).toBe(
        CHECK_VIOLATION,
      );
      expect(await rejectionCode(insertRaw(userId, applicationId, { [column]: '' }))).toBe(
        CHECK_VIOLATION,
      );
      await expect(insertRaw(userId, applicationId, { [column]: 'app' })).resolves.toBeDefined();
    },
  );

  it.each([0, -3])('refuses version %i', async (version) => {
    const { userId, applicationId } = await pair();
    expect(await rejectionCode(insertRaw(userId, applicationId, { version }))).toBe(
      CHECK_VIOLATION,
    );
  });

  it('accepts links that are NULL, empty, or an array of at most 10 entries', async () => {
    for (const links of [
      undefined,
      [],
      [{ url: 'https://a.example' }],
      Array.from({ length: 10 }, (_, i) => ({ url: `https://${i}.example` })),
    ]) {
      const { userId, applicationId } = await pair();
      await expect(insertRaw(userId, applicationId, {}, links)).resolves.toBeDefined();
    }
  });

  it('refuses links that are not an array, or have more than 10 entries', async () => {
    const eleven = Array.from({ length: 11 }, (_, i) => ({ url: `https://${i}.example` }));
    for (const links of [{ url: 'https://a.example' }, 'https://a.example', 7, true, eleven]) {
      const { userId, applicationId } = await pair();
      expect(await rejectionCode(insertRaw(userId, applicationId, {}, links))).toBe(
        CHECK_VIOLATION,
      );
    }
  });

  it('is one row per account per application, and an account may hold one in each application', async () => {
    const { userId, applicationId } = await pair();
    await getDb().insert(appProfiles).values({ userId, applicationId });
    expect(await rejectionCode(getDb().insert(appProfiles).values({ userId, applicationId }))).toBe(
      UNIQUE_VIOLATION,
    );
    const otherApplication = await application(userId);
    await expect(
      getDb().insert(appProfiles).values({ userId, applicationId: otherApplication }),
    ).resolves.toBeDefined();
  });

  it('needs a real account and a real application', async () => {
    const { userId, applicationId } = await pair();
    expect(
      await rejectionCode(
        getDb()
          .insert(appProfiles)
          .values({ userId: 'b'.repeat(24), applicationId }),
      ),
    ).toBe(FOREIGN_KEY_VIOLATION);
    expect(
      await rejectionCode(
        getDb()
          .insert(appProfiles)
          .values({ userId, applicationId: 'b'.repeat(24) }),
      ),
    ).toBe(FOREIGN_KEY_VIOLATION);
  });

  it("is deleted with its account, and only that account's rows", async () => {
    // The application belongs to a third account, so deleting `userId` removes nothing else.
    const { userId: appOwner, applicationId } = await pair();
    const userId = await owner();
    const bystander = await owner();
    await getDb()
      .insert(appProfiles)
      .values([
        { userId, applicationId },
        { userId: bystander, applicationId },
      ]);
    expect(appOwner).not.toBe(userId);

    await getDb().delete(users).where(eq(users.id, userId));

    expect(await count('app_profiles', `user_id = '${userId}'`)).toBe(0);
    expect(await count('app_profiles', `user_id = '${bystander}'`)).toBe(1);
  });

  it("is deleted with its application, and only that application's rows", async () => {
    const { userId, applicationId } = await pair();
    const otherApplication = await application(userId);
    await getDb()
      .insert(appProfiles)
      .values([
        { userId, applicationId },
        { userId, applicationId: otherApplication },
      ]);

    await getDb().delete(applications).where(eq(applications.id, applicationId));

    expect(await count('app_profiles', `application_id = '${applicationId}'`)).toBe(0);
    expect(await count('app_profiles', `application_id = '${otherApplication}'`)).toBe(1);
  });

  it('keeps no foreign key on avatar: it may name a not-yet-promoted upload', async () => {
    const { userId, applicationId } = await pair();
    await expect(
      getDb()
        .insert(appProfiles)
        .values({ userId, applicationId, avatar: 'upload-not-in-any-table', avatarSource: 'app' }),
    ).resolves.toBeDefined();
  });
});

describe('account_events: profile.updated', () => {
  async function eventRow(type: string, fields?: string[]) {
    const userId = randomUUID().replace(/-/g, '');
    return getDb().execute(
      fields === undefined
        ? sql`insert into account_events (id, type, user_id, retained) values (gen_random_uuid()::text, ${type}, ${userId}, false)`
        : sql`insert into account_events (id, type, user_id, retained, fields)
              values (gen_random_uuid()::text, ${type}, ${userId}, false, ${sql.raw(`ARRAY[${fields.map((f) => `'${f}'`).join(', ')}]::text[]`)})`,
    );
  }

  it('accepts profile.updated with its fields, and account.deleted with none', async () => {
    const userId = randomUUID().replace(/-/g, '');
    const [updated] = await getDb()
      .insert(accountEvents)
      .values({ type: 'profile.updated', userId, retained: false, fields: ['bio', 'displayName'] })
      .returning();
    expect(updated).toMatchObject({ type: 'profile.updated', fields: ['bio', 'displayName'] });

    const [deleted] = await getDb()
      .insert(accountEvents)
      .values({ type: 'account.deleted', userId, retained: true })
      .returning();
    expect(deleted.fields).toBeNull();
  });

  it('refuses an unknown event type', async () => {
    expect(await rejectionCode(eventRow('profile.deleted', ['bio']))).toBe(CHECK_VIOLATION);
    expect(await rejectionCode(eventRow('', undefined))).toBe(CHECK_VIOLATION);
    expect(await rejectionCode(eventRow('PROFILE.UPDATED', ['bio']))).toBe(CHECK_VIOLATION);
  });
});

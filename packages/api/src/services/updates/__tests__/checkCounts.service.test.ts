/**
 * Oxy Updates' check counter against real Postgres: one row per (application,
 * runtime version, update, day) incremented per check, nothing of the device
 * stored, and the public endpoint unable to multiply rows with values a real
 * device does not send.
 */
import { randomUUID } from 'node:crypto';
import { eq, getTableColumns } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../../config/postgres';
import { applications } from '../../../db/schema/applications';
import { updateCheckCounts } from '../../../db/schema/updateCheckCounts';
import { users } from '../../../db/schema/users';
import {
  listUpdateCheckCounts,
  recordUpdateCheck,
  UNKNOWN_UPDATE_ID,
  updateCheckKey,
} from '../checkCounts.service';

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

async function application(): Promise<string> {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const [row] = await getDb()
    .insert(applications)
    .values({ name: `OTA ${randomUUID()}`, ownerAccountId: owner.id })
    .returning({ id: applications.id });
  return row.id;
}

const today = () => new Date().toISOString().slice(0, 10);

describe('counting manifest checks', () => {
  it('adds each check to its (runtime, update, day) row, apart from other updates and apps', async () => {
    const app = await application();
    const other = await application();
    const old = randomUUID();
    const fresh = randomUUID();
    for (let i = 0; i < 3; i++)
      await recordUpdateCheck({
        applicationId: app,
        runtimeVersion: '1.3.0',
        currentUpdateId: old,
      });
    await recordUpdateCheck({
      applicationId: app,
      runtimeVersion: '1.3.0',
      currentUpdateId: fresh,
    });
    await recordUpdateCheck({
      applicationId: other,
      runtimeVersion: '1.3.0',
      currentUpdateId: old,
    });

    const counts = await listUpdateCheckCounts(app, 14);

    expect(counts).toEqual([
      { day: today(), runtimeVersion: '1.3.0', updateId: old, count: 3 },
      { day: today(), runtimeVersion: '1.3.0', updateId: fresh, count: 1 },
    ]);
  });

  it('stores nothing of the device: the columns are the key, the count and when it last moved', () => {
    expect(Object.keys(getTableColumns(updateCheckCounts)).sort()).toEqual(
      ['applicationId', 'count', 'day', 'id', 'lastAt', 'runtimeVersion', 'updateId'].sort(),
    );
  });

  it('counts a missing or malformed update id under one `unknown` row, and skips a runtime no app has', async () => {
    const app = await application();
    await recordUpdateCheck({ applicationId: app, runtimeVersion: '1.3.0' });
    await recordUpdateCheck({
      applicationId: app,
      runtimeVersion: '1.3.0',
      currentUpdateId: 'not-a-uuid',
    });
    await recordUpdateCheck({
      applicationId: app,
      runtimeVersion: 'x'.repeat(65),
      currentUpdateId: randomUUID(),
    });

    const rows = await getDb()
      .select()
      .from(updateCheckCounts)
      .where(eq(updateCheckCounts.applicationId, app));

    expect(rows.map((row) => [row.runtimeVersion, row.updateId, row.count])).toEqual([
      ['1.3.0', UNKNOWN_UPDATE_ID, 2],
    ]);
  });

  it('reads an update id in one spelling, whatever its case', () => {
    const id = randomUUID();
    expect(
      updateCheckKey({ runtimeVersion: ' 1.3.0 ', currentUpdateId: id.toUpperCase() }),
    ).toEqual({
      runtimeVersion: '1.3.0',
      updateId: id,
    });
  });

  it('goes with its application', async () => {
    const app = await application();
    await recordUpdateCheck({
      applicationId: app,
      runtimeVersion: '1.3.0',
      currentUpdateId: randomUUID(),
    });
    await getDb().delete(applications).where(eq(applications.id, app));
    expect(await listUpdateCheckCounts(app, 14)).toEqual([]);
  });
});

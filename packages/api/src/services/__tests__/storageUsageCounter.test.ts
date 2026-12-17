/**
 * `storage_account_usage` (migration 0284) against an oracle: the full sum over
 * `files`, `file_variants` and open holds that admission used to run. Writes go
 * straight to the tables, because the counter must hold for EVERY write path.
 */
import { randomUUID } from 'node:crypto';
import { eq, sql } from '@oxy.so/db/drizzle';
import { connectPostgres, closePostgres, getDb, type Transaction } from '../../config/postgres';
import {
  applications,
  files,
  fileVariants,
  storageAccountUsage,
  storageByteReservations,
} from '../../db/schema';
import { accessAccount, productAccessFixture } from '../__fixtures__/productAccessFixtures';
import {
  EMPTY_PRODUCT_BILLING_CATALOGUE,
  type ProductBillingCatalogue,
} from '../productBillingCatalogue.service';
import { insertFile, updateFile, upsertVariant } from '../fileRepository';
import {
  FREE_STORAGE_BYTES,
  reservedStorageBytes,
  uploadAdmittedVariant,
} from '../storageQuota.service';
import { backfillStorageUsage } from '../storageUsageBackfill.service';

let mockCatalogue: ProductBillingCatalogue = EMPTY_PRODUCT_BILLING_CATALOGUE;
jest.mock('../productBillingCatalogue.service', () => ({
  ...jest.requireActual('../productBillingCatalogue.service'),
  loadProductBillingCatalogue: () => Promise.resolve(mockCatalogue),
}));

jest.setTimeout(120_000);

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await closePostgres();
});
beforeEach(async () => {
  const f = await productAccessFixture();
  mockCatalogue = {
    ...EMPTY_PRODUCT_BILLING_CATALOGUE,
    products: f.products,
    storageAdapter: {
      productId: f.products[0].id,
      quotaKey: 'storage_bytes',
      unit: 'byte',
      legacyCombination: 'maximum',
      unadmittedPhysicalPaths: 'refuse',
    },
  };
});

/** The definition of what an account stores, computed the slow and obvious way. */
async function oracle(account: string): Promise<number> {
  const [row] = await getDb().execute<{ bytes: string }>(sql`
    with owned as (
      select f.* from files f
       where (f.owner_user_id = ${account} or f.owner_application_id in (
               select a.id from applications a
                where a.owner_account_id = ${account} and a.type = 'third_party'))
         and f.status in ('active', 'trash', 'blocked')
    )
    select (
      coalesce((select sum(o.size + coalesce((select sum(v.size) from file_variants v
                 where v.file_id = o.id), 0)) from owned o), 0)
      + coalesce((select sum(r.size) from storage_byte_reservations r
          where r.account_id = ${account} and r.cleaned_at is null
            and not exists (select 1 from owned o where o.sha256 = r.sha256 and (
                  (o.storage_key = r.object_key and o.size = r.size)
                  or exists (select 1 from file_variants v where v.file_id = o.id
                              and v.key = r.object_key and v.size = r.size)))), 0)
    )::bigint as bytes`);
  return Number(row.bytes);
}

/** The counter as the triggers left it: no reconcile on the way. */
async function counter(account: string): Promise<number> {
  const [row] = await getDb()
    .select()
    .from(storageAccountUsage)
    .where(eq(storageAccountUsage.accountId, account));
  return row ? row.fileBytes + row.pendingBytes : 0;
}

const markBackfilled = (account: string) =>
  getDb().execute(sql`select storage_usage_reconcile(${account})`);

const hash = (n: number) => `${n}`.padStart(2, '0').repeat(32);

async function application(ownerAccountId: string, type: 'third_party' | 'first_party') {
  const [row] = await getDb()
    .insert(applications)
    .values({ name: `counter-${randomUUID()}`, ownerAccountId, type })
    .returning();
  return row.id;
}

function row(
  ownerUserId: string,
  size: number,
  sha256 = randomUUID().replaceAll('-', '').repeat(2),
) {
  return {
    sha256,
    size,
    mime: 'text/plain',
    ext: 'txt',
    ownerUserId,
    status: 'active' as const,
    storageKey: `synthetic/${randomUUID()}`,
    originalName: 'fixture.txt',
  };
}

it('matches the full sum after every step of a randomized run over every write path', async () => {
  const a = await accessAccount();
  const b = await accessAccount();
  const third = await application(a, 'third_party');
  const first = await application(b, 'first_party');
  await markBackfilled(a);
  await markBackfilled(b);

  let seed = 20261203;
  const random = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const pick = <T>(values: T[]): T => values[random(values.length)];
  const owners = () =>
    pick([
      { ownerUserId: a, ownerApplicationId: null, systemOwner: null },
      { ownerUserId: b, ownerApplicationId: null, systemOwner: null },
      { ownerUserId: null, ownerApplicationId: third, systemOwner: null },
      { ownerUserId: null, ownerApplicationId: first, systemOwner: null },
      { ownerUserId: null, ownerApplicationId: null, systemOwner: '__stickers__' as const },
    ]);
  const shas = [1, 2, 3].map(hash);
  const keys = [1, 2, 3].map((n) => `synthetic/shared/${n}-${randomUUID()}`);
  const sizes = [3, 7];
  const statuses = ['active', 'trash', 'blocked', 'deleted'] as const;
  const performed = new Map<string, number>();

  for (let step = 0; step < 900; step++) {
    const allFiles = await getDb().select().from(files);
    const allVariants = await getDb().select().from(fileVariants);
    const allHolds = await getDb().select().from(storageByteReservations);
    const mine = allFiles.filter(
      (f) =>
        [a, b].includes(f.ownerUserId ?? '') || [third, first].includes(f.ownerApplicationId ?? ''),
    );
    const file = mine.length ? pick(mine) : undefined;
    const variant = pick(allVariants.filter((v) => mine.some((f) => f.id === v.fileId)).concat());
    const hold = pick(allHolds.filter((h) => [a, b].includes(h.accountId)).concat());
    const operation = pick([
      'insert file',
      'insert file',
      'insert file',
      'insert variant',
      'insert variant',
      'insert hold',
      'insert hold',
      'status',
      'size',
      'owner',
      'key',
      'hash',
      'delete file',
      'delete variant',
      'variant size',
      'variant key',
      'clean hold',
      'delete hold',
      'application type',
      'application owner',
    ]);
    const db = getDb();
    try {
      if (operation === 'insert file')
        await db.insert(files).values({
          ...row(a, pick(sizes), pick(shas)),
          ...owners(),
          storageKey: pick(keys),
        });
      else if (operation === 'insert variant' && file)
        await db.insert(fileVariants).values({
          fileId: file.id,
          type: `t${random(4)}`,
          key: pick(keys),
          size: pick([null, ...sizes]),
        });
      else if (operation === 'insert hold') {
        // Mostly a hold for an object that exists (or is about to): random
        // values alone almost never match one exactly.
        const child = variant ?? undefined;
        const parent = child ? mine.find((f) => f.id === child.fileId) : file;
        const target =
          parent && random(4)
            ? {
                sha256: parent.sha256,
                objectKey: child && random(2) ? child.key : parent.storageKey,
                size: child && random(2) ? (child.size ?? 0) : parent.size,
              }
            : { sha256: pick(shas), objectKey: pick(keys), size: pick(sizes) };
        await db.insert(storageByteReservations).values({
          accountId: pick([a, b]),
          ...target,
          kind: 'server',
          recoverAfter: new Date(Date.now() + 60_000),
        });
      } else if (operation === 'status' && file)
        await db
          .update(files)
          .set({ status: pick([...statuses]) })
          .where(eq(files.id, file.id));
      else if (operation === 'size' && file)
        await db
          .update(files)
          .set({ size: pick(sizes) })
          .where(eq(files.id, file.id));
      else if (operation === 'owner' && file)
        await db.update(files).set(owners()).where(eq(files.id, file.id));
      else if (operation === 'key' && file)
        await db
          .update(files)
          .set({ storageKey: pick(keys) })
          .where(eq(files.id, file.id));
      else if (operation === 'hash' && file)
        await db
          .update(files)
          .set({ sha256: pick(shas) })
          .where(eq(files.id, file.id));
      else if (operation === 'delete file' && file && random(2))
        await db.delete(files).where(eq(files.id, file.id));
      else if (operation === 'delete variant' && variant)
        await db.delete(fileVariants).where(eq(fileVariants.id, variant.id));
      else if (operation === 'variant size' && variant)
        await db
          .update(fileVariants)
          .set({ size: pick([null, ...sizes]) })
          .where(eq(fileVariants.id, variant.id));
      else if (operation === 'variant key' && variant)
        await db
          .update(fileVariants)
          .set({ key: pick(keys) })
          .where(eq(fileVariants.id, variant.id));
      else if (operation === 'clean hold' && hold)
        await db
          .update(storageByteReservations)
          .set({ cleanedAt: hold.cleanedAt ? null : new Date() })
          .where(eq(storageByteReservations.id, hold.id));
      else if (operation === 'delete hold' && hold)
        await db.delete(storageByteReservations).where(eq(storageByteReservations.id, hold.id));
      else if (operation === 'application type')
        await db
          .update(applications)
          .set({ type: pick(['third_party', 'first_party'] as const) })
          .where(eq(applications.id, pick([third, first])));
      else if (operation === 'application owner')
        await db
          .update(applications)
          .set({ ownerAccountId: pick([a, b]) })
          .where(eq(applications.id, pick([third, first])));
      else continue;
      performed.set(operation, (performed.get(operation) ?? 0) + 1);
    } catch (error) {
      // A unique live claim or hold key already taken: the write did not happen.
      if (!/duplicate key|23505/.test(`${(error as { cause?: unknown }).cause}`)) throw error;
    }
    const seen = [await counter(a), await counter(b)];
    const truth = [await oracle(a), await oracle(b)];
    expect({ step, operation, usage: seen }).toEqual({ step, operation, usage: truth });
  }
  expect(performed.size).toBe(16); // every kind of write happened

  // A reconcile of a maintained row changes nothing.
  for (const account of [a, b]) {
    const before = await counter(account);
    await markBackfilled(account);
    expect(await counter(account)).toBe(before);
  }
});

it('counts a hold once: until its row or rendition arrives, and again if that goes', async () => {
  const account = await accessAccount();
  await markBackfilled(account);
  const hold = (sha256: string, objectKey: string, size: number) =>
    getDb()
      .insert(storageByteReservations)
      .values({
        accountId: account,
        sha256,
        objectKey,
        size,
        kind: 'server',
        recoverAfter: new Date(Date.now() + 60_000),
      });
  const check = async (expected: number) => {
    expect(await counter(account)).toBe(expected);
    expect(await oracle(account)).toBe(expected);
  };
  // The order of every upload: the hold first, then the row that stores it.
  const upload = row(account, 50);
  await hold(upload.sha256, upload.storageKey, 50);
  await check(50);
  const file = await insertFile(upload);
  await check(50);
  await hold(upload.sha256, 'synthetic/rendition', 8);
  await check(58);
  await upsertVariant(file.id, { type: 'thumb', key: 'synthetic/rendition', size: 8 });
  await check(58);
  // A trashed row still stores its bytes; a deleted one leaves the holds open.
  await updateFile(file.id, { status: 'trash' });
  await check(58);
  await updateFile(file.id, { status: 'deleted' });
  await check(58);
  await getDb()
    .delete(storageByteReservations)
    .where(eq(storageByteReservations.accountId, account));
  await check(0);
});

it('stays exact under concurrent writers to one account', async () => {
  const account = await accessAccount();
  await markBackfilled(account);
  const written = await Promise.all(
    Array.from({ length: 24 }, async (_, i) => {
      const file = await insertFile(row(account, 10 + i));
      await Promise.all([
        upsertVariant(file.id, { type: 'thumb', key: `synthetic/${file.id}/t`, size: 3 }),
        upsertVariant(file.id, { type: 'w320', key: `synthetic/${file.id}/w`, size: 5 }),
      ]);
      if (i % 3 === 0) await updateFile(file.id, { status: 'trash' });
      if (i % 4 === 0) await updateFile(file.id, { status: 'deleted' });
      return file;
    }),
  );
  expect(written).toHaveLength(24);
  expect(await counter(account)).toBe(await oracle(account));
});

it('reconciles a row it never computed before admitting against it', async () => {
  const account = await accessAccount();
  await insertFile(row(account, FREE_STORAGE_BYTES - 5));
  // What an account looked like before the triggers were installed.
  await getDb().delete(storageAccountUsage).where(eq(storageAccountUsage.accountId, account));
  await expect(insertFile(row(account, 6))).rejects.toMatchObject({
    code: 'STORAGE_QUOTA_EXCEEDED',
  });
  await getDb().delete(storageAccountUsage).where(eq(storageAccountUsage.accountId, account));
  // A row holding only later changes (negative here) is not trusted either.
  await getDb().insert(storageAccountUsage).values({ accountId: account, fileBytes: -100 });
  expect(await reservedStorageBytes(getDb(), account)).toBe(BigInt(FREE_STORAGE_BYTES - 5));
  await expect(insertFile(row(account, 5))).resolves.toBeDefined();
});

it('backfills every account that stores bytes, and repairs with `all`', async () => {
  const accounts = [await accessAccount(), await accessAccount(), await accessAccount()];
  for (const [i, account] of accounts.entries()) await insertFile(row(account, 100 + i));
  for (const account of accounts)
    await getDb().delete(storageAccountUsage).where(eq(storageAccountUsage.accountId, account));
  const first = await backfillStorageUsage({ batch: 2, concurrency: 2 });
  expect(first.failed).toBe(0);
  for (const [i, account] of accounts.entries()) expect(await counter(account)).toBe(100 + i);

  await getDb()
    .update(storageAccountUsage)
    .set({ fileBytes: 1 })
    .where(eq(storageAccountUsage.accountId, accounts[0]));
  await backfillStorageUsage();
  expect(await counter(accounts[0])).toBe(1); // a computed row is left alone
  await backfillStorageUsage({ all: true });
  expect(await counter(accounts[0])).toBe(100);
});

it('does not lose a write that is open while an account is reconciled', async () => {
  const account = await accessAccount();
  await insertFile(row(account, 100));
  let release!: () => void;
  let wrote!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    wrote = resolve;
  });
  const writer = getDb().transaction(async (tx: Transaction) => {
    await tx.insert(files).values(row(account, 7));
    wrote();
    await held;
  });
  await started;
  const reconcile = markBackfilled(account);
  await new Promise((resolve) => setTimeout(resolve, 100));
  release();
  await Promise.all([writer, reconcile]);
  expect(await counter(account)).toBe(107);
});

it('writes a rendition with no usage or file row locked, and settles its hold', async () => {
  const account = await accessAccount();
  const file = await insertFile(row(account, 10));
  const remove = jest.fn(async () => undefined);
  const stored = await uploadAdmittedVariant(
    file,
    { type: 'thumb', key: 'synthetic/thumb', size: 4 },
    async () => {
      await getDb().transaction(async (tx) => {
        await tx.execute(sql`select 1 from files where id = ${file.id} for update nowait`);
        await tx.execute(
          sql`select 1 from storage_account_usage where account_id = ${account} for update nowait`,
        );
      });
      // Admitted before the object exists.
      expect(await reservedStorageBytes(getDb(), account)).toBe(BigInt(14));
    },
    remove,
  );
  expect(stored.key).toMatch(/^synthetic\/thumb\./);
  expect(remove).not.toHaveBeenCalled();
  expect(await counter(account)).toBe(14);
  expect(await oracle(account)).toBe(14);
});

it('removes the object and frees the hold when the file goes away during the PUT', async () => {
  const account = await accessAccount();
  const file = await insertFile(row(account, 10));
  const remove = jest.fn(async () => undefined);
  await expect(
    uploadAdmittedVariant(
      file,
      { type: 'thumb', key: 'synthetic/thumb', size: 4 },
      async () => {
        await updateFile(file.id, { status: 'deleted' });
      },
      remove,
    ),
  ).rejects.toMatchObject({ code: 'STORAGE_FILE_CHANGED' });
  expect(remove).toHaveBeenCalledTimes(1);
  expect(await counter(account)).toBe(0);
  expect(await oracle(account)).toBe(0);
});

/**
 * Shared Oxy storage with Oxy One quotas, against a REAL Postgres.
 *
 * Pins the rules `storageQuota.service.ts` documents: the advertised decimal
 * quotas per plan, the 2 GB free allowance for new accounts versus the 15 GiB
 * kept by accounts created before the cutover, the go-live transition ceiling,
 * and the 30-day downgrade grace (no deletion, uploads blocked only after it,
 * refund fence respected).
 */
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { eq } from 'drizzle-orm';
import type { ProductOffer } from '@oxy.so/contracts';
import { connectPostgres, closePostgres, getDb } from '../../config/postgres';
import { files, users } from '../../db/schema';
import type { AuthRequest } from '../../middleware/auth';
import { productAccessFixture } from '../__fixtures__/productAccessFixtures';
import {
  EMPTY_PRODUCT_BILLING_CATALOGUE,
  type ProductBillingCatalogue,
} from '../productBillingCatalogue.service';
import { insertFile, updateFile } from '../fileRepository';
import {
  assertPhysicalStoragePathSupported,
  ensureStorageProductRegistered,
  FREE_STORAGE_BYTES,
  GRANDFATHERED_FREE_STORAGE_BYTES,
  legacyStorageLimit,
  freeStorageBytes,
  STORAGE_DOWNGRADE_GRACE_MS,
  STORAGE_FREE_TIER_CUTOVER,
  STORAGE_GB,
  STORAGE_TRANSITION_ENDS_AT,
  storageCapacity,
  storageCapacityDetail,
  TRANSITION_STORAGE_FACTOR,
} from '../storageQuota.service';
import {
  readLapsedQuotaGrace,
  recordProductAccessPeriod,
  registerProductAccessConfiguration,
  revokeProductAccessGrant,
} from '../productAccessPersistence.service';
import { getStorageUsage } from '../../controllers/storage.controller';

let mockCatalogue: ProductBillingCatalogue = EMPTY_PRODUCT_BILLING_CATALOGUE;
jest.mock('../productBillingCatalogue.service', () => ({
  ...jest.requireActual('../productBillingCatalogue.service'),
  loadProductBillingCatalogue: () => Promise.resolve(mockCatalogue),
}));
jest.mock('../../queue/assetVariants.queue', () => ({
  enqueueAssetVariantGeneration: jest.fn(async () => undefined),
}));

const DAY = 86_400_000;
type Fixture = Awaited<ReturnType<typeof productAccessFixture>>;
let f: Fixture;
let owner: string;
let adapterProductId: string;

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await closePostgres();
});
beforeEach(async () => {
  f = await productAccessFixture();
  owner = f.beneficiary;
  adapterProductId = f.products[0].id;
  mockCatalogue = {
    ...EMPTY_PRODUCT_BILLING_CATALOGUE,
    products: f.products,
    storageAdapter: {
      productId: adapterProductId,
      quotaKey: 'storage_bytes',
      unit: 'byte',
      legacyCombination: 'maximum',
      unadmittedPhysicalPaths: 'refuse',
    },
  };
});

function original(size: number, ownerUserId = owner) {
  return {
    sha256: randomUUID().replaceAll('-', '').padEnd(64, 'a'),
    size,
    mime: 'text/plain',
    ext: 'txt',
    ownerUserId,
    status: 'active' as const,
    storageKey: 'synthetic/' + randomUUID(),
    originalName: 'fixture.txt',
  };
}

/** An individual offer granting `bytes` of storage, and a paid period of it. */
async function grantStorage(
  bytes: number,
  period: { start: Date; end: Date },
  options: { status?: 'active' | 'canceled'; observedAt?: Date } = {},
) {
  const offer: ProductOffer = {
    schemaVersion: 1,
    id: randomUUID(),
    version: 1,
    kind: 'individual',
    benefits: [
      {
        kind: 'quota',
        productId: adapterProductId,
        key: 'storage_bytes',
        unit: 'byte',
        included: bytes,
        combination: 'maximum',
      },
    ],
  };
  await registerProductAccessConfiguration({ products: f.products, offers: [offer] });
  const input = f.input(offer);
  const window = { start: period.start.toISOString(), end: period.end.toISOString() };
  input.source = {
    ...input.source,
    status: options.status ?? 'active',
    period: window,
  };
  input.segment = { ...input.segment, period: window };
  if (options.observedAt) input.providerObservedAt = options.observedAt;
  const { grantIds } = await recordProductAccessPeriod({
    ...input,
    allowHistoricalPaidSegment: true,
  });
  return { grantIds, input };
}

/** A paid period that ended `daysAgo` days ago (the source was active until then). */
function endedDaysAgo(daysAgo: number, lengthDays = 30) {
  const end = new Date(Date.now() - daysAgo * DAY);
  return { start: new Date(end.getTime() - lengthDays * DAY), end };
}
function currentPeriod() {
  return { start: new Date(Date.now() - DAY), end: new Date(Date.now() + 29 * DAY) };
}

describe('free allowance', () => {
  it('is the advertised 2 GB (decimal) for an account created after the cutover', async () => {
    expect(FREE_STORAGE_BYTES).toBe(2_000_000_000);
    expect(freeStorageBytes(STORAGE_FREE_TIER_CUTOVER)).toBe(FREE_STORAGE_BYTES);
    const detail = await storageCapacityDetail(getDb(), owner, mockCatalogue);
    expect(detail).toMatchObject({
      limitBytes: FREE_STORAGE_BYTES,
      standingBytes: FREE_STORAGE_BYTES,
      entitledBytes: 0,
      downgradeGraceBytes: 0,
      transitionBytes: 0,
    });
  });

  it('keeps the legacy 15 GiB for an account created before the cutover', async () => {
    expect(GRANDFATHERED_FREE_STORAGE_BYTES).toBe(16_106_127_360);
    await getDb()
      .update(users)
      .set({ createdAt: new Date('2026-03-01T00:00:00Z') })
      .where(eq(users.id, owner));
    const detail = await storageCapacityDetail(getDb(), owner, mockCatalogue, new Date());
    expect(detail.standingBytes).toBe(GRANDFATHERED_FREE_STORAGE_BYTES);
    expect(freeStorageBytes(new Date('2026-12-02T23:59:59Z'))).toBe(
      GRANDFATHERED_FREE_STORAGE_BYTES,
    );
    // An unknown creation instant never shrinks an account.
    expect(freeStorageBytes(null)).toBe(GRANDFATHERED_FREE_STORAGE_BYTES);
  });

  it('never lowers a legacy paid plan below its own limit', () => {
    expect(legacyStorageLimit('pro', STORAGE_FREE_TIER_CUTOVER)).toBe(2 * 1024 ** 4);
    expect(legacyStorageLimit('business', STORAGE_FREE_TIER_CUTOVER)).toBe(5 * 1024 ** 4);
    expect(legacyStorageLimit('basic', STORAGE_FREE_TIER_CUTOVER)).toBe(FREE_STORAGE_BYTES);
  });

  it('is unchanged by the adapter being off (display only, nothing enforced)', async () => {
    mockCatalogue = EMPTY_PRODUCT_BILLING_CATALOGUE;
    expect(await storageCapacity(getDb(), owner, mockCatalogue)).toBe(FREE_STORAGE_BYTES);
    await expect(insertFile(original(FREE_STORAGE_BYTES * 3))).resolves.toBeDefined();
  });
});

describe('Oxy One plan quotas', () => {
  it.each([
    ['Go', 20],
    ['Pro', 100],
    ['Max', 500],
    ['Ultra', 2000],
  ])('%s grants exactly %i GB (decimal) from the ledger', async (_plan, gb) => {
    await grantStorage(gb * STORAGE_GB, currentPeriod());
    const detail = await storageCapacityDetail(getDb(), owner, mockCatalogue);
    expect(detail.entitledBytes).toBe(gb * 1_000_000_000);
    expect(detail.limitBytes).toBe(gb * 1_000_000_000);
    expect(detail.downgradeGraceBytes).toBe(0);
  });

  it('admits uploads up to the plan quota and refuses the byte after', async () => {
    await grantStorage(20 * STORAGE_GB, currentPeriod());
    await insertFile(original(20 * STORAGE_GB));
    await expect(insertFile(original(1))).rejects.toMatchObject({ code: 'STORAGE_QUOTA_EXCEEDED' });
  });

  it('ignores a quota in another unit, failing closed', async () => {
    const offer: ProductOffer = {
      schemaVersion: 1,
      id: randomUUID(),
      version: 1,
      kind: 'individual',
      benefits: [
        {
          kind: 'quota',
          productId: adapterProductId,
          key: 'storage_bytes',
          unit: 'gigabyte',
          included: 100,
          combination: 'maximum',
        },
      ],
    };
    await registerProductAccessConfiguration({ products: f.products, offers: [offer] });
    await recordProductAccessPeriod(f.input(offer));
    await expect(storageCapacityDetail(getDb(), owner, mockCatalogue)).rejects.toMatchObject({
      code: 'STORAGE_ENTITLEMENT_CONFLICT',
    });
  });
});

describe('go-live transition for grandfathered accounts', () => {
  beforeEach(async () => {
    await getDb()
      .update(users)
      .set({ createdAt: new Date('2026-03-01T00:00:00Z') })
      .where(eq(users.id, owner));
  });

  it('lets a grandfathered account that already holds more grow to twice its floor, until the window ends', async () => {
    const during = await storageCapacityDetail(
      getDb(),
      owner,
      mockCatalogue,
      new Date('2026-12-10T00:00:00Z'),
    );
    expect(during.standingBytes).toBe(GRANDFATHERED_FREE_STORAGE_BYTES);
    expect(during.limitBytes).toBe(GRANDFATHERED_FREE_STORAGE_BYTES * TRANSITION_STORAGE_FACTOR);
    expect(during.transitionEndsAt).toEqual(STORAGE_TRANSITION_ENDS_AT);

    const after = await storageCapacityDetail(
      getDb(),
      owner,
      mockCatalogue,
      new Date(STORAGE_TRANSITION_ENDS_AT.getTime() + 1),
    );
    expect(after.limitBytes).toBe(GRANDFATHERED_FREE_STORAGE_BYTES);
    expect(after.transitionBytes).toBe(0);
    expect(after.transitionEndsAt).toBeNull();
  });

  it('does not give the transition ceiling to an account created after the cutover', async () => {
    const fresh = (await productAccessFixture()).payer;
    const detail = await storageCapacityDetail(
      getDb(),
      fresh,
      mockCatalogue,
      new Date('2026-12-10T00:00:00Z'),
    );
    expect(detail.limitBytes).toBe(FREE_STORAGE_BYTES);
    expect(detail.transitionBytes).toBe(0);
  });
});

describe('downgrade grace', () => {
  it('keeps the previous quota for 30 days after it lapses, then falls to the standing quota', async () => {
    await grantStorage(100 * STORAGE_GB, endedDaysAgo(10));
    const inside = await storageCapacityDetail(getDb(), owner, mockCatalogue);
    expect(inside.entitledBytes).toBe(0);
    expect(inside.standingBytes).toBe(FREE_STORAGE_BYTES);
    expect(inside.downgradeGraceBytes).toBe(100 * STORAGE_GB);
    expect(inside.limitBytes).toBe(100 * STORAGE_GB);
    const lapsedAt = Date.now() - 10 * DAY;
    expect(
      Math.abs((inside.downgradeGraceEndsAt?.getTime() ?? 0) - (lapsedAt + 30 * DAY)),
    ).toBeLessThan(5_000);

    const past = await storageCapacityDetail(
      getDb(),
      owner,
      mockCatalogue,
      new Date(Date.now() + 21 * DAY),
    );
    expect(past.limitBytes).toBe(FREE_STORAGE_BYTES);
    expect(past.downgradeGraceBytes).toBe(0);
    expect(past.downgradeGraceEndsAt).toBeNull();
  });

  it('gives no grace for a period that lapsed more than 30 days ago', async () => {
    await grantStorage(100 * STORAGE_GB, endedDaysAgo(31));
    const detail = await storageCapacityDetail(getDb(), owner, mockCatalogue);
    expect(detail.limitBytes).toBe(FREE_STORAGE_BYTES);
    expect(detail.downgradeGraceBytes).toBe(0);
    expect(STORAGE_DOWNGRADE_GRACE_MS).toBe(30 * DAY);
  });

  it('on a downgrade, grace holds the larger lapsed quota while the new one is already in force', async () => {
    await grantStorage(100 * STORAGE_GB, endedDaysAgo(5));
    await grantStorage(20 * STORAGE_GB, currentPeriod());
    const detail = await storageCapacityDetail(getDb(), owner, mockCatalogue);
    expect(detail.entitledBytes).toBe(20 * STORAGE_GB);
    expect(detail.standingBytes).toBe(20 * STORAGE_GB);
    expect(detail.downgradeGraceBytes).toBe(100 * STORAGE_GB);
    expect(detail.limitBytes).toBe(100 * STORAGE_GB);
  });

  it('a renewal is not a downgrade: the lapsed period of the same quota adds nothing', async () => {
    await grantStorage(20 * STORAGE_GB, endedDaysAgo(2));
    await grantStorage(20 * STORAGE_GB, currentPeriod());
    const detail = await storageCapacityDetail(getDb(), owner, mockCatalogue);
    expect(detail.limitBytes).toBe(20 * STORAGE_GB);
    expect(detail.downgradeGraceBytes).toBe(0);
    expect(detail.downgradeGraceEndsAt).toBeNull();
  });

  it('a cancelled source lapses when the provider last reported it, not at its original end', async () => {
    const period = { start: new Date(Date.now() - 20 * DAY), end: new Date(Date.now() + 10 * DAY) };
    await grantStorage(100 * STORAGE_GB, period, {
      status: 'canceled',
      observedAt: new Date(Date.now() - 3 * DAY),
    });
    const detail = await storageCapacityDetail(getDb(), owner, mockCatalogue);
    expect(detail.entitledBytes).toBe(0);
    expect(detail.downgradeGraceBytes).toBe(100 * STORAGE_GB);
    expect(
      Math.abs((detail.downgradeGraceEndsAt?.getTime() ?? 0) - (Date.now() + 27 * DAY)),
    ).toBeLessThan(5_000);
  });

  it('honours the refund fence: a revoked grant gives no grace', async () => {
    const { grantIds } = await grantStorage(100 * STORAGE_GB, endedDaysAgo(5));
    expect((await storageCapacityDetail(getDb(), owner, mockCatalogue)).limitBytes).toBe(
      100 * STORAGE_GB,
    );
    for (const grantId of grantIds)
      await revokeProductAccessGrant({
        grantId,
        productId: adapterProductId,
        revokedAt: new Date(),
      });
    const detail = await storageCapacityDetail(getDb(), owner, mockCatalogue);
    expect(detail.limitBytes).toBe(FREE_STORAGE_BYTES);
    expect(
      await readLapsedQuotaGrace(
        owner,
        adapterProductId,
        { key: 'storage_bytes', unit: 'byte' },
        STORAGE_DOWNGRADE_GRACE_MS,
      ),
    ).toBeNull();
  });

  it('never deletes: over quota after grace blocks only growth, not reads, deletes or smaller writes', async () => {
    // An account that holds 5 GB against a 2 GB allowance (stored while the adapter was off).
    const adapter = mockCatalogue.storageAdapter;
    mockCatalogue = { ...mockCatalogue, storageAdapter: null };
    const big = await insertFile(original(5 * STORAGE_GB));
    mockCatalogue = { ...mockCatalogue, storageAdapter: adapter };

    // Grace from a plan that lapsed 10 days ago: 10 GB admits more, up to that plan.
    const { grantIds } = await grantStorage(10 * STORAGE_GB, endedDaysAgo(10));
    await expect(insertFile(original(4 * STORAGE_GB))).resolves.toBeDefined();
    await expect(insertFile(original(2 * STORAGE_GB))).rejects.toMatchObject({
      code: 'STORAGE_QUOTA_EXCEEDED',
    });

    // The same account once the grace is over (the lapsed grant revoked stands in for time
    // passing: a 31-day-old lapse is covered by "gives no grace" above).
    for (const grantId of grantIds)
      await revokeProductAccessGrant({
        grantId,
        productId: adapterProductId,
        revokedAt: new Date(),
      });
    await expect(insertFile(original(1))).rejects.toMatchObject({ code: 'STORAGE_QUOTA_EXCEEDED' });
    // Nothing is deleted, shrinking is allowed, and a metadata-only edit still works.
    expect(
      (await getDb().select().from(files).where(eq(files.ownerUserId, owner))).length,
    ).toBeGreaterThanOrEqual(2);
    await expect(updateFile(big.id, { originalName: 'renamed.txt' })).resolves.toBeDefined();
    await expect(updateFile(big.id, { size: 4 * STORAGE_GB })).resolves.toBeDefined();
    await updateFile(big.id, { status: 'deleted' });
  });
});

describe('storage usage response', () => {
  async function usage(userId: string) {
    let body: Record<string, unknown> | undefined;
    const res = {
      json: (value: Record<string, unknown>) => {
        body = value;
        return res;
      },
      status: () => res,
    } as unknown as Response;
    await getStorageUsage({ user: { id: userId } } as unknown as AuthRequest, res);
    return body as {
      totalLimitBytes: number;
      reservedBytes: string | null;
      quota: {
        standingBytes: number;
        enforcedBytes: number;
        overQuota: boolean;
        uploadsBlocked: boolean;
        graceKind: string | null;
        graceEndsAt: string | null;
      };
    };
  }

  it('shows the owned quota, and the over-quota and grace state, without deleting anything', async () => {
    const adapter = mockCatalogue.storageAdapter;
    mockCatalogue = { ...mockCatalogue, storageAdapter: null };
    await insertFile(original(5 * STORAGE_GB));
    mockCatalogue = { ...mockCatalogue, storageAdapter: adapter };

    const blocked = await usage(owner);
    expect(blocked.totalLimitBytes).toBe(FREE_STORAGE_BYTES);
    expect(blocked.quota).toMatchObject({
      standingBytes: FREE_STORAGE_BYTES,
      enforcedBytes: FREE_STORAGE_BYTES,
      overQuota: true,
      uploadsBlocked: true,
      graceKind: null,
      graceEndsAt: null,
    });

    await grantStorage(100 * STORAGE_GB, endedDaysAgo(10));
    const inGrace = await usage(owner);
    expect(inGrace.totalLimitBytes).toBe(FREE_STORAGE_BYTES);
    expect(inGrace.quota).toMatchObject({
      enforcedBytes: 100 * STORAGE_GB,
      overQuota: true,
      uploadsBlocked: false,
      graceKind: 'downgrade',
    });
    expect(Date.parse(inGrace.quota.graceEndsAt ?? '')).toBeGreaterThan(Date.now() + 19 * DAY);
  });
});

describe('physical paths without a byte reservation', () => {
  it('refuses them by default and runs them when the adapter says allow', async () => {
    await expect(assertPhysicalStoragePathSupported(owner, 'HLS')).rejects.toMatchObject({
      code: 'STORAGE_PHYSICAL_PATH_UNAVAILABLE',
    });
    const adapter = mockCatalogue.storageAdapter;
    if (!adapter) throw new Error('fixture adapter missing');
    mockCatalogue = {
      ...mockCatalogue,
      storageAdapter: { ...adapter, unadmittedPhysicalPaths: 'allow' },
    };
    await expect(assertPhysicalStoragePathSupported(owner, 'HLS')).resolves.toBeUndefined();
  });
});

describe('storage product registration', () => {
  it('registers the adapter product once, idempotently, and then reads capacity', async () => {
    const product = {
      schemaVersion: 1 as const,
      id: `oxy_one_${randomUUID().slice(0, 8)}`,
      ownerAccountId: f.owner,
      applicationId: f.app.id,
    };
    const catalogue: ProductBillingCatalogue = {
      ...EMPTY_PRODUCT_BILLING_CATALOGUE,
      products: [product],
      storageAdapter: {
        productId: product.id,
        quotaKey: 'storage_bytes',
        unit: 'byte',
        legacyCombination: 'maximum',
        unadmittedPhysicalPaths: 'refuse',
      },
    };
    // Unregistered: capacity fails closed, which is exactly why boot registers it.
    await expect(storageCapacity(getDb(), owner, catalogue)).rejects.toBeDefined();
    expect(await ensureStorageProductRegistered(catalogue)).toBe('registered');
    expect(await ensureStorageProductRegistered(catalogue)).toBe('registered');
    expect(await storageCapacity(getDb(), owner, catalogue)).toBe(FREE_STORAGE_BYTES);
  });

  it('refuses a product that differs from the registered one, and does nothing when unconfigured', async () => {
    const other = (await productAccessFixture()).owner;
    const catalogue: ProductBillingCatalogue = {
      ...mockCatalogue,
      products: [{ ...f.products[0], ownerAccountId: other }],
    };
    expect(await ensureStorageProductRegistered(catalogue)).toBe('failed');
    expect(await ensureStorageProductRegistered(EMPTY_PRODUCT_BILLING_CATALOGUE)).toBe(
      'unconfigured',
    );
  });
});

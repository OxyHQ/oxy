/**
 * Identity signals against a real Postgres: what is derived, what is sent, what
 * is taken back, retries, and the backfill. The call to CrowdSource is injected.
 */

import { randomUUID } from 'node:crypto';
import { CrowdSourceApiError } from '@crowdsource.you/core';
import { eq } from '@oxy.so/db/drizzle';
import { eeaRegionOf } from '../../../config/eeaResidency';
import { closePostgres, connectPostgres, getDb } from '../../../config/postgres';
import { externalIdentities } from '../../../db/schema/externalIdentities';
import { identitySignalOutbox } from '../../../db/schema/identitySignalOutbox';
import { postalAddresses } from '../../../db/schema/postalAddresses';
import { userLinkedAccounts } from '../../../db/schema/userLinkedAccounts';
import { userLocations } from '../../../db/schema/userLocations';
import { users } from '../../../db/schema/users';
import { logger } from '../../../utils/logger';
import { backfillIdentitySignals } from '../backfill';
import type { SendIdentitySignal } from '../crowdSource';
import { deriveIdentitySignals, residencyOf, type IdentitySignal } from '../derive';
import { identitySignalBackoffMs, runIdentitySignalBatch } from '../worker';

jest.setTimeout(60_000);

beforeAll(() => connectPostgres());
afterAll(() => closePostgres());
beforeEach(async () => {
  await getDb().delete(identitySignalOutbox);
});
afterEach(() => jest.restoreAllMocks());

const unique = () => randomUUID().replace(/-/g, '');

async function account(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({ color: 'teal', ...fields })
    .returning({ id: users.id });
  return row.id;
}

async function address(userId: string, country: string, isDefault = true): Promise<string> {
  const [row] = await getDb()
    .insert(postalAddresses)
    .values({
      userId,
      recipientName: 'A',
      line1: 'B',
      city: 'C',
      postalCode: 'D',
      country,
      isDefault,
    })
    .returning({ id: postalAddresses.id });
  return row.id;
}

async function place(userId: string, fields: Partial<typeof userLocations.$inferInsert>) {
  await getDb()
    .insert(userLocations)
    .values({ userId, locationKey: unique(), name: 'Place', ...fields });
}

/** A proven external account; `shadow` also registers its federated account. */
async function link(userId: string, shadow: boolean) {
  const name = unique();
  const accountKey = `${name}@example.test`;
  const [row] = await getDb()
    .insert(userLinkedAccounts)
    .values({
      userId,
      network: 'activitypub',
      accountKey,
      actorUri: `https://example.test/users/${name}`,
      handle: name,
      host: 'example.test',
      verifiedAt: new Date(),
    })
    .returning({ id: userLinkedAccounts.id });
  if (!shadow) return { linkId: row.id, shadowId: null };
  const shadowId = await account({ type: 'federated' });
  await getDb()
    .insert(externalIdentities)
    .values({ canonicalAcct: accountKey, userId: shadowId, network: 'activitypub' });
  return { linkId: row.id, shadowId };
}

async function row(userId: string) {
  const [found] = await getDb()
    .select()
    .from(identitySignalOutbox)
    .where(eq(identitySignalOutbox.userId, userId));
  return found;
}

function recorder(fail?: () => unknown) {
  const sent: { userId: string; signal: IdentitySignal }[] = [];
  const send: SendIdentitySignal = async (userId, signal) => {
    if (fail) throw fail();
    sent.push({ userId, signal });
  };
  return { sent, send };
}

/** Run a batch a minute from now, so a mark written by the database is due. */
const run = (send: SendIdentitySignal, at = Date.now() + 60_000) =>
  runIdentitySignalBatch({ ownerId: 'test', send, now: () => new Date(at) });

describe('the EEA', () => {
  it('is the EU 27, Iceland, Liechtenstein and Norway', () => {
    const inside =
      'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO';
    for (const code of inside.split(' ')) expect(eeaRegionOf(code)).toBe('inside');
    for (const code of ['GB', 'CH', 'US', 'MC']) expect(eeaRegionOf(code)).toBe('outside');
    expect(eeaRegionOf('re')).toBe('inside');
  });

  it('never calls an unreadable value outside', () => {
    for (const code of ['XX', 'EU', 'UK', 'Germany']) expect(eeaRegionOf(code)).toBe('unknown');
    expect(eeaRegionOf(null, 'Spain')).toBe('unknown');
    expect(eeaRegionOf(null, null)).toBeNull();
  });
});

describe('residency', () => {
  it('is unknown with nothing stored, and from places that are not a home', async () => {
    const id = await account();
    expect(await residencyOf(id)).toBe('unknown');
    await place(id, { type: 'work', countryCode: 'US' });
    await address(id, 'US', false);
    expect(await residencyOf(id)).toBe('unknown');
  });

  it.each(['US', 'GB', 'CH'])('is outside from a default address in %s', async (country) => {
    const id = await account();
    await address(id, country);
    expect(await residencyOf(id)).toBe('outside');
  });

  it('is outside from a home place', async () => {
    const id = await account();
    await place(id, { type: 'home', countryCode: 'ch', country: 'Switzerland' });
    expect(await residencyOf(id)).toBe('outside');
  });

  it.each([
    ['inside', 'any address inside', (id: string) => address(id, 'NO', false)],
    [
      'inside',
      'any place inside',
      (id: string) => place(id, { type: 'school', countryCode: 'ES' }),
    ],
    ['unknown', 'a country with no code', (id: string) => place(id, { country: 'Deutschland' })],
  ])('is %s with %s', async (residency, _case, add) => {
    const id = await account();
    await address(id, 'US');
    await add(id);
    expect(await residencyOf(id)).toBe(residency);
  });
});

describe('derivation', () => {
  const now = new Date('2026-06-15T12:00:00Z');

  it('reports under 14 until the birthday, and when to look again', async () => {
    const id = await account({ dateOfBirth: '2012-06-16' });
    await address(id, 'US');
    expect(await deriveIdentitySignals(id, now)).toEqual({
      residency: 'outside',
      outside: { outsideEea: true, underFourteen: true, linkedUserIds: [] },
      recheckAt: new Date('2026-06-16T00:00:00Z'),
    });
    expect(await deriveIdentitySignals(id, new Date('2026-06-16T00:00:00Z'))).toEqual({
      residency: 'outside',
      outside: { outsideEea: true, underFourteen: false, linkedUserIds: [] },
      recheckAt: null,
    });
  });

  it('omits the age when there is no date of birth', async () => {
    const id = await account();
    await address(id, 'US');
    expect((await deriveIdentitySignals(id, now)).outside).toEqual({
      outsideEea: true,
      linkedUserIds: [],
    });
  });

  it('lists the federated accounts of live links and looks again for unregistered ones', async () => {
    const id = await account();
    await address(id, 'US');
    const known = await link(id, true);
    const revoked = await link(id, true);
    await getDb()
      .update(userLinkedAccounts)
      .set({ revokedAt: new Date() })
      .where(eq(userLinkedAccounts.id, revoked.linkId));
    expect(await deriveIdentitySignals(id, now)).toMatchObject({
      outside: { linkedUserIds: [known.shadowId] },
      recheckAt: null,
    });
    await link(id, false);
    expect((await deriveIdentitySignals(id, now)).recheckAt).toEqual(
      new Date('2026-06-16T12:00:00Z'),
    );
  });

  it.each([
    { kind: 'channel' as const },
    { type: 'federated' as const },
    { accountStatus: 'archived' as const },
  ])('never reports %o', async (fields) => {
    const id = await account(fields);
    await address(id, 'US');
    expect((await deriveIdentitySignals(id, now)).outside).toBeNull();
  });
});

describe('the worker', () => {
  it('sends once, and again only when the facts change', async () => {
    const id = await account({ dateOfBirth: '1990-01-01' });
    const addressId = await address(id, 'US');
    const { sent, send } = recorder();
    expect(await run(send)).toMatchObject({ claimed: 1, sent: 1 });
    expect(sent).toEqual([
      { userId: id, signal: { outsideEea: true, underFourteen: false, linkedUserIds: [] } },
    ]);
    expect(await row(id)).toMatchObject({ reportedOutside: true, dueAt: null, claimedAt: null });

    await getDb()
      .update(postalAddresses)
      .set({ country: 'CA' })
      .where(eq(postalAddresses.id, addressId));
    expect(await run(send)).toMatchObject({ claimed: 1, skipped: 1, sent: 0 });

    const { shadowId } = await link(id, true);
    expect(await run(send)).toMatchObject({ sent: 1 });
    expect(sent.at(-1)?.signal).toMatchObject({ linkedUserIds: [shadowId] });
  });

  it('takes "outside" back when the person moves in, then forgets them', async () => {
    const id = await account();
    const addressId = await address(id, 'US');
    const { sent, send } = recorder();
    await run(send);
    await getDb()
      .update(postalAddresses)
      .set({ country: 'FR' })
      .where(eq(postalAddresses.id, addressId));
    await run(send);
    expect(sent.at(-1)).toEqual({ userId: id, signal: { outsideEea: false } });
    expect(await row(id)).toBeUndefined();
  });

  it('says nothing about somebody it never reported outside', async () => {
    const id = await account({ dateOfBirth: '2015-01-01' });
    await address(id, 'DE');
    const { sent, send } = recorder();
    expect(await run(send)).toMatchObject({ claimed: 1, skipped: 1 });
    expect(sent).toEqual([]);
    expect(await row(id)).toBeUndefined();
  });

  it.each([
    [
      '503',
      () => new CrowdSourceApiError({ status: 503, code: 'service_unavailable', message: 'x' }),
    ],
    ['403', () => new CrowdSourceApiError({ status: 403, code: 'forbidden', message: 'x' })],
    ['other', () => new Error('socket')],
  ])('keeps and retries a %s failure, logging no id', async (key, failure) => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const id = await account();
    await address(id, 'US');
    const at = Date.now() + 60_000;
    expect(await run(recorder(failure).send, at)).toMatchObject({
      failed: 1,
      failures: { [key]: 1 },
    });
    expect(await row(id)).toMatchObject({
      attempts: 1,
      reportedOutside: true,
      claimedAt: null,
      dueAt: new Date(at + identitySignalBackoffMs(1)),
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(id);

    const { sent, send } = recorder();
    expect(await run(send, at + 1000)).toMatchObject({ claimed: 0 });
    expect(await run(send, at + identitySignalBackoffMs(1))).toMatchObject({ sent: 1 });
    expect(sent).toHaveLength(1);
  });

  it('still takes back a report whose answer was lost', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const id = await account();
    const addressId = await address(id, 'US');
    await run(recorder(() => new Error('timeout')).send);
    await getDb()
      .update(postalAddresses)
      .set({ country: 'IT' })
      .where(eq(postalAddresses.id, addressId));
    const { sent, send } = recorder();
    await run(send);
    expect(sent).toEqual([{ userId: id, signal: { outsideEea: false } }]);
  });

  it('drops what CrowdSource refuses for the region', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const id = await account();
    await address(id, 'US');
    const refusal = () =>
      new CrowdSourceApiError({
        status: 403,
        code: 'forbidden',
        message: 'x',
        details: { reason: 'region_not_eligible' },
      });
    expect(await run(recorder(refusal).send)).toMatchObject({ refused: 1, failed: 0 });
    expect(await row(id)).toMatchObject({ dueAt: null });
  });

  it('does not settle a change made while it was sending', async () => {
    const id = await account();
    const addressId = await address(id, 'US');
    await run(async () => {
      await getDb()
        .update(postalAddresses)
        .set({ country: 'BE' })
        .where(eq(postalAddresses.id, addressId));
    });
    expect((await row(id)).dueAt).toBeInstanceOf(Date);
    const { sent, send } = recorder();
    await run(send);
    expect(sent).toEqual([{ userId: id, signal: { outsideEea: false } }]);
  });
});

describe('the backfill', () => {
  it('counts on a dry run, marks on apply, and marks nothing twice', async () => {
    const outside = await account({ dateOfBirth: '2020-01-01' });
    await address(outside, 'US');
    const inside = await account();
    await address(inside, 'PL');
    // As if they predated the triggers.
    await getDb().delete(identitySignalOutbox);

    const dry = await backfillIdentitySignals({ dryRun: true });
    expect(dry).toMatchObject({ failed: 0, alreadySent: 0 });
    expect(dry.outsideEea).toBeGreaterThanOrEqual(1);
    expect(dry.underFourteen).toBeGreaterThanOrEqual(1);
    expect(dry.insideEea).toBeGreaterThanOrEqual(1);
    expect(dry.people).toBe(dry.outsideEea + dry.insideEea + dry.unknown);
    expect(await row(outside)).toBeUndefined();
    expect(JSON.stringify(dry)).not.toContain(outside);

    const applied = await backfillIdentitySignals({ dryRun: false });
    expect(applied).toEqual({ ...dry, dryRun: false });
    expect(await row(outside)).toBeDefined();
    expect(await row(inside)).toBeUndefined();

    while ((await run(recorder().send)).claimed > 0);
    const again = await backfillIdentitySignals({ dryRun: false });
    expect(again).toMatchObject({ marked: 0, failed: 0, alreadySent: again.outsideEea });
    // Under 14: due again on the fourteenth birthday.
    expect((await row(outside)).dueAt).toEqual(new Date('2034-01-01T00:00:00Z'));
  });
});

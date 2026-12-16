/**
 * The triggers that mark `identity_signal_outbox`, against a real Postgres: the
 * migration carries the TypeScript DDL verbatim, every source of a signal marks
 * its account, and nothing else does.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../../config/postgres';
import { creditPackCheckoutIntents } from '../creditPackCheckoutIntents';
import { identitySignalOutbox } from '../identitySignalOutbox';
import {
  IDENTITY_SIGNAL_FUNCTION_DDL,
  IDENTITY_SIGNAL_TRIGGER_DDL,
} from '../identitySignalTriggers';
import { postalAddresses } from '../postalAddresses';
import { userLinkedAccounts } from '../userLinkedAccounts';
import { userLocations } from '../userLocations';
import { users } from '../users';

jest.setTimeout(60_000);

beforeAll(() => connectPostgres());
afterAll(() => closePostgres());

const unique = () => randomUUID().replace(/-/g, '');

async function account(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({ color: 'teal', ...fields })
    .returning({ id: users.id });
  return row.id;
}

async function mark(userId: string) {
  const [row] = await getDb()
    .select()
    .from(identitySignalOutbox)
    .where(eq(identitySignalOutbox.userId, userId));
  return row;
}

const address = (userId: string, country: string) => ({
  userId,
  recipientName: 'A',
  line1: 'B',
  city: 'C',
  postalCode: 'D',
  country,
});

test('the migration carries the schema DDL verbatim', () => {
  const sql = readFileSync(
    join(__dirname, '..', '..', '..', '..', 'drizzle', '0290_identity_signal_triggers.sql'),
    'utf8',
  );
  expect(sql).toContain(IDENTITY_SIGNAL_FUNCTION_DDL);
  expect(sql).toContain(IDENTITY_SIGNAL_TRIGGER_DDL);
});

test('a new account is not marked; a change of date of birth is', async () => {
  const id = await account({ dateOfBirth: '2000-01-01' });
  expect(await mark(id)).toBeUndefined();
  await getDb().update(users).set({ bio: 'unrelated' }).where(eq(users.id, id));
  expect(await mark(id)).toBeUndefined();
  await getDb().update(users).set({ dateOfBirth: '2015-01-01' }).where(eq(users.id, id));
  expect(await mark(id)).toMatchObject({ version: 1 });
  expect((await mark(id)).dueAt).toBeInstanceOf(Date);
});

test('addresses, places and links mark their account on every change', async () => {
  const id = await account();
  const [saved] = await getDb()
    .insert(postalAddresses)
    .values(address(id, 'US'))
    .returning({ id: postalAddresses.id });
  expect((await mark(id)).version).toBe(1);
  // A field no signal reads.
  await getDb().update(postalAddresses).set({ city: 'E' }).where(eq(postalAddresses.id, saved.id));
  expect((await mark(id)).version).toBe(1);
  await getDb()
    .update(postalAddresses)
    .set({ country: 'DE' })
    .where(eq(postalAddresses.id, saved.id));
  await getDb().delete(postalAddresses).where(eq(postalAddresses.id, saved.id));
  expect((await mark(id)).version).toBe(3);

  const [place] = await getDb()
    .insert(userLocations)
    .values({ userId: id, locationKey: unique(), name: 'Home', type: 'home' })
    .returning({ id: userLocations.id });
  await getDb()
    .update(userLocations)
    .set({ countryCode: 'US' })
    .where(eq(userLocations.id, place.id));
  expect((await mark(id)).version).toBe(5);

  const [link] = await getDb()
    .insert(userLinkedAccounts)
    .values({
      userId: id,
      network: 'activitypub',
      accountKey: `${unique()}@example.test`,
      actorUri: `https://example.test/${unique()}`,
      handle: 'a',
      host: 'example.test',
      verifiedAt: new Date(),
    })
    .returning({ id: userLinkedAccounts.id });
  await getDb()
    .update(userLinkedAccounts)
    .set({ revokedAt: new Date() })
    .where(eq(userLinkedAccounts.id, link.id));
  expect((await mark(id)).version).toBe(7);
});

test('a checkout marks its payer when it is created and when it settles', async () => {
  const id = await account();
  const intentId = unique();
  await getDb().insert(creditPackCheckoutIntents).values({
    id: intentId,
    accountId: id,
    productId: 'p',
    operationKey: unique(),
    packId: 'pack',
    packVersion: 1,
    credits: 1,
    amountMinorUnits: 1,
    currency: 'EUR',
    declaredCountry: 'US',
    euConsumerChargesEnabled: false,
    merchantId: 'm',
    applicationId: 'a',
    mode: 'test',
    environment: 'test',
    returnUrl: 'https://example.test',
    taxCode: 't',
    providerExpiresAt: new Date(),
    immediateStartTermsVersion: '1',
    immediateStartAcceptedAt: new Date(),
  });
  expect((await mark(id)).version).toBe(1);
  await getDb()
    .update(creditPackCheckoutIntents)
    .set({ state: 'closed', closedReason: 'unpaid' })
    .where(eq(creditPackCheckoutIntents.id, intentId));
  expect((await mark(id)).version).toBe(2);
});

test('only a local personal account gets a row', async () => {
  const federated = await account({ type: 'federated' });
  const channel = await account({ kind: 'channel' });
  for (const id of [federated, channel]) {
    await getDb().insert(postalAddresses).values(address(id, 'US'));
    expect(await mark(id)).toBeUndefined();
  }
});

test('erasing an account erases its row, whatever cascades after it', async () => {
  const id = await account();
  await getDb().insert(postalAddresses).values(address(id, 'US'));
  await getDb()
    .insert(userLocations)
    .values({ userId: id, locationKey: unique(), name: 'Home', countryCode: 'US' });
  await getDb().delete(users).where(eq(users.id, id));
  expect(await mark(id)).toBeUndefined();
});

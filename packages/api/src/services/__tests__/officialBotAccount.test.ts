/**
 * An application's declared official bot (`officialBots`, `seed-official-bots.ts`) is the one
 * bot handle without the `bot` suffix, and a reserved one, that Oxy mints, and only through
 * `createChildAccount`'s `officialBot`. Each refusal is paired with the proof that no row was
 * written. Against a real Postgres.
 */

import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema/users';
import { accountService } from '../account.service';

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

async function seedProject(username: string): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({ username, color: 'teal', kind: 'project' })
    .returning({ id: users.id });
  return row.id;
}

async function holders(username: string): Promise<number> {
  const rows = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, username));
  return rows.length;
}

const ALIA = {
  kind: 'bot' as const,
  username: 'alia',
  name: { displayName: 'Alia' },
  color: '#dd6adc',
  character: { preset: 'blue_beret', accessory: 'none' },
};

describe('an official bot', () => {
  it('is refused through the ordinary path: no bot suffix, and the name is reserved', async () => {
    const ownerId = await seedProject(`gemies-owner-${Date.now().toString(36)}`);
    await expect(accountService.createChildAccount(ownerId, ownerId, ALIA)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(await holders('alia')).toBe(0);
  });

  it('is refused under a name the registry does not declare, or as another kind', async () => {
    const ownerId = await seedProject(`other-owner-${Date.now().toString(36)}`);
    await expect(
      accountService.createChildAccount(
        ownerId,
        ownerId,
        { ...ALIA, username: 'helper' },
        { officialBot: true },
      ),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      accountService.createChildAccount(
        ownerId,
        ownerId,
        { kind: 'project', username: 'alia', name: { displayName: 'Alia' } },
        { officialBot: true },
      ),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(await holders('helper')).toBe(0);
    expect(await holders('alia')).toBe(0);
  });

  it('is minted as the registry declares it, under its owner, with its look', async () => {
    const ownerId = await seedProject(`alia-owner-${Date.now().toString(36)}`);
    const { account, membership } = await accountService.createChildAccount(
      ownerId,
      ownerId,
      ALIA,
      {
        officialBot: true,
      },
    );
    expect(account.username).toBe('alia');
    expect(account.kind).toBe('bot');
    expect(account.parentAccountId).toBe(ownerId);
    expect(account.color).toBe('#dd6adc');
    expect(account.character).toEqual({ preset: 'blue_beret', accessory: 'none' });
    expect(membership.memberUserId).toBe(ownerId);
    expect(membership.role).toBe('owner');

    // The handle is taken now: a second mint is the unique index's conflict, never `alia1`.
    await expect(
      accountService.createChildAccount(ownerId, ownerId, ALIA, { officialBot: true }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});

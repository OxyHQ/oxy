/**
 * Every username is lowercase and a capital is refused, never folded (ADR 0074), on every
 * write path, with the same error code: `USERNAME_NOT_LOWERCASE`.
 *
 * Each case pairs the refusal with the proof that nothing was written, because a 400
 * thrown after the insert would satisfy `rejects` and leave the account behind.
 */

import { z } from 'zod';
import { eq } from '@oxy.so/db/drizzle';
import { USERNAME_LOWERCASE_MESSAGE, usernameSchema } from '@oxy.so/contracts';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema/users';
import { parseValidatedRequestValue } from '../../middleware/validate';
import { accountService } from '../account.service';
import {
  canonicalUsername,
  insertAccount,
  upsertAutomatedAccount,
} from '../accountCreation.service';
import { userService } from '../user.service';

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

let counter = 0;
const unique = (prefix: string) => `${prefix}${(counter += 1)}z${Date.now().toString(36)}`;

const NOT_LOWERCASE = {
  statusCode: 400,
  code: 'USERNAME_NOT_LOWERCASE',
  message: USERNAME_LOWERCASE_MESSAGE,
};

async function seedAccount(username: string): Promise<string> {
  const [row] = await getDb()
    .insert(users)
    .values({ username, color: 'teal', kind: 'personal' })
    .returning({ id: users.id });
  return row.id;
}

async function holders(username: string): Promise<number> {
  const rows = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, username.toLowerCase()));
  return rows.length;
}

describe('canonicalUsername', () => {
  it('refuses a capital with its own error code, and does not fold it', () => {
    expect(() => canonicalUsername('Alice', 'personal')).toThrow(
      expect.objectContaining(NOT_LOWERCASE),
    );
  });

  it('names the field, so a form can put the message under the input', () => {
    expect(() => canonicalUsername('ALICE', 'personal')).toThrow(
      expect.objectContaining({ details: { field: 'username' } }),
    );
  });

  it('returns a lowercase name as it was typed', () => {
    expect(canonicalUsername('  alice_b  ', 'personal')).toBe('alice_b');
  });

  it('reports every other refusal as an ordinary 400', () => {
    expect(() => canonicalUsername('al ice', 'personal')).toThrow(
      expect.objectContaining({ statusCode: 400, code: 'BAD_REQUEST' }),
    );
  });
});

describe('creating an account', () => {
  it('refuses a capital in a child account, and writes no row', async () => {
    const ownerId = await seedAccount(unique('owner'));
    const username = unique('project');

    await expect(
      accountService.createChildAccount(ownerId, ownerId, {
        kind: 'project',
        username: username.replace('project', 'Project'),
      }),
    ).rejects.toMatchObject(NOT_LOWERCASE);

    expect(await holders(username)).toBe(0);
  });

  it('refuses a capital at the one insert every account passes', async () => {
    const username = unique('Direct');

    await expect(insertAccount(getDb(), { username, color: 'teal' })).rejects.toMatchObject(
      NOT_LOWERCASE,
    );

    expect(await holders(username)).toBe(0);
  });
});

describe('renaming an account', () => {
  it('refuses a capital in a profile edit, and leaves the name as it was', async () => {
    const username = unique('rename');
    const id = await seedAccount(username);

    await expect(
      userService.updateUserProfile(id, { username: `${username}X` }),
    ).rejects.toMatchObject(NOT_LOWERCASE);

    const [row] = await getDb()
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, id));
    expect(row.username).toBe(username);
  });

  it('refuses the capital version of the name an account already holds', async () => {
    const username = unique('same');
    const id = await seedAccount(username);

    await expect(
      userService.updateUserProfile(id, { username: username.toUpperCase() }),
    ).rejects.toMatchObject(NOT_LOWERCASE);
  });

  it('still renames to a lowercase name', async () => {
    const id = await seedAccount(unique('before'));
    const next = unique('after');

    await userService.updateUserProfile(id, { username: next });

    const [row] = await getDb()
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, id));
    expect(row.username).toBe(next);
  });

  it('refuses a capital in an account rename', async () => {
    const ownerId = await seedAccount(unique('owner'));
    const { account } = await accountService.createChildAccount(ownerId, ownerId, {
      kind: 'project',
      username: unique('proj'),
    });

    await expect(
      accountService.updateAccount(account.id, { username: unique('Proj') }),
    ).rejects.toMatchObject(NOT_LOWERCASE);
  });
});

describe('a connector naming an agent or automated profile', () => {
  it('is refused a capital, and nothing is created', async () => {
    const username = unique('Connector');

    await expect(upsertAutomatedAccount('automated', username, {})).rejects.toMatchObject(
      NOT_LOWERCASE,
    );

    expect(await holders(username)).toBe(0);
  });

  it('still creates a lowercase profile', async () => {
    const username = unique('connector');

    const created = await upsertAutomatedAccount('automated', username, {});

    expect(created.created).toBe(true);
    expect(await holders(username)).toBe(1);
  });
});

describe('a route that validates a username with the schema', () => {
  const body = z.object({ username: usernameSchema });

  it('answers a capital with the same code and message, whichever route it is', () => {
    expect(() => parseValidatedRequestValue(body, { username: 'Alice' })).toThrow(
      expect.objectContaining({
        statusCode: 400,
        code: 'USERNAME_NOT_LOWERCASE',
        message: 'Validation failed',
        details: {
          issues: expect.arrayContaining([
            expect.objectContaining({ path: 'username', message: USERNAME_LOWERCASE_MESSAGE }),
          ]),
        },
      }),
    );
  });

  it('leaves every other refusal an ordinary bad request', () => {
    expect(() => parseValidatedRequestValue(body, { username: 'a b' })).toThrow(
      expect.objectContaining({ statusCode: 400, code: 'BAD_REQUEST' }),
    );
  });
});

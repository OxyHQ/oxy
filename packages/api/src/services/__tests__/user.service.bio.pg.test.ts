/**
 * `updateUserProfile` writes `bio` and its deprecated mirror `description` together
 * (OxyHQ/oxy#2602, one release), asserted on the stored row.
 */
import { randomUUID } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema/users';
import { userService } from '../user.service';

beforeAll(connectPostgres);
afterAll(closePostgres);

async function makeUser(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const id = randomUUID().replace(/-/g, '');
  await getDb()
    .insert(users)
    .values({ id, username: `u${id}`, email: `${id}@example.test`, ...fields });
  return id;
}

async function stored(id: string) {
  const [row] = await getDb()
    .select({ bio: users.bio, description: users.description })
    .from(users)
    .where(eq(users.id, id));
  return row;
}

it('stores one sanitised value in both columns, whichever key carried it', async () => {
  const id = await makeUser();

  await userService.updateUserProfile(id, { bio: '  <i>Line one</i>\n\n\n\nLine two  ' });
  expect(await stored(id)).toEqual({
    bio: 'Line one\n\nLine two',
    description: 'Line one\n\nLine two',
  });

  await userService.updateUserProfile(id, { description: 'Via description' });
  expect(await stored(id)).toEqual({ bio: 'Via description', description: 'Via description' });

  await userService.updateUserProfile(id, { bio: 'Wins', description: 'Loses' });
  expect(await stored(id)).toEqual({ bio: 'Wins', description: 'Wins' });

  await userService.updateUserProfile(id, { bio: '' });
  expect(await stored(id)).toEqual({ bio: null, description: null });
});

it('leaves both columns alone when the write names neither', async () => {
  const id = await makeUser({ bio: 'Kept', description: 'Kept' });
  await userService.updateUserProfile(id, { pronouns: 'she_her' });
  expect(await stored(id)).toEqual({ bio: 'Kept', description: 'Kept' });
});

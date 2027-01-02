/**
 * A location saved on a profile is read back by its owner, in the order it was
 * saved, with `primaryLocation` the first place's name; and by nobody else.
 */
import { randomUUID } from 'node:crypto';
import { userResponseSchema } from '@oxy.so/contracts';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema/users';
import { formatUserResponse } from '../../utils/userTransform';
import { userService } from '../user.service';

jest.setTimeout(60_000);

beforeAll(connectPostgres);
afterAll(closePostgres);

async function makeUser(): Promise<string> {
  const id = randomUUID().replace(/-/g, '');
  await getDb()
    .insert(users)
    .values({ id, username: `u${id}`, email: `${id}@example.test` });
  return id;
}

/** What `GET /users/me` and `PUT /users/me` answer. */
const ownResponse = (view: Parameters<typeof userService.formatUserResponse>[0]) =>
  userResponseSchema.parse(
    userService.formatUserResponse(view, undefined, { includePrivateFields: true }),
  );
const names = (locations: unknown) =>
  (locations as Array<{ name: string }>).map((location) => location.name);

describe('the saved locations of a profile', () => {
  it('come back on the write, the next read and the session, in the saved order', async () => {
    const id = await makeUser();
    const places = ['Barcelona', 'Almería', 'Zaragoza', 'Berlin'];
    const saved = ownResponse(
      await userService.updateUserProfile(id, {
        locations: places.map((name, index) => ({ id: `place-${9 - index}`, name })),
      }),
    );
    expect(saved.primaryLocation).toBe('Barcelona');
    expect(names(saved.locations)).toEqual(places);

    const read = ownResponse((await userService.getCurrentUser(id)) ?? {});
    expect(read.primaryLocation).toBe('Barcelona');
    expect(names(read.locations)).toEqual(places);

    const session = formatUserResponse(await userService.readAccountDocument(id));
    expect(session?.primaryLocation).toBe('Barcelona');
    expect(names(session?.locations)).toEqual(places);
  });

  it('leave no primary location once the last one is removed', async () => {
    const id = await makeUser();
    await userService.updateUserProfile(id, { locations: [{ id: 'a', name: 'Barcelona' }] });
    const cleared = ownResponse(await userService.updateUserProfile(id, { locations: [] }));
    expect(cleared.locations).toEqual([]);
    expect(cleared.primaryLocation).toBeUndefined();
  });

  it('never ride a public profile', async () => {
    const id = await makeUser();
    await userService.updateUserProfile(id, { locations: [{ id: 'a', name: 'Barcelona' }] });
    const view = await userService.getPublicUserById(id);
    const seenByOthers = userService.formatUserResponse(view ?? {});
    expect(seenByOthers).not.toHaveProperty('locations');
    expect(seenByOthers).not.toHaveProperty('primaryLocation');
    // Nor the owner's view, formatted for somebody else.
    const own = userService.formatUserResponse((await userService.getUserById(id)) ?? {});
    expect(own).not.toHaveProperty('primaryLocation');
  });
});

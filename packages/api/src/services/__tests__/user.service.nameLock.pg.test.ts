/**
 * `users.name_verified_at` locks `name.first` / `name.last` (OxyHQ/oxy#2602):
 * `updateUserProfile` and `accountService.updateAccount` refuse a CHANGE with the
 * stable code `NAME_VERIFIED_LOCKED`, accept an echo of the stored value, and never
 * lock the public `name.displayName`. The date is owner-only.
 */
import { randomUUID } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema/users';
import { accountService } from '../account.service';
import { userService } from '../user.service';
import { ApiError } from '../../utils/error';

jest.setTimeout(60_000);

beforeAll(connectPostgres);
afterAll(closePostgres);

const VERIFIED_AT = new Date('2026-03-01T10:00:00.000Z');

async function makeUser(fields: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  const id = randomUUID().replace(/-/g, '');
  await getDb()
    .insert(users)
    .values({ id, username: `u${id}`, email: `${id}@example.test`, ...fields });
  return id;
}

async function stored(id: string) {
  const [row] = await getDb()
    .select({ first: users.nameFirst, last: users.nameLast, display: users.nameDisplay })
    .from(users)
    .where(eq(users.id, id));
  return row;
}

async function refusal(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof ApiError)) throw new Error('expected an ApiError');
  return error;
}

const verified = () =>
  makeUser({ nameFirst: 'Ada', nameLast: 'Lovelace', nameVerifiedAt: VERIFIED_AT });

describe('updateUserProfile on a verified name', () => {
  it('refuses a changed first name with NAME_VERIFIED_LOCKED and writes nothing', async () => {
    const id = await verified();
    const error = await refusal(userService.updateUserProfile(id, { name: { first: 'Grace' } }));
    expect(error.statusCode).toBe(400);
    expect(error.code).toBe('NAME_VERIFIED_LOCKED');
    expect(error.details).toEqual({ field: 'name.first' });
    expect(await stored(id)).toEqual({ first: 'Ada', last: 'Lovelace', display: null });
  });

  it('refuses a changed last name and names that field', async () => {
    const id = await verified();
    const error = await refusal(
      userService.updateUserProfile(id, { name: { first: 'Ada', last: 'Byron' } }),
    );
    expect(error.code).toBe('NAME_VERIFIED_LOCKED');
    expect(error.details).toEqual({ field: 'name.last' });
  });

  it('refuses clearing a part', async () => {
    const id = await verified();
    const error = await refusal(userService.updateUserProfile(id, { name: { last: '' } }));
    expect(error.code).toBe('NAME_VERIFIED_LOCKED');
    expect((await stored(id)).last).toBe('Lovelace');
  });

  it('accepts an echo of the stored name (a client PUTting the whole profile back)', async () => {
    const id = await verified();
    const view = await userService.updateUserProfile(id, {
      name: { first: 'Ada', last: 'Lovelace' },
      bio: 'Edited alongside',
    });
    expect(view.bio).toBe('Edited alongside');
    expect(await stored(id)).toEqual({ first: 'Ada', last: 'Lovelace', display: null });
  });

  it('keeps the public displayName editable, alone or next to an echoed name', async () => {
    const id = await verified();
    await userService.updateUserProfile(id, { name: { displayName: 'Countess' } });
    await userService.updateUserProfile(id, {
      name: { first: 'Ada', last: 'Lovelace', displayName: 'Ada L.' },
    });
    expect(await stored(id)).toEqual({ first: 'Ada', last: 'Lovelace', display: 'Ada L.' });
    await userService.updateUserProfile(id, { name: { displayName: '' } });
    expect((await stored(id)).display).toBeNull();
  });

  it('does not lock writes that do not touch the name', async () => {
    const id = await verified();
    await expect(userService.updateUserProfile(id, { pronouns: 'she_her' })).resolves.toBeDefined();
  });

  it('reports the verification instant to the owner as an ISO string', async () => {
    const id = await verified();
    const view = await userService.getUserById(id);
    expect(view?.nameVerifiedAt).toBe(VERIFIED_AT.toISOString());
    const response = userService.formatUserResponse(view ?? {}, undefined, {
      includePrivateFields: true,
    });
    expect(response.nameVerifiedAt).toBe(VERIFIED_AT.toISOString());
  });
});

describe('updateUserProfile on an unverified name', () => {
  it('edits first and last freely', async () => {
    const id = await makeUser({ nameFirst: 'Ada', nameLast: 'Lovelace' });
    await userService.updateUserProfile(id, { name: { first: 'Grace', last: 'Hopper' } });
    expect(await stored(id)).toEqual({ first: 'Grace', last: 'Hopper', display: null });
  });

  it('reports nameVerifiedAt as null to the owner', async () => {
    const id = await makeUser({ nameFirst: 'Ada' });
    const view = await userService.getUserById(id);
    expect(view?.nameVerifiedAt).toBeNull();
    const response = userService.formatUserResponse(view ?? {}, undefined, {
      includePrivateFields: true,
    });
    expect(response.nameVerifiedAt).toBeNull();
  });
});

describe('the verification date never rides a public view', () => {
  it('is absent from the public view, from formatUserResponse without private fields, and from the public row', async () => {
    const id = await verified();
    const publicView = await userService.getPublicUserById(id);
    expect(publicView).not.toBeNull();
    expect(JSON.stringify(publicView)).not.toContain('nameVerifiedAt');
    expect(JSON.stringify(publicView)).not.toContain(VERIFIED_AT.toISOString());

    const self = await userService.getUserById(id);
    const response = userService.formatUserResponse(self ?? {});
    expect(response).not.toHaveProperty('nameVerifiedAt');
    expect(JSON.stringify(response)).not.toContain(VERIFIED_AT.toISOString());
  });
});

describe('accountService.updateAccount (the second writer of first/last)', () => {
  it('refuses a changed part of a verified managed account, accepts an echo and displayName', async () => {
    const id = await makeUser({
      kind: 'channel',
      nameDisplay: 'Analytical Engines',
      nameVerifiedAt: VERIFIED_AT,
    });
    const error = await refusal(accountService.updateAccount(id, { name: { first: 'Acme' } }));
    expect(error.statusCode).toBe(400);
    expect(error.code).toBe('NAME_VERIFIED_LOCKED');

    await expect(
      accountService.updateAccount(id, { name: { displayName: 'Engines Ltd' } }),
    ).resolves.toBeDefined();
    expect((await stored(id)).display).toBe('Engines Ltd');
  });

  it('refuses a changed first name on a verified person account and echoes pass', async () => {
    const id = await verified();
    const error = await refusal(accountService.updateAccount(id, { name: { first: 'Grace' } }));
    expect(error.code).toBe('NAME_VERIFIED_LOCKED');
    await expect(
      accountService.updateAccount(id, { name: { first: 'Ada', last: 'Lovelace' } }),
    ).resolves.toBeDefined();
  });

  it('edits an unverified account freely', async () => {
    const id = await makeUser({ nameFirst: 'Ada', nameLast: 'Lovelace' });
    await accountService.updateAccount(id, { name: { first: 'Grace' } });
    expect((await stored(id)).first).toBe('Grace');
  });
});

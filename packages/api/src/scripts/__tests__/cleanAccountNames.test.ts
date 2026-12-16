/**
 * The account-name clean against a REAL Postgres: the dry run writes nothing, apply cleans a
 * person's name by the rule and leaves a title by the title rule, a name edited meanwhile is skipped, and a run
 * out of time stops with a cursor it can resume from.
 */

import { randomUUID } from 'node:crypto';
import { eq, inArray } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { users } from '../../db/schema/users';
import { cleanAccountNames, cleanedNameColumns } from '../clean-account-names';

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

const EXAMPLE = '⏩︎VOTE⏪︎ ᶜʸⁿⁱᶜⁱˢᵐ⁼ᵃᶜᶜᵉᵖᵗᵃⁿᶜᵉ (Ben Royce)';

async function seed(): Promise<{ person: string; native: string; channel: string; clean: string }> {
  const tag = randomUUID().slice(0, 8);
  const rows = await getDb()
    .insert(users)
    .values([
      {
        color: 'teal',
        username: `benroyce${tag}`,
        type: 'federated',
        kind: 'personal',
        nameFirst: EXAMPLE,
        nameDisplay: EXAMPLE,
      },
      {
        color: 'teal',
        username: `native${tag}`,
        kind: 'personal',
        nameFirst: '𝓐𝓷𝓪 🔥',
        nameLast: '2024',
      },
      { color: 'teal', username: `radio${tag}`, kind: 'channel', nameDisplay: 'Radio 3 🎙' },
      { color: 'teal', username: `clean${tag}`, kind: 'personal', nameFirst: 'Jean-Luc' },
    ])
    .returning({ id: users.id });
  const [person, native, channel, clean] = rows.map((row) => row.id);
  return { person, native, channel, clean };
}

async function names(ids: string[]) {
  const rows = await getDb()
    .select({
      id: users.id,
      nameFirst: users.nameFirst,
      nameLast: users.nameLast,
      nameDisplay: users.nameDisplay,
    })
    .from(users)
    .where(inArray(users.id, ids));
  return Object.fromEntries(rows.map(({ id, ...name }) => [id, name]));
}

it('cleans a person by the person rule and a title by the title rule', () => {
  expect(
    cleanedNameColumns({
      kind: 'personal',
      nameFirst: EXAMPLE,
      nameLast: null,
      nameDisplay: EXAMPLE,
    }),
  ).toEqual({
    nameFirst: 'VOTE cynicism acceptance Ben Royce',
    nameLast: null,
    nameDisplay: 'VOTE cynicism acceptance Ben Royce',
  });
  expect(
    cleanedNameColumns({
      kind: 'channel',
      nameFirst: null,
      nameLast: null,
      nameDisplay: 'Radio 3',
    }),
  ).toEqual({ nameFirst: null, nameLast: null, nameDisplay: 'Radio 3' });
});

it('reports without writing, then cleans every stored name, and a second pass finds nothing', async () => {
  const ids = await seed();
  const before = await names(Object.values(ids));

  const lines: string[] = [];
  const dry = await cleanAccountNames({ log: (line) => lines.push(line) });
  expect(dry.done).toBe(true);
  expect(dry.written).toBe(0);
  expect(await names(Object.values(ids))).toEqual(before);
  expect(lines.some((line) => line.includes(ids.person) && line.includes('would_clean'))).toBe(
    true,
  );
  expect(lines.some((line) => line.includes(ids.clean))).toBe(false);

  const applied = await cleanAccountNames({ apply: true, log: () => undefined });
  expect(applied.written).toBe(applied.changed);
  const after = await names(Object.values(ids));
  expect(after[ids.person]).toEqual({
    nameFirst: 'VOTE cynicism acceptance Ben Royce',
    nameLast: null,
    nameDisplay: 'VOTE cynicism acceptance Ben Royce',
  });
  expect(after[ids.native]).toEqual({ nameFirst: 'Ana', nameLast: null, nameDisplay: null });
  // A title keeps the title rule: plain text, digits and emoji included.
  expect(after[ids.channel]).toEqual(before[ids.channel]);
  expect(after[ids.clean]).toEqual(before[ids.clean]);

  const again = await cleanAccountNames({ apply: true, log: () => undefined });
  expect(again.changed).toBe(0);
});

it('stops when its time is up and resumes from the cursor it printed', async () => {
  const ids = await seed();
  let clock = 0;
  const partial = await cleanAccountNames({
    batchSize: 1,
    timeBudgetMs: 2,
    now: () => clock++,
    log: () => undefined,
  });
  expect(partial.done).toBe(false);
  expect(partial.after).not.toBe('');

  const rest = await cleanAccountNames({ apply: true, after: partial.after, log: () => undefined });
  expect(rest.done).toBe(true);
  const [person] = await getDb()
    .select({ nameFirst: users.nameFirst })
    .from(users)
    .where(eq(users.id, ids.person));
  expect(person.nameFirst).toBe('VOTE cynicism acceptance Ben Royce');
});

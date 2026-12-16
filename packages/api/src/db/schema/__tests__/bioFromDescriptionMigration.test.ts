/**
 * Migration `0297_bio_from_description.sql`, run verbatim against a seeded corpus
 * (OxyHQ/oxy#2602, "one bio"): `bio` is filled from `description` where the account
 * has none; everything else stays exactly as it was.
 *
 * The statement is read out of the migration file and executed, not copied here, so
 * editing or regenerating the migration cannot leave this suite proving something about
 * SQL that no longer ships. Its own database: the UPDATE is unscoped (it is a
 * migration), so it would otherwise rewrite whatever other suites left in the
 * worker's shared database.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from '@oxy.so/db/drizzle/postgres-js';
import postgres, { type Sql } from 'postgres';
import { DATABASE_CASING } from '@oxy.so/db';
import type { Database } from '../../../config/postgres';
import { unifiedBio } from '../../../services/profileResolution.service';
import { createTestDatabase, dropTestDatabase } from '../../testDatabase';
import * as schema from '../index';
import { users } from '../users';

jest.setTimeout(60_000);

const MIGRATION = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'drizzle',
  '0297_bio_from_description.sql',
);

const migrationSql = readFileSync(MIGRATION, 'utf8');

const SEEDED_AT = new Date('2026-01-01T00:00:00.000Z');

let databaseUrl: string;
let sql: Sql;
let db: Database;

const ids: Record<string, string> = {};

/** One account per class the UPDATE can meet, named for what it tests. */
const CORPUS: Record<string, { bio: string | null; description: string | null }> = {
  nullBioWithDescription: { bio: null, description: 'From the description' },
  emptyBioWithDescription: { bio: '', description: 'Filled over an empty bio' },
  blankBioWithDescription: { bio: '   ', description: 'Filled over a blank bio' },
  // Any whitespace counts as blank (the regex `\S`, not `btrim`, which strips spaces only).
  newlineBioWithDescription: { bio: ' \n ', description: 'Shown by the resolver' },
  paddedDescription: { bio: null, description: '  Kept as written  ' },
  bioSet: { bio: 'The bio', description: 'A different description' },
  bioSetNoDescription: { bio: 'Only a bio', description: null },
  bioSetBlankDescription: { bio: 'Only a bio', description: '   ' },
  bothNull: { bio: null, description: null },
  bothBlank: { bio: '', description: '  ' },
  nullBioBlankDescription: { bio: null, description: '' },
  blankBioNullDescription: { bio: ' ', description: null },
};

async function rows() {
  const out = await sql<
    Array<{ id: string; bio: string | null; description: string | null; updated_at: string | Date }>
  >`select id, bio, description, updated_at from users`;
  return new Map(out.map((row) => [row.id, row]));
}

beforeAll(async () => {
  databaseUrl = await createTestDatabase({ assignEnv: false });
  sql = postgres(databaseUrl, { max: 1 });
  db = drizzle(sql, { schema, casing: DATABASE_CASING });
  for (const [name, fields] of Object.entries(CORPUS)) {
    const [row] = await db
      .insert(users)
      .values({ ...fields, createdAt: SEEDED_AT, updatedAt: SEEDED_AT })
      .returning({ id: users.id });
    ids[name] = row.id;
  }
});

afterAll(async () => {
  await sql?.end();
  if (databaseUrl) await dropTestDatabase(databaseUrl);
});

describe('migration 0297_bio_from_description.sql', () => {
  it('is one data UPDATE, with no DDL, that never assigns description', () => {
    const code = migrationSql
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    expect(code.match(/\bUPDATE\b/g)).toHaveLength(1);
    expect(code).not.toMatch(/\b(ALTER|DROP|CREATE|DELETE|INSERT)\b/);
    expect(code).not.toMatch(/SET\s+"description"/i);
    expect(code).not.toMatch(/"updated_at"/);
  });

  it('copies description into bio where bio is null, empty or blank and description has text', async () => {
    await sql.unsafe(migrationSql);
    const after = await rows();

    expect(after.get(ids.nullBioWithDescription)?.bio).toBe('From the description');
    expect(after.get(ids.emptyBioWithDescription)?.bio).toBe('Filled over an empty bio');
    expect(after.get(ids.blankBioWithDescription)?.bio).toBe('Filled over a blank bio');
    // Copied as written, not trimmed.
    expect(after.get(ids.paddedDescription)?.bio).toBe('  Kept as written  ');
  });

  it('treats a bio of any whitespace (newlines, tabs) as blank, like the resolver', async () => {
    const row = (await rows()).get(ids.newlineBioWithDescription);
    expect(row?.bio).toBe('Shown by the resolver');
    expect(unifiedBio({ bio: ' \n ', description: 'Shown by the resolver' })).toBe(
      'Shown by the resolver',
    );
  });

  it('leaves a bio that has text untouched, whatever the description says', async () => {
    const after = await rows();
    expect(after.get(ids.bioSet)).toMatchObject({
      bio: 'The bio',
      description: 'A different description',
    });
    expect(after.get(ids.bioSetNoDescription)?.bio).toBe('Only a bio');
    expect(after.get(ids.bioSetBlankDescription)?.bio).toBe('Only a bio');
  });

  it('leaves an account with no usable description exactly as it was', async () => {
    const after = await rows();
    expect(after.get(ids.bothNull)).toMatchObject({ bio: null, description: null });
    expect(after.get(ids.bothBlank)).toMatchObject({ bio: '', description: '  ' });
    expect(after.get(ids.nullBioBlankDescription)).toMatchObject({ bio: null, description: '' });
    expect(after.get(ids.blankBioNullDescription)).toMatchObject({ bio: ' ', description: null });
  });

  it('never modifies description', async () => {
    const after = await rows();
    for (const [name, fields] of Object.entries(CORPUS)) {
      expect(after.get(ids[name])?.description).toBe(fields.description);
    }
  });

  it('never moves updated_at: this is a data copy, not an edit by the account holder', async () => {
    const after = await rows();
    for (const name of Object.keys(CORPUS)) {
      expect(new Date(after.get(ids[name])?.updated_at ?? 0).toISOString()).toBe(
        SEEDED_AT.toISOString(),
      );
    }
  });

  it('is idempotent: running it again changes nothing', async () => {
    const before = await rows();
    await sql.unsafe(migrationSql);
    expect(await rows()).toEqual(before);
  });
});

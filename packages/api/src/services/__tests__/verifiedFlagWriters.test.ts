/**
 * `users.verified` has exactly one grantor: the personhood derivation.
 *
 * The flag drives the trust tier and (through the tier) the badge people see, and
 * the product rule is that standing is earned, never assigned and never bought.
 * That rule is a statement about every WRITER of the column, so this reads the
 * source instead of exercising one path: a second `update(users).set({ verified })`
 * anywhere else is a second way to hand out the badge and fails here by name.
 *
 * The one other writer is the revocation script, which can only clear the flag.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '..', '..');

/** Files allowed to write `users.verified`, and what each may do. */
const ALLOWED = new Map<string, string>([
  ['services/civic/personhood.service.ts', 'derives it from personhood evidence'],
  ['scripts/revoke-account-verification.ts', 'only ever sets it to false'],
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === '__tests__' || name === 'node_modules' ? [] : sourceFiles(path);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** A Drizzle `update(users).set({ ... verified ... })`. */
const VERIFIED_WRITE = /update\(\s*users\s*\)\s*\.set\(\s*\{[^}]*\bverified\b/;

describe('users.verified writers', () => {
  it('are the personhood derivation and the revocation script, and no one else', () => {
    const writers = sourceFiles(SRC)
      .filter((file) => VERIFIED_WRITE.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file))
      .sort();

    expect(writers).toEqual([...ALLOWED.keys()].sort());
  });

  it('the revocation script can only clear the flag', () => {
    const script = readFileSync(join(SRC, 'scripts/revoke-account-verification.ts'), 'utf8');
    expect(script).toMatch(/set\(\{ verified: false \}\)/);
    expect(script).not.toMatch(/set\(\{[^}]*verified:\s*true/);
  });
});

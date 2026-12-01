#!/usr/bin/env node
/**
 * Runs the sign-in model's checks (`Sources/OxyAccountUIChecks`) on the TypeScript backend and
 * compares the lines with `expected.txt`, which every backend must print (Kotlin through
 * bloom-native). Also holds `SignInRules.bloom`'s numbers equal to `@oxy.so/contracts/client`.
 *
 *   node bloom/checks/run.mjs            check
 *   node bloom/checks/run.mjs --update   rewrite expected.txt
 *
 * BLOOMC names the compiler; by default the one core pins (`--lib` needs 1.16.0 or later).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, '..');
const expectedFile = join(here, 'expected.txt');
const update = process.argv.includes('--update');

// The compiler core pins (`packages/core`'s `@oxy.so/bloom-language-compiler`): one bloomc for
// both Bloom lanes of this repository.
const bloomc =
  process.env.BLOOMC ??
  createRequire(join(pkg, '..', '..', 'core', 'package.json'))
    .resolve('@oxy.so/bloom-language-compiler/package.json')
    .replace(/package\.json$/, 'js/bloomc.js');

const out = mkdtempSync(join(tmpdir(), 'oxy-account-ui-checks-'));
try {
  const command = bloomc.endsWith('.js') ? [process.execPath, bloomc] : [bloomc];
  const built = spawnSync(
    command[0],
    [...command.slice(1), 'build', pkg, '--out', out, '--lib', '--emit', 'js', '--no-cache'],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );
  if (built.status !== 0) process.exit(built.status ?? 1);

  // `--lib` imports an `@Observable` class's base from `@oxy.so/bloom-language/core`, the React
  // path's entry, which this package does not install (reported to the compiler's owner: the
  // base is React-free and belongs in the library's own runtime files, as the std does). The
  // checks read the model's fields directly, so the base's `$set` is all they need: write it.
  const shim = join(out, 'node_modules', '@oxy.so', 'bloom-language');
  mkdirSync(shim, { recursive: true });
  writeFileSync(
    join(shim, 'package.json'),
    JSON.stringify({
      name: '@oxy.so/bloom-language',
      type: 'module',
      exports: { './core': './core.js' },
    }),
  );
  writeFileSync(
    join(shim, 'core.js'),
    'export class Observable { $set(field, value) { this[field] = value; } }\n',
  );

  const rules = {};
  for (const file of ['SignInRules.js', 'SignUpRules.js', 'SignUpFlow.js']) {
    Object.assign(
      rules,
      await import(pathToFileURL(join(out, 'Sources', 'OxyAccountUI', file)).href),
    );
  }
  const checks = await import(
    pathToFileURL(join(out, 'Sources', 'OxyAccountUIChecks', 'Checks.js')).href
  );
  const lines = await checks.runChecks();

  let failed = false;
  // The contract's numbers, when the contracts package is installed beside this one.
  try {
    const contracts = await import('@oxy.so/contracts/client');
    for (const name of [
      'EMAIL_CODE_LENGTH',
      'EMAIL_SIGNIN_LONG_CODE_LENGTH',
      'EMAIL_SIGNIN_LONG_CODE_ALPHABET',
      'TOTP_DIGITS',
      'PASSWORD_MAX_LENGTH',
      'SIGN_IN_IDENTIFIER_MAX_LENGTH',
      'USERNAME_MIN_LENGTH',
      'USERNAME_MAX_LENGTH',
      'USERNAME_INVALID_MESSAGE',
      'RESERVED_USERNAME_MESSAGE',
      'NUMERIC_USERNAME_MESSAGE',
      'BOT_USERNAME_INVALID_MESSAGE',
      'MIN_BIRTH_YEAR',
      'MINIMUM_UNSUPERVISED_AGE_YEARS',
    ]) {
      if (rules[name] !== contracts[name]) {
        console.error(`${name}: Bloom has ${rules[name]}, the contract ${contracts[name]}`);
        failed = true;
      }
    }
  } catch (error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    console.log('contracts not installed: the numbers were not compared');
  }

  // Every catalog key the model names is one the screens can show.
  const english = JSON.parse(
    readFileSync(join(pkg, 'Resources', 'Localizable', 'en-US.json'), 'utf8'),
  );
  for (const key of new Set(
    lines.join(' ').match(/\b(?:signin|signup|emailCode|usernamePolicy)\.[\w.]+\w/g) ?? [],
  )) {
    if (!(key in english)) {
      console.error(`${key} is not in the en-US catalog`);
      failed = true;
    }
  }

  const text = `${lines.join('\n')}\n`;
  if (update) {
    writeFileSync(expectedFile, text);
    console.log(`wrote ${lines.length} lines`);
  } else {
    const expected = readFileSync(expectedFile, 'utf8');
    if (expected !== text) {
      const want = expected.split('\n');
      const got = text.split('\n');
      for (let i = 0; i < Math.max(want.length, got.length); i++) {
        if (want[i] !== got[i])
          console.error(`line ${i + 1}\n  expected: ${want[i]}\n  got:      ${got[i]}`);
      }
      failed = true;
    } else {
      console.log(`${lines.length} lines, as expected`);
    }
  }
  if (failed) process.exit(1);
} finally {
  rmSync(out, { recursive: true, force: true });
}

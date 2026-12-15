#!/usr/bin/env bun
/**
 * Runs the sign-in model's checks (`OxyAccountUIChecks/`) on the TypeScript backend and
 * compares the lines with `expected.txt`, which every backend must print (Kotlin through
 * bloom-native). Also holds `SignInRules.bloom`'s numbers equal to `@oxy.so/contracts/client`.
 *
 *   bun checks/run.mjs            check
 *   bun checks/run.mjs --update   rewrite expected.txt
 *
 * The package is built for the web (`--platform web`): the screens choose their copy with
 * `#if os(web)`, and a build that names no platform refuses them.
 *
 * BLOOMC can override this package's compiler. The compiler supplies the implicit Bloom module.
 *
 * The build reads the account UI, its checks and the module they import from core's
 * package, staged as a `Package.bloom` package in a temporary directory (`Sources/OxyCore` from
 * `../core/lib/OxyCore`, `Sources/OxyAccountUI` from `ui/OxyAccountUI`, `Sources/OxyAccountUIChecks`,
 * `Resources/`). Each module's web files are taken: `X.web.bloom` for
 * `X.bloom`, and no `.native`, `.android` or `.ios` file.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, '..');
const core = join(pkg, '..', 'core');
const expectedFile = join(here, 'expected.txt');
const update = process.argv.includes('--update');

// Services consumes Core. The host compiles both against one embedded runtime,
// so compiling alone cannot detect a stale React kit version in a manifest.
const languageFloor = (root) =>
  Bun.JSONC.parse(readFileSync(join(root, 'bloom.json'), 'utf8')).dependencies.Bloom;
const host = join(pkg, '../../docs/auth/examples/oxy-host-app');
assert.equal(languageFloor(core), '3.0.0', 'Core should declare the Bloom language runtime');
assert.equal(languageFloor(pkg), languageFloor(core), 'Services and Core should agree on Bloom');
assert.equal(languageFloor(host), languageFloor(core), 'The sample host should agree with Core');

const bloomc =
  process.env.BLOOMC ??
  createRequire(join(pkg, 'package.json'))
    .resolve('@oxy.so/bloom-language-compiler/package.json')
    .replace(/package\.json$/, 'js/bloomc.js');

/**
 * The web build's `.bloom` files of `from` (not its folders, not its tests) copied into `to`: a file's
 * `.web.bloom` alternative under the plain name, and no other platform's file.
 */
function copyModule(from, to) {
  mkdirSync(to, { recursive: true });
  const names = readdirSync(from).filter(
    (name) =>
      /^\w.*\.bloom$/.test(name) &&
      !/\.test(\.\w+)?\.bloom$/.test(name) &&
      !/\.(native|android|ios)\.bloom$/.test(name) &&
      statSync(join(from, name)).isFile(),
  );
  for (const name of names) {
    const web = name.replace(/\.bloom$/, '.web.bloom');
    if (!name.endsWith('.web.bloom') && names.includes(web)) continue;
    cpSync(join(from, name), join(to, name.replace(/\.web\.bloom$/, '.bloom')));
  }
}

/** OxyCore, OxyAccountUI and its checks as a `Package.bloom` package in `dir`. */
function stage(dir) {
  copyModule(join(core, 'lib', 'OxyCore'), join(dir, 'Sources', 'OxyCore'));
  copyModule(join(pkg, 'ui', 'OxyAccountUI'), join(dir, 'Sources', 'OxyAccountUI'));
  copyModule(join(here, 'OxyAccountUIChecks'), join(dir, 'Sources', 'OxyAccountUIChecks'));
  cpSync(join(pkg, 'Resources'), join(dir, 'Resources'), { recursive: true });
  writeFileSync(
    join(dir, 'Package.bloom'),
    `let package = Package(
  name: "OxyAccountUI",
  targets: [
    .module("OxyCore"),
    .module("OxyAccountUI", dependencies: ["OxyCore"]),
    .module("OxyAccountUIChecks", dependencies: ["OxyCore", "OxyAccountUI"]),
  ]
)
`,
  );
}

const staged = mkdtempSync(join(tmpdir(), 'oxy-account-ui-src-'));
const out = mkdtempSync(join(tmpdir(), 'oxy-account-ui-checks-'));
try {
  stage(staged);
  const command = bloomc.endsWith('.js') ? [process.execPath, bloomc] : [bloomc];
  const built = spawnSync(
    command[0],
    [
      ...command.slice(1),
      'build',
      staged,
      '--out',
      out,
      '--lib',
      '--platform',
      'web',
      '--emit',
      'js',
      '--no-cache',
    ],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );
  if (built.status !== 0) process.exit(built.status ?? 1);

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
  // The contract's numbers, from its source in this repository (run with bun, which reads TS).
  const contracts = {
    ...(await import(join(pkg, '..', 'contracts', 'src', 'client', 'index.ts'))),
    ...(await import(join(pkg, '..', 'contracts', 'src', 'client', 'age.ts'))),
  };
  for (const name of [
    'EMAIL_CODE_LENGTH',
    'EMAIL_SIGNIN_LONG_CODE_LENGTH',
    'EMAIL_SIGNIN_LONG_CODE_ALPHABET',
    'TOTP_DIGITS',
    'PASSWORD_MAX_LENGTH',
    'PASSWORD_MIN_LENGTH',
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

  // Every catalog key the model names is one the screens can show.
  const english = JSON.parse(
    readFileSync(join(pkg, 'Resources', 'Localizable', 'en.json'), 'utf8'),
  );
  for (const key of new Set(
    lines
      .join(' ')
      .match(
        /\b(?:signin|signup|emailCode|usernamePolicy|accountSwitcher|accountMenu|common)\.[\w.]+\w/g,
      ) ?? [],
  )) {
    if (!(key in english)) {
      console.error(`${key} is not in the en catalog`);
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
  rmSync(staged, { recursive: true, force: true });
}

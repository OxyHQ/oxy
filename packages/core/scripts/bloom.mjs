#!/usr/bin/env node
/**
 * Compiles core's Bloom source (`bloom/Sources/OxyCore`, Bloom ADR 0004 D5) to TypeScript in
 * `src/bloom/<Name>.generated.ts`, which the package's own tsc builds as any other source.
 *
 *   node scripts/bloom.mjs           write the generated files
 *   node scripts/bloom.mjs --check   fail when a generated file is not what the source compiles to
 *
 * Until bloomc has a library output (`bloomc build --lib`), this does that part: a module's
 * `./X.bloom` imports become `./X.generated`, and a module that reaches the Bloom standard
 * library is refused, since the std's TypeScript runtime is not yet free of React and Expo,
 * which core never imports.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = join(root, 'bloom');
const target = join(root, 'src', 'bloom');
const check = process.argv.includes('--check');
/**
 * The modules core's TypeScript takes. `Credentials.bloom` (the actor that owns the lane
 * natively) joins once bloomc emits a TS class API (`@jsClass`) and a React-free std runtime.
 */
const SHIPPED = ['TokenClaims', 'TokenLane', 'RequestPolicy', 'LinkedClient'];

const bloomc =
  process.env.BLOOMC ??
  createRequire(import.meta.url)
    .resolve('@oxy.so/bloom-language-compiler/package.json')
    .replace(/package\.json$/, 'js/bloomc.js');

const out = mkdtempSync(join(tmpdir(), 'oxy-core-bloom-'));
try {
  const command = bloomc.endsWith('.js') ? [process.execPath, bloomc] : [bloomc];
  const built = spawnSync(
    command[0],
    [...command.slice(1), 'build', pkg, '--out', out, '--no-cache'],
    {
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );
  if (built.status !== 0) process.exit(built.status ?? 1);

  const names = SHIPPED;
  const stale = [];
  mkdirSync(target, { recursive: true });
  for (const name of names) {
    const code = readFileSync(join(out, 'Sources', 'OxyCore', `${name}.ts`), 'utf8');
    if (/from "[^"]*\.bloom\/std\//.test(code)) {
      console.error(
        `bloom/Sources/OxyCore/${name}.bloom reaches the Bloom standard library, whose TypeScript ` +
          'runtime still imports React and Expo; core cannot ship it yet.',
      );
      process.exit(1);
    }
    const text =
      `// Generated from bloom/Sources/OxyCore/${name}.bloom by scripts/bloom.mjs; do not edit.\n` +
      code
        .replace(/from "\.\/([A-Za-z0-9_]+)\.bloom"/g, 'from "./$1.generated"')
        .replace(/\n*\/\/# sourceMappingURL=.*\n?$/, '\n');
    const file = join(target, `${name}.generated.ts`);
    if (check) {
      if (!existsSync(file) || readFileSync(file, 'utf8') !== text) stale.push(file);
    } else {
      writeFileSync(file, text);
    }
  }
  const extra = readdirSync(target).filter(
    (file) =>
      file.endsWith('.generated.ts') && !names.includes(file.slice(0, -'.generated.ts'.length)),
  );
  for (const file of extra) {
    if (check) stale.push(join(target, file));
    else rmSync(join(target, file));
  }
  if (stale.length > 0) {
    console.error(
      `Out of date with bloom/Sources (run \`bun run generate:bloom\`):\n  ${stale.join('\n  ')}`,
    );
    process.exit(1);
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}

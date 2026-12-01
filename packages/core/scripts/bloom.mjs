#!/usr/bin/env node
/**
 * Compiles core's Bloom source (`bloom/Sources/OxyCore`, Bloom ADR 0004 D5) into `src/bloom/`
 * with `bloomc build --lib --emit ts`: TypeScript sources with `.js` specifiers, plus the parts of
 * the Bloom standard library they reach (`src/bloom/std/Bloom`, free of React and Expo). The
 * package's own tsc builds them into its ESM, CJS and types like any other source.
 *
 *   node scripts/bloom.mjs           write the generated files
 *   node scripts/bloom.mjs --check   fail when a generated file is not what the source compiles to
 *
 * Only `OxyCore` and what it imports are taken; the `Conformance` module is the cross-backend
 * program (`bloom/conformance/run.sh`) and never ships. `src/bloom/index.ts` re-exports every
 * OxyCore file: it is the `@oxy.so/core/bloom` entry a Bloom app's `import OxyCore` compiles to.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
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
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = join(root, 'bloom');
const target = join(root, 'src', 'bloom');
const check = process.argv.includes('--check');
const HEADER =
  '// Generated from bloom/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.\n';

const bloomc =
  process.env.BLOOMC ??
  createRequire(import.meta.url)
    .resolve('@oxy.so/bloom-language-compiler/package.json')
    .replace(/package\.json$/, 'js/bloomc.js');

/** Every file under `dir`, relative to it. */
function walk(dir, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path, base) : [relative(base, path)];
  });
}

const out = mkdtempSync(join(tmpdir(), 'oxy-core-bloom-'));
try {
  const command = bloomc.endsWith('.js') ? [process.execPath, bloomc] : [bloomc];
  const built = spawnSync(
    command[0],
    [...command.slice(1), 'build', pkg, '--out', out, '--lib', '--emit', 'ts', '--no-cache'],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );
  if (built.status !== 0) process.exit(built.status ?? 1);

  // OxyCore's modules and, transitively, the files they import.
  const entries = walk(join(out, 'Sources', 'OxyCore'))
    .filter((file) => file.endsWith('.ts'))
    .map((file) => join('Sources', 'OxyCore', file));
  const taken = new Set();
  const pending = [...entries];
  while (pending.length > 0) {
    const file = pending.pop();
    if (taken.has(file)) continue;
    taken.add(file);
    const code = readFileSync(join(out, file), 'utf8');
    for (const [, spec] of code.matchAll(/(?:from|import)\s+"(\.{1,2}\/[^"]+)"/g)) {
      const next = relative(out, resolve(dirname(join(out, file)), spec.replace(/\.js$/, '.ts')));
      if (next.startsWith('..')) throw new Error(`${file} imports ${spec}, outside the build`);
      pending.push(next);
    }
  }

  const wanted = new Map(
    [...taken].sort().map((file) => [file, HEADER + readFileSync(join(out, file), 'utf8')]),
  );
  // `@oxy.so/core/bloom`: every declaration of module OxyCore, under the names the TypeScript
  // backend gives them, for a Bloom app's `import OxyCore` (its files share one namespace, so
  // their names cannot collide). The Conformance module stays out.
  wanted.set(
    'index.ts',
    HEADER +
      entries
        .sort()
        .map((file) => `export * from './${file.replace(/\.ts$/, '.js')}';\n`)
        .join(''),
  );
  const stale = [];
  for (const [file, text] of wanted) {
    const path = join(target, file);
    if (check) {
      if (!existsSync(path) || readFileSync(path, 'utf8') !== text) stale.push(path);
    } else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
  }
  for (const file of walk(target)) {
    if (wanted.has(file)) continue;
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

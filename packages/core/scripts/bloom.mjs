#!/usr/bin/env node
/**
 * Compiles core's Bloom source (module `OxyCore`, `lib/OxyCore/` of the Bloom package whose
 * `bloom.json` sits beside package.json, Bloom ADR 0004 D5) into `src/bloom/` with
 * `bloomc build --lib --emit ts`: TypeScript sources with `.js` specifiers, plus the parts of
 * the Bloom standard library they reach (`src/bloom/std/Bloom`, free of React and Expo). The
 * package's own tsc builds them into its ESM, CJS and types like any other source.
 *
 *   node scripts/bloom.mjs           write the generated files
 *   node scripts/bloom.mjs --check   fail when a generated file is not what the source compiles to
 *
 * Only `OxyCore` and what it imports are taken; `OxyClient`, `OxyDeviceSession`, `OxyHost` and the
 * `Conformance` program (`conformance/run.sh`) never ship here. `src/bloom/index.ts`
 * re-exports every OxyCore file: it is the `@oxy.so/core/bloom` entry a Bloom app's
 * `import OxyCore` compiles to.
 *
 * The Bloom package is laid out by its folders (Bloom ADR 0012). OxyCore imports nothing of its
 * own package, so its files are built as a one-module `Package.bloom` package in a temporary
 * directory (`Sources/OxyCore`): the compiler this package pins reads that form (it predates
 * bloom.json), the build reads nothing but OxyCore, and the generated paths
 * (`src/bloom/Sources/OxyCore`) stay what they were.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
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
const oxyCore = join(root, 'lib', 'OxyCore');
const target = join(root, 'src', 'bloom');
const check = process.argv.includes('--check');
const HEADER =
  '// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.\n';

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

/** Module OxyCore as a package of its own: its files (not its tests) under `Sources/OxyCore`. */
function stageOxyCore(dir) {
  const sources = join(dir, 'Sources', 'OxyCore');
  mkdirSync(sources, { recursive: true });
  for (const name of readdirSync(oxyCore)) {
    const file = join(oxyCore, name);
    if (
      /^\w.*\.bloom$/.test(name) &&
      !/\.test(\.\w+)?\.bloom$/.test(name) &&
      statSync(file).isFile()
    ) {
      copyFileSync(file, join(sources, name));
    }
  }
  const bloom = JSON.parse(
    readFileSync(join(root, 'bloom.json'), 'utf8')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,(\s*[}\]])/g, '$1'),
  ).dependencies.Bloom;
  writeFileSync(
    join(dir, 'Package.bloom'),
    `let package = Package(\n  name: "OxyCore",\n  dependencies: [.package("Bloom", from: "${bloom}")],\n  targets: [.module("OxyCore")]\n)\n`,
  );
}

const staged = mkdtempSync(join(tmpdir(), 'oxy-core-bloom-src-'));
const out = mkdtempSync(join(tmpdir(), 'oxy-core-bloom-'));
try {
  stageOxyCore(staged);
  const command = bloomc.endsWith('.js') ? [process.execPath, bloomc] : [bloomc];
  const built = spawnSync(
    command[0],
    [...command.slice(1), 'build', staged, '--out', out, '--lib', '--emit', 'ts', '--no-cache'],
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
    // `from "…"`, a bare `import "…"`, and a type-only `import("…")` (the 2.x std's `Glyph`).
    for (const [, spec] of code.matchAll(/(?:from\s+|import\s+|import\()"(\.{1,2}\/[^"]+)"/g)) {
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
      `Out of date with lib/OxyCore/ (run \`bun run generate:bloom\`):\n  ${stale.join('\n  ')}`,
    );
    process.exit(1);
  }
} finally {
  rmSync(out, { recursive: true, force: true });
  rmSync(staged, { recursive: true, force: true });
}

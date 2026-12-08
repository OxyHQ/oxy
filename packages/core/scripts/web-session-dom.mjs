#!/usr/bin/env node
/**
 * The proof that a page with no React runs the Oxy session (`createWebSession`).
 *
 *   bun run build && node scripts/web-session-dom.mjs
 *
 * `web-session-dom/` is a Bloom package whose page imports the session through a
 * binding module (`bindings/OxySession`, `extern module "@oxy.so/core/session"`).
 * This builds it with `bloom build web --renderer dom` (the package's built
 * `dist/`, as an app would get it from npm) and fails unless:
 *
 * 1. no module of React, React DOM or React Native is in any chunk (read from
 *    a development build, whose modules are named);
 * 2. `socket.io-client` and its transport are only in chunks the page loads
 *    with `import()`, never in the entry's static graph;
 * 3. `buffer` is not in the entry's static graph either: `./session` imports
 *    only the `getRandomValues` shim, not the global `Buffer` (~10 KiB gzip).
 *
 * Then it builds the release bundle and prints what the page loads up front.
 *
 * The page is a `bloom.json` package (Bloom ADR 0012), so BLOOMC must name a compiler that reads
 * it (the toolchain's `bloom`, or a `bloomc.js`); the one this package pins predates bloom.json.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const CORE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = join(CORE, 'web-session-dom');
const DIST = join(PAGE, '.bloom/dist/web');
const BLOOMC =
  process.env.BLOOMC ?? join(CORE, 'node_modules/@oxy.so/bloom-language-compiler/js/bloomc.js');
const VIEW = 'SessionPage/SessionPage';

const REACT = /node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?(react|react-dom|react-native)\//;
const SOCKET =
  /node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?(socket\.io-client|engine\.io-client)\//;
// The bundler names the `buffer` package `node:buffer`.
const BUFFER = /^node:buffer$|node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?buffer\//;

function build(development) {
  const command = BLOOMC.endsWith('.js') ? [process.execPath, BLOOMC] : [BLOOMC];
  const args = [...command.slice(1), 'build', 'web', '--renderer', 'dom', '--view', VIEW];
  if (development) args.push('--dev');
  const result = spawnSync(command[0], args, { cwd: PAGE, stdio: 'inherit' });
  if (result.status !== 0) throw new Error('bloom build web --renderer dom failed');
}

/** Every chunk of the build: its file, its named modules and the chunks it imports. */
function chunks() {
  return readdirSync(DIST)
    .filter((file) => file.endsWith('.js'))
    .map((file) => {
      const text = readFileSync(join(DIST, file), 'utf8');
      const modules = [...text.matchAll(/^\/\/ (\S+)$/gm)].map((m) => m[1]);
      const staticImports = [
        ...text.matchAll(/^(?:import|export)\b[^;]*?from\s*"\.\/([^"]+)"/gms),
      ].map((m) => m[1]);
      return { file, text, modules, staticImports };
    });
}

/** The chunks the entry loads before it runs: itself and its static imports, transitively. */
function upFront(all) {
  const byFile = new Map(all.map((chunk) => [chunk.file, chunk]));
  const seen = new Set();
  const stack = ['entry.js'];
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file) || !byFile.has(file)) continue;
    seen.add(file);
    stack.push(...byFile.get(file).staticImports);
  }
  return seen;
}

const failures = [];

build(true);
const development = chunks();
const initial = upFront(development);
for (const chunk of development) {
  for (const module of chunk.modules) {
    if (REACT.test(module)) failures.push(`${chunk.file} holds ${module}`);
    if ((SOCKET.test(module) || BUFFER.test(module)) && initial.has(chunk.file)) {
      failures.push(`${chunk.file} is loaded up front and holds ${module}`);
    }
  }
}
if (!development.some((chunk) => chunk.modules.some((m) => m.endsWith('session/webSession.js')))) {
  failures.push('the bundle does not hold createWebSession (is dist/ built?)');
}
if (!development.some((chunk) => chunk.modules.some((m) => SOCKET.test(m)))) {
  failures.push('socket.io-client is in no chunk: the device socket would not load');
}

build(false);
const release = chunks();
const loaded = upFront(release);
let raw = 0;
let gzip = 0;
for (const chunk of release) {
  if (!loaded.has(chunk.file)) continue;
  raw += chunk.text.length;
  gzip += gzipSync(chunk.text).length;
}
console.log(
  `web-session-dom: up front ${[...loaded].join(', ')}: ${(raw / 1024).toFixed(1)} KiB, ` +
    `${(gzip / 1024).toFixed(1)} KiB gzip; ${release.length - loaded.size} chunk(s) on demand`,
);

if (failures.length > 0) {
  for (const failure of failures) console.error(`web-session-dom: ${failure}`);
  process.exit(1);
}
console.log(
  'web-session-dom: no React in any chunk; socket.io-client only on demand; no buffer up front',
);

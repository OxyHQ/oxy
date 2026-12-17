#!/usr/bin/env node
/**
 * `oxy-pinned-bun`: the Bun a repository pins, never whatever `bun` is on PATH.
 *
 * A hook that runs its checks under another Bun either fails for nothing or tests
 * the wrong thing: oxy pins bun@1.4.3, and its lockfile check regenerates bun.lock
 * with the `bun` on PATH, so a machine whose global Bun is 1.4.5 wrote a different
 * lockfile and every push from it failed on a clean main.
 *
 *   oxy-pinned-bun [repo-root]   prints a directory holding `bun` and `bunx` at the
 *                                pinned version; put it first on PATH
 *
 * The pin is the root `package.json` `packageManager` (`bun@x.y.z`) or `.bun-version`,
 * one source: both present and different is an error, as CI's
 * `bun-version-file: package.json` reads the same field. The Bun comes from, in order:
 *
 *   1. the `bun` on PATH, when it already is the pinned version (and has `bunx` beside it);
 *   2. the cache, `$XDG_CACHE_HOME/oxy/bun/<version>-<platform>/bin` (default `~/.cache`);
 *   3. a download of `@oven/bun-<platform>@<version>` from the npm registry into that
 *      cache, checked against the registry's sha512 integrity and `bun --version`.
 *
 * When none works (offline with an empty cache) it fails with the exact command that
 * fills the cache. It never falls back to another version.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REGISTRY = 'https://registry.npmjs.org';

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export class PinnedBunError extends Error {}

/** `{ version, source }` for the Bun the repository at `root` pins. */
export function readBunPin(root) {
  const pins = [];
  const manifestPath = join(root, 'package.json');
  if (existsSync(manifestPath)) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (error) {
      throw new PinnedBunError(`package.json cannot be parsed: ${error.message}`);
    }
    const field = manifest.packageManager;
    if (typeof field === 'string' && field.startsWith('bun@')) {
      // `bun@1.4.3+sha512.<hash>` is Corepack's spelling; the hash is not the version.
      pins.push({
        version: field.slice('bun@'.length).split('+')[0],
        source: 'package.json packageManager',
      });
    }
  }
  const dotfilePath = join(root, '.bun-version');
  if (existsSync(dotfilePath)) {
    pins.push({
      version: readFileSync(dotfilePath, 'utf8').trim().replace(/^v/, ''),
      source: '.bun-version',
    });
  }
  if (pins.length === 0) {
    throw new PinnedBunError(
      `${root} pins no Bun: set "packageManager": "bun@<x.y.z>" in its package.json.`,
    );
  }
  for (const pin of pins) {
    if (!EXACT_VERSION.test(pin.version)) {
      throw new PinnedBunError(
        `${pin.source} pins Bun "${pin.version}", which is not an exact version (x.y.z).`,
      );
    }
  }
  if (pins.length > 1 && pins[0].version !== pins[1].version) {
    throw new PinnedBunError(
      `Bun is pinned twice and differently: ${pins[0].version} in ${pins[0].source}, ` +
        `${pins[1].version} in ${pins[1].source}. Keep one pin (packageManager).`,
    );
  }
  return pins[0];
}

/** The npm package that carries the Bun binary for this platform, e.g. `bun-linux-x64`. */
export function platformPackage({
  platform = process.platform,
  arch = process.arch,
  musl = isMusl(),
} = {}) {
  const cpu = { x64: 'x64', arm64: 'aarch64' }[arch];
  const os = { linux: 'linux', darwin: 'darwin', freebsd: 'freebsd', win32: 'windows' }[platform];
  if (!cpu || !os) {
    throw new PinnedBunError(`Bun publishes no build for ${platform}-${arch}.`);
  }
  return `bun-${os}-${cpu}${os === 'linux' && musl ? '-musl' : ''}`;
}

function isMusl() {
  if (process.platform !== 'linux') return false;
  const header = process.report?.getReport?.().header;
  return header ? !header.glibcVersionRuntime : false;
}

export function defaultCacheDir(env = process.env, home = homedir()) {
  return join(env.XDG_CACHE_HOME || join(home, '.cache'), 'oxy', 'bun');
}

const exe = (name, platform = process.platform) => (platform === 'win32' ? `${name}.exe` : name);

function isExecutable(file) {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The version a `bun` binary reports, or null when it does not run. */
export function bunVersionOf(file) {
  const result = spawnSync(file, ['--version'], { encoding: 'utf8', timeout: 15_000 });
  return result.status === 0 ? result.stdout.trim() : null;
}

/** The directory of the first `bun` on PATH, when it is `version` and has `bunx` beside it. */
function fromPath(version, pathEnv, runVersion) {
  for (const dir of (pathEnv ?? '').split(delimiter)) {
    if (!dir) continue;
    const bun = join(dir, exe('bun'));
    if (!isExecutable(bun)) continue;
    // Only the first `bun` matters: it is the one every child process would run.
    if (runVersion(bun) !== version) return null;
    return isExecutable(join(dir, exe('bunx'))) ? dir : null;
  }
  return null;
}

/** The exact shell command that puts the pinned Bun in the cache by hand. */
export function fixCommand({ version, pkg, binDir }) {
  const target = dirname(binDir);
  return (
    `mkdir -p "${binDir}" && ` +
    `curl -fsSL ${REGISTRY}/@oven/${pkg}/-/${pkg}-${version}.tgz ` +
    `| tar -xz -C "${target}" --strip-components=1 package/bin/bun && ` +
    `ln -sf bun "${binDir}/bunx"`
  );
}

async function download({ version, pkg, binDir, fetchImpl, runVersion, log }) {
  const meta = await fetchImpl(`${REGISTRY}/@oven/${pkg}/${version}`);
  if (!meta.ok) throw new Error(`the registry answered ${meta.status} for @oven/${pkg}@${version}`);
  const { dist } = await meta.json();
  const [algorithm, expected] = String(dist?.integrity ?? '').split('-');
  if (algorithm !== 'sha512' || !expected || !dist?.tarball) {
    throw new Error(`@oven/${pkg}@${version} has no sha512 integrity in the registry`);
  }
  log(`Fetching Bun ${version} (${pkg}) into ${dirname(binDir)} ...`);
  const response = await fetchImpl(dist.tarball);
  if (!response.ok) throw new Error(`the registry answered ${response.status} for ${dist.tarball}`);
  const tarball = Buffer.from(await response.arrayBuffer());
  const actual = createHash('sha512').update(tarball).digest('base64');
  if (actual !== expected) {
    throw new Error(`${dist.tarball} does not match its sha512 integrity; nothing was installed`);
  }

  const cacheDir = dirname(dirname(binDir));
  mkdirSync(cacheDir, { recursive: true });
  const staging = mkdtempSync(join(cacheDir, '.staging-'));
  try {
    const archive = join(staging, 'bun.tgz');
    writeFileSync(archive, tarball);
    const unpacked = join(staging, 'out');
    mkdirSync(unpacked);
    execFileSync('tar', [
      '-xzf',
      archive,
      '-C',
      unpacked,
      '--strip-components=1',
      `package/bin/${exe('bun')}`,
    ]);
    rmSync(archive);
    const bun = join(unpacked, 'bin', exe('bun'));
    const got = runVersion(bun);
    if (got !== version) {
      throw new Error(`the downloaded Bun reports ${got ?? 'nothing'}, not ${version}`);
    }
    symlinkSync(exe('bun'), join(unpacked, 'bin', exe('bunx')));
    try {
      renameSync(unpacked, dirname(binDir));
    } catch (error) {
      // Another hook filled the cache first; theirs is as good as ours.
      if (!existsSync(join(binDir, exe('bun')))) throw error;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * `{ version, source, binDir, from }`: a directory whose `bun` and `bunx` are the pinned
 * version. Throws a PinnedBunError, carrying the fix, when it cannot get one.
 */
export async function resolvePinnedBun({
  root,
  cacheDir = defaultCacheDir(),
  pathEnv = process.env.PATH,
  fetchImpl = globalThis.fetch,
  runVersion = bunVersionOf,
  platform,
  log = () => {},
} = {}) {
  const { version, source } = readBunPin(root);

  const onPath = fromPath(version, pathEnv, runVersion);
  if (onPath) return { version, source, binDir: onPath, from: 'path' };

  const pkg = platformPackage(platform);
  const binDir = join(cacheDir, `${version}-${pkg.slice('bun-'.length)}`, 'bin');
  const cached = join(binDir, exe('bun'));
  if (isExecutable(cached) && runVersion(cached) === version) {
    if (!existsSync(join(binDir, exe('bunx')))) symlinkSync(exe('bun'), join(binDir, exe('bunx')));
    return { version, source, binDir, from: 'cache' };
  }
  if (existsSync(dirname(binDir))) rmSync(dirname(binDir), { recursive: true, force: true });

  try {
    await download({ version, pkg, binDir, fetchImpl, runVersion, log });
  } catch (error) {
    throw new PinnedBunError(
      `This repository pins Bun ${version} (${source}), it is not on PATH or in the cache, ` +
        `and it could not be fetched: ${error instanceof Error ? error.message : String(error)}.\n` +
        `Its checks never run under another Bun. Fetch it once, online:\n\n  ${fixCommand({ version, pkg, binDir })}\n`,
    );
  }
  return { version, source, binDir, from: 'download' };
}

async function main() {
  const root = resolve(process.argv[2] ?? process.cwd());
  try {
    const { binDir } = await resolvePinnedBun({
      root,
      log: (line) => console.error(`oxy-pinned-bun: ${line}`),
    });
    console.log(binDir);
  } catch (error) {
    console.error(`oxy-pinned-bun: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

// Run as a program (the hook, or `node_modules/.bin/oxy-pinned-bun`, a symlink), not when imported.
const invoked = process.argv[1] && existsSync(process.argv[1]) ? realpathSync(process.argv[1]) : '';
if (invoked === realpathSync(fileURLToPath(import.meta.url))) await main();

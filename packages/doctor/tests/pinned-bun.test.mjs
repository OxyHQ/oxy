import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PinnedBunError,
  REGISTRY,
  platformPackage,
  readBunPin,
  resolvePinnedBun,
} from '../src/pinned-bun.mjs';

const CLI = fileURLToPath(new URL('../src/pinned-bun.mjs', import.meta.url));
const PLATFORM = { platform: 'linux', arch: 'x64', musl: false };

const dirs = [];
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), `oxy-pinned-bun-${prefix}-`));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repo({ packageManager, bunVersion } = {}) {
  const root = tempDir('repo');
  const manifest = { name: 'app' };
  if (packageManager !== undefined) manifest.packageManager = packageManager;
  writeFileSync(join(root, 'package.json'), JSON.stringify(manifest));
  if (bunVersion !== undefined) writeFileSync(join(root, '.bun-version'), `${bunVersion}\n`);
  return root;
}

/** A directory with a `bun` (and `bunx`) that reports `version`. */
function fakeBunDir(version, { bunx = true } = {}) {
  const dir = tempDir('bin');
  const script = `#!/bin/sh\necho ${version}\n`;
  writeFileSync(join(dir, 'bun'), script);
  chmodSync(join(dir, 'bun'), 0o755);
  if (bunx) {
    writeFileSync(join(dir, 'bunx'), script);
    chmodSync(join(dir, 'bunx'), 0o755);
  }
  return dir;
}

/** A registry that serves `@oven/bun-linux-x64@version` as a tarball whose `bun` reports `reports`. */
function fakeRegistry(version, { reports = version, corrupt = false } = {}) {
  const work = tempDir('tgz');
  mkdirSync(join(work, 'package', 'bin'), { recursive: true });
  writeFileSync(join(work, 'package', 'bin', 'bun'), `#!/bin/sh\necho ${reports}\n`);
  chmodSync(join(work, 'package', 'bin', 'bun'), 0o755);
  execFileSync('tar', ['-czf', join(work, 'bun.tgz'), '-C', work, 'package']);
  const tarball = readFileSync(join(work, 'bun.tgz'));
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  const tarballUrl = `${REGISTRY}/@oven/bun-linux-x64/-/bun-linux-x64-${version}.tgz`;
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    if (url === `${REGISTRY}/@oven/bun-linux-x64/${version}`) {
      return Response.json({ dist: { tarball: tarballUrl, integrity } });
    }
    if (url === tarballUrl) {
      return new Response(corrupt ? Buffer.concat([tarball, Buffer.from('x')]) : tarball);
    }
    return new Response('not found', { status: 404 });
  };
  return { fetchImpl, requests };
}

const offline = async () => {
  throw new TypeError('fetch failed');
};

describe('readBunPin', () => {
  test('reads packageManager', () => {
    expect(readBunPin(repo({ packageManager: 'bun@1.4.3' }))).toEqual({
      version: '1.4.3',
      source: 'package.json packageManager',
    });
  });

  test('drops the Corepack hash', () => {
    expect(readBunPin(repo({ packageManager: 'bun@1.4.3+sha512.abc' })).version).toBe('1.4.3');
  });

  test('reads .bun-version where a repository uses that', () => {
    expect(readBunPin(repo({ bunVersion: 'v1.4.5' }))).toEqual({
      version: '1.4.5',
      source: '.bun-version',
    });
  });

  test('two pins that agree are one pin', () => {
    expect(readBunPin(repo({ packageManager: 'bun@1.4.5', bunVersion: '1.4.5' })).version).toBe(
      '1.4.5',
    );
  });

  test('two pins that disagree are an error', () => {
    expect(() => readBunPin(repo({ packageManager: 'bun@1.4.3', bunVersion: '1.4.5' }))).toThrow(
      /pinned twice and differently: 1\.4\.3 .* 1\.4\.5/,
    );
  });

  test('no pin, or another package manager, is an error', () => {
    expect(() => readBunPin(repo())).toThrow(PinnedBunError);
    expect(() => readBunPin(repo({ packageManager: 'pnpm@11.1.3' }))).toThrow(/pins no Bun/);
  });

  test('a range or a tag is not a pin', () => {
    expect(() => readBunPin(repo({ packageManager: 'bun@^1.4.3' }))).toThrow(
      /not an exact version/,
    );
    expect(() => readBunPin(repo({ bunVersion: 'latest' }))).toThrow(/not an exact version/);
  });
});

describe('platformPackage', () => {
  test('names the npm package that carries the binary', () => {
    expect(platformPackage(PLATFORM)).toBe('bun-linux-x64');
    expect(platformPackage({ platform: 'linux', arch: 'x64', musl: true })).toBe(
      'bun-linux-x64-musl',
    );
    expect(platformPackage({ platform: 'linux', arch: 'arm64', musl: false })).toBe(
      'bun-linux-aarch64',
    );
    expect(platformPackage({ platform: 'darwin', arch: 'arm64' })).toBe('bun-darwin-aarch64');
    expect(platformPackage({ platform: 'darwin', arch: 'x64' })).toBe('bun-darwin-x64');
  });

  test('refuses a platform Bun does not build for', () => {
    expect(() => platformPackage({ platform: 'aix', arch: 'ppc64' })).toThrow(PinnedBunError);
  });
});

describe('resolvePinnedBun', () => {
  test('uses the bun on PATH when it already is the pinned version', async () => {
    const root = repo({ packageManager: 'bun@1.4.3' });
    const onPath = fakeBunDir('1.4.3');
    const result = await resolvePinnedBun({
      root,
      cacheDir: tempDir('cache'),
      pathEnv: onPath,
      fetchImpl: offline,
      platform: PLATFORM,
    });
    expect(result).toMatchObject({ version: '1.4.3', binDir: onPath, from: 'path' });
  });

  test('a newer bun first on PATH is never used: the pinned one is fetched, verified and cached', async () => {
    const root = repo({ packageManager: 'bun@1.4.3' });
    const newer = fakeBunDir('1.4.5');
    const cacheDir = tempDir('cache');
    const registry = fakeRegistry('1.4.3');
    const result = await resolvePinnedBun({
      root,
      cacheDir,
      pathEnv: newer,
      fetchImpl: registry.fetchImpl,
      platform: PLATFORM,
    });
    expect(result.from).toBe('download');
    expect(result.binDir).toBe(join(cacheDir, '1.4.3-linux-x64', 'bin'));
    expect(
      spawnSync(join(result.binDir, 'bun'), ['--version'], { encoding: 'utf8' }).stdout.trim(),
    ).toBe('1.4.3');
    expect(existsSync(join(result.binDir, 'bunx'))).toBe(true);
    // No staging leftovers beside the cached version.
    expect(spawnSync('ls', ['-A', cacheDir], { encoding: 'utf8' }).stdout.trim()).toBe(
      '1.4.3-linux-x64',
    );

    // Offline afterwards: served from the cache, no request at all.
    const again = await resolvePinnedBun({
      root,
      cacheDir,
      pathEnv: newer,
      fetchImpl: offline,
      platform: PLATFORM,
    });
    expect(again).toMatchObject({ binDir: result.binDir, from: 'cache' });
  });

  test('a bun on PATH without bunx beside it is not enough', async () => {
    const root = repo({ packageManager: 'bun@1.4.3' });
    const registry = fakeRegistry('1.4.3');
    const result = await resolvePinnedBun({
      root,
      cacheDir: tempDir('cache'),
      pathEnv: fakeBunDir('1.4.3', { bunx: false }),
      fetchImpl: registry.fetchImpl,
      platform: PLATFORM,
    });
    expect(result.from).toBe('download');
  });

  test('offline with an empty cache fails with the exact command that fixes it', async () => {
    const root = repo({ packageManager: 'bun@1.4.3' });
    const cacheDir = tempDir('cache');
    const binDir = join(cacheDir, '1.4.3-linux-x64', 'bin');
    const attempt = resolvePinnedBun({
      root,
      cacheDir,
      pathEnv: fakeBunDir('1.4.5'),
      fetchImpl: offline,
      platform: PLATFORM,
    });
    await expect(attempt).rejects.toThrow(PinnedBunError);
    const message = await attempt.catch((error) => error.message);
    expect(message).toContain('pins Bun 1.4.3 (package.json packageManager)');
    expect(message).toContain(
      `mkdir -p "${binDir}" && curl -fsSL ${REGISTRY}/@oven/bun-linux-x64/-/bun-linux-x64-1.4.3.tgz ` +
        `| tar -xz -C "${join(cacheDir, '1.4.3-linux-x64')}" --strip-components=1 package/bin/bun && ` +
        `ln -sf bun "${binDir}/bunx"`,
    );
  });

  test('the printed command fills the cache the resolver then reads', async () => {
    const root = repo({ packageManager: 'bun@1.4.3' });
    const cacheDir = tempDir('cache');
    const message = await resolvePinnedBun({
      root,
      cacheDir,
      pathEnv: '',
      fetchImpl: offline,
      platform: PLATFORM,
    }).catch((error) => error.message);
    // Swap the network for a local tarball of the same shape and run the command as printed.
    const work = tempDir('manual');
    mkdirSync(join(work, 'package', 'bin'), { recursive: true });
    writeFileSync(join(work, 'package', 'bin', 'bun'), '#!/bin/sh\necho 1.4.3\n');
    chmodSync(join(work, 'package', 'bin', 'bun'), 0o755);
    execFileSync('tar', ['-czf', join(work, 'bun.tgz'), '-C', work, 'package']);
    const command = message
      .split('\n')
      .find((line) => line.trim().startsWith('mkdir -p'))
      .trim()
      .replace(/curl -fsSL \S+/, `cat "${join(work, 'bun.tgz')}"`);
    execFileSync('sh', ['-c', command]);
    const result = await resolvePinnedBun({
      root,
      cacheDir,
      pathEnv: '',
      fetchImpl: offline,
      platform: PLATFORM,
    });
    expect(result.from).toBe('cache');
  });

  test('a tarball that does not match its integrity installs nothing', async () => {
    const root = repo({ packageManager: 'bun@1.4.3' });
    const cacheDir = tempDir('cache');
    await expect(
      resolvePinnedBun({
        root,
        cacheDir,
        pathEnv: '',
        fetchImpl: fakeRegistry('1.4.3', { corrupt: true }).fetchImpl,
        platform: PLATFORM,
      }),
    ).rejects.toThrow(/does not match its sha512 integrity/);
    expect(existsSync(join(cacheDir, '1.4.3-linux-x64'))).toBe(false);
  });

  test('a download that reports another version installs nothing', async () => {
    const root = repo({ packageManager: 'bun@1.4.3' });
    const cacheDir = tempDir('cache');
    await expect(
      resolvePinnedBun({
        root,
        cacheDir,
        pathEnv: '',
        fetchImpl: fakeRegistry('1.4.3', { reports: '1.4.5' }).fetchImpl,
        platform: PLATFORM,
      }),
    ).rejects.toThrow(/reports 1\.4\.5, not 1\.4\.3/);
    expect(existsSync(join(cacheDir, '1.4.3-linux-x64'))).toBe(false);
  });

  test('a cached bun that reports another version is replaced', async () => {
    const root = repo({ packageManager: 'bun@1.4.3' });
    const cacheDir = tempDir('cache');
    const binDir = join(cacheDir, '1.4.3-linux-x64', 'bin');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, 'bun'), '#!/bin/sh\necho 1.4.5\n');
    chmodSync(join(binDir, 'bun'), 0o755);
    const result = await resolvePinnedBun({
      root,
      cacheDir,
      pathEnv: '',
      fetchImpl: fakeRegistry('1.4.3').fetchImpl,
      platform: PLATFORM,
    });
    expect(result.from).toBe('download');
    expect(spawnSync(join(binDir, 'bun'), ['--version'], { encoding: 'utf8' }).stdout.trim()).toBe(
      '1.4.3',
    );
  });
});

describe('oxy-pinned-bun (the program a hook runs)', () => {
  test('prints the directory of the pinned bun', () => {
    const root = repo({ packageManager: 'bun@1.4.3' });
    const cache = tempDir('xdg');
    const binDir = join(
      cache,
      'oxy',
      'bun',
      `1.4.3-${platformPackage().slice('bun-'.length)}`,
      'bin',
    );
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, 'bun'), '#!/bin/sh\necho 1.4.3\n');
    chmodSync(join(binDir, 'bun'), 0o755);
    const result = spawnSync(process.execPath, [CLI, root], {
      encoding: 'utf8',
      env: { ...process.env, XDG_CACHE_HOME: cache, PATH: fakeBunDir('1.4.5') },
    });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(binDir);
  });

  test('exits 1 and prints nothing to stdout when there is no pin', () => {
    const result = spawnSync(process.execPath, [CLI, repo()], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('pins no Bun');
  });
});

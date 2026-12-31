import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  compareVersions,
  DEFAULT_GRACE_DAYS,
  heldMajor,
  inspectRepository,
  isFirstPartyPackage,
  isNativeModulePackage,
  lockfileVersions,
  nativePlatforms,
  newestOfMajor,
  rangeIncludesVersion,
  webInstallFinding,
} from '../src/checks.mjs';

async function repoWith(dependencies) {
  const root = await mkdtemp(join(tmpdir(), 'oxy-doctor-'));
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'app', dependencies }));
  const lines = Object.entries(dependencies).map(
    ([name, range]) => `"${name}": ["${name}@${range.replace(/^[\^~]/, '')}", ""],`,
  );
  await writeFile(join(root, 'bun.lock'), `{\n"packages": {\n${lines.join('\n')}\n}\n}\n`);
  return root;
}

const release = (version, publishedAt) => async () => ({ version, publishedAt });

// What npm says about @oxy.so/services on 2026-12-31: `latest` is the Bloom
// package (17.x, no JavaScript); a React or Expo app is on 15.x, whose newest
// release is 15.4.0.
const SERVICES = {
  latest: { version: '17.4.1', publishedAt: '2026-12-15T23:23:48.199Z' },
  15: { version: '15.4.0', publishedAt: '2026-12-09T07:39:02.042Z' },
};
const servicesRegistry =
  (lines = SERVICES, calls = []) =>
  async (name, { major } = {}) => {
    calls.push({ name, major });
    return major === undefined ? lines.latest : (lines[major] ?? null);
  };

describe('Oxy Doctor checks', () => {
  test('recognizes ecosystem package scopes', () => {
    expect(isFirstPartyPackage('@oxy.so/core')).toBe(true);
    expect(isFirstPartyPackage('@clarity.surf/sdk')).toBe(false);
    expect(isFirstPartyPackage('@clarity.surf/sdk')).toBe(false);
    expect(isFirstPartyPackage('@gemies/sdk')).toBe(false);
    expect(isFirstPartyPackage('react')).toBe(false);
  });
  test('compares stable semantic versions', () => {
    expect(compareVersions('30.2.5', '31.0.0')).toBe(-1);
    expect(compareVersions('23.3.4', '23.3.4')).toBe(0);
    expect(compareVersions('2.0.0', '1.9.9')).toBe(1);
  });
  test('understands the range forms used by ecosystem manifests', () => {
    expect(rangeIncludesVersion('^20.1.0 || ^23.0.0', '23.3.4')).toBe(true);
    expect(rangeIncludesVersion('>=0.59.0 <2.0.0', '1.14.3')).toBe(true);
    expect(rangeIncludesVersion('>=0.37.0 <0.41.0', '0.41.0')).toBe(false);
    expect(rangeIncludesVersion('31.0.0', '31.0.3')).toBe(false);
  });
  test('finds top-level and nested Bun lockfile resolutions', () => {
    const lock = `"@oxy.so/services": ["@oxy.so/services@31.0.3", ""],\n"consumer/@oxy.so/services": ["@oxy.so/services@30.2.0", ""]`;
    expect(lockfileVersions(lock, '@oxy.so/services')).toEqual(['31.0.3', '30.2.0']);
  });

  test('a release newer than the range is a warning inside the grace window', async () => {
    const root = await repoWith({ '@oxy.so/services': '^10.0.0' });
    try {
      const report = await inspectRepository(root, release('11.0.0', '2026-09-30T14:07:51.959Z'), {
        now: new Date('2026-10-05T00:00:00Z'),
      });
      expect(report.findings).toHaveLength(1);
      expect(report.findings[0]).toMatchObject({
        severity: 'warning',
        code: 'outdated',
        latest: '11.0.0',
      });
      expect(report.findings[0].message).toContain('upgrade by 2026-10-14');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test('the same release is an error once the grace window has closed', async () => {
    const root = await repoWith({ '@oxy.so/services': '^10.0.0' });
    try {
      const at = (iso) =>
        inspectRepository(root, release('11.0.0', '2026-09-30T14:07:51.959Z'), {
          now: new Date(iso),
        });
      expect((await at('2026-10-14T14:07:51.958Z')).findings[0].severity).toBe('warning');
      expect((await at('2026-10-14T14:07:51.959Z')).findings[0].severity).toBe('error');
      const custom = await inspectRepository(root, release('11.0.0', '2026-09-30T14:07:51.959Z'), {
        graceDays: 0,
        now: new Date('2026-09-30T14:07:51.959Z'),
      });
      expect(custom.findings[0].severity).toBe('error');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  describe('release lines', () => {
    const NOW = new Date('2026-12-31T00:00:00Z');
    const check = async (dependencies, lines, calls) => {
      const root = await repoWith(dependencies);
      try {
        return await inspectRepository(root, servicesRegistry(lines, calls), { now: NOW });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    };

    test('a React app on services 15.0.0 is held to 15.4.0, not to the Bloom package', async () => {
      const { findings } = await check({ '@oxy.so/services': '15.0.0' });
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        severity: 'error',
        code: 'outdated',
        latest: '15.4.0',
        line: 15,
      });
      expect(findings[0].message).toContain('does not include 15.4.0 (the newest 15.x release) in');
      expect(findings[0].message).not.toContain('17.4.1');
    });
    test('the newest release of its own line passes, however it is spelled', async () => {
      for (const range of ['15.4.0', '^15.4.0', '~15.4.0', '>=15.4.0 <16.0.0'])
        expect((await check({ '@oxy.so/services': range })).findings).toEqual([]);
    });
    test('a newer release of the same line is due again inside its own window', async () => {
      const lines = {
        ...SERVICES,
        15: { version: '15.5.0', publishedAt: '2026-12-30T00:00:00.000Z' },
      };
      const [warning] = (await check({ '@oxy.so/services': '15.4.0' }, lines)).findings;
      expect(warning).toMatchObject({ severity: 'warning', latest: '15.5.0', line: 15 });
      expect(warning.message).toContain('upgrade by 2027-01-13');
    });
    test('a pin on the Bloom package is held to the newest release', async () => {
      expect((await check({ '@oxy.so/services': '17.4.1' })).findings).toEqual([]);
      const [finding] = (await check({ '@oxy.so/services': '17.0.0' })).findings;
      expect(finding).toMatchObject({ severity: 'error', latest: '17.4.1' });
      expect(finding.line).toBeUndefined();
      expect(finding.message).toContain('does not include 17.4.1 in');
      expect(finding.message).not.toContain('newest 17.x');
    });
    test('a range that already includes the newest release never asks for its line', async () => {
      const calls = [];
      expect((await check({ '@oxy.so/services': '>=15.0.0' }, SERVICES, calls)).findings).toEqual(
        [],
      );
      expect(calls).toEqual([{ name: '@oxy.so/services', major: undefined }]);
    });
    test('a package without a held line is still held to the newest release', async () => {
      const calls = [];
      const root = await repoWith({ '@oxy.so/core': '6.0.0' });
      try {
        const report = await inspectRepository(
          root,
          async (name, { major } = {}) => {
            calls.push({ name, major });
            return { version: '7.95.0', publishedAt: '2026-12-20T00:00:00.000Z' };
          },
          { now: NOW },
        );
        expect(report.findings[0]).toMatchObject({ severity: 'warning', latest: '7.95.0' });
        expect(calls).toEqual([{ name: '@oxy.so/core', major: undefined }]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
    test('a line with no release asks for nothing', async () => {
      expect((await check({ '@oxy.so/services': '14.0.0' })).findings).toEqual([]);
    });
    test('each line is asked for once however many manifests pin it', async () => {
      const root = await mkdtemp(join(tmpdir(), 'oxy-doctor-'));
      const calls = [];
      try {
        await writeFile(
          join(root, 'package.json'),
          JSON.stringify({
            name: 'app',
            workspaces: ['apps/*'],
            dependencies: { '@oxy.so/services': '15.0.0' },
          }),
        );
        for (const app of ['a', 'b']) {
          await mkdir(join(root, 'apps', app), { recursive: true });
          await writeFile(
            join(root, 'apps', app, 'package.json'),
            JSON.stringify({ name: app, dependencies: { '@oxy.so/services': '15.0.0' } }),
          );
        }
        await writeFile(
          join(root, 'bun.lock'),
          '{\n"packages": {\n"@oxy.so/services": ["@oxy.so/services@15.0.0", ""],\n}\n}\n',
        );
        const { findings } = await inspectRepository(root, servicesRegistry(SERVICES, calls), {
          now: NOW,
        });
        expect(findings.filter((finding) => finding.code === 'outdated')).toHaveLength(3);
        expect(calls.filter((call) => call.major === 15)).toHaveLength(1);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
    test('which major a range is held to', () => {
      expect(heldMajor('@oxy.so/services', '15.0.0')).toBe(15);
      expect(heldMajor('@oxy.so/services', '^15.4.0')).toBe(15);
      expect(heldMajor('@oxy.so/services', '^15.0.0 || ^16.0.0')).toBe(16);
      expect(heldMajor('@oxy.so/services', '^17.0.0')).toBeNull();
      expect(heldMajor('@oxy.so/services', '^15.0.0 || ^17.0.0')).toBeNull();
      expect(heldMajor('@oxy.so/services', 'latest')).toBeNull();
      expect(heldMajor('@oxy.so/core', '7.0.0')).toBeNull();
    });
    test('the newest release of a major is the newest stable one, deprecated or not, as autobump reads it', () => {
      const versions = Object.fromEntries(
        ['15.3.0', '15.10.0', '15.9.0', '15.11.0-beta.1', '15.12.0', '16.0.0'].map((version) => [
          version,
          version === '15.12.0' ? { deprecated: 'broken' } : {},
        ]),
      );
      expect(newestOfMajor({ versions }, 15)).toBe('15.12.0');
      expect(newestOfMajor({ versions }, 14)).toBeNull();
      expect(newestOfMajor({}, 15)).toBeNull();
    });
  });
  test('a range that includes the latest release reports nothing', async () => {
    const root = await repoWith({ '@oxy.so/services': '^11.0.0' });
    try {
      const report = await inspectRepository(root, release('11.0.0', '2026-09-30T14:07:51.959Z'));
      expect(report.findings).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test('a release without a publish time fails instead of passing silently', async () => {
    const root = await repoWith({ '@oxy.so/services': '^10.0.0' });
    try {
      await expect(inspectRepository(root, release('11.0.0', undefined))).rejects.toThrow(
        'no publish time',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test('reads the root, its workspaces and its catalog, never a manifest outside them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'oxy-doctor-'));
    const manifest = async (dir, contents) => {
      await mkdir(join(root, dir), { recursive: true });
      await writeFile(join(root, dir, 'package.json'), JSON.stringify(contents));
    };
    try {
      await manifest('.', {
        name: 'app',
        workspaces: { packages: ['packages/*'], catalog: { '@oxy.so/core': '1.0.0' } },
      });
      await manifest('packages/web', {
        dependencies: { '@oxy.so/core': 'catalog:', '@oxy.so/bloom': '1.0.0' },
      });
      await manifest('docs/audits/inputs', { dependencies: { '@oxy.so/bloom': '0.1.0' } });
      await writeFile(join(root, 'bun.lock'), '{}');
      const report = await inspectRepository(root, release('2.0.0', '2026-09-30T14:07:51.959Z'));
      expect(
        report.findings.map(({ package: name, manifest: path, section }) => [name, path, section]),
      ).toEqual(
        expect.arrayContaining([
          ['@oxy.so/core', 'package.json', 'catalog'],
          ['@oxy.so/bloom', 'packages/web/package.json', 'dependencies'],
        ]),
      );
      expect(report.findings).toHaveLength(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  describe('required native peers of @oxy.so/services', () => {
    const SERVICES = {
      name: '@oxy.so/services',
      version: '13.5.0',
      peerDependencies: {
        'expo-crypto': '>=15.0.0 <59.0.0',
        'expo-secure-store': '>=15.0.0 <59.0.0',
        'expo-haptics': '>=15.0.0 <59.0.0',
        zustand: '^5.0.0',
      },
      peerDependenciesMeta: { 'expo-haptics': { optional: true } },
    };
    /**
     * A repo with `frontend` on services and the given packages installed at
     * the root. `frontendFiles` are written into the frontend; without them it
     * is an Expo app (an `app.json`).
     */
    async function appRepo(
      frontendDependencies,
      installed,
      {
        frontendFiles = { 'app.json': JSON.stringify({ expo: { name: 'app' } }) },
        manifest = {},
      } = {},
    ) {
      const root = await mkdtemp(join(tmpdir(), 'oxy-doctor-'));
      const write = async (dir, file, contents) => {
        await mkdir(join(root, dir), { recursive: true });
        await writeFile(join(root, dir, file), contents);
      };
      await write(
        '.',
        'package.json',
        JSON.stringify({ name: 'app', workspaces: { packages: ['packages/*'] } }),
      );
      await write(
        'packages/frontend',
        'package.json',
        JSON.stringify({
          dependencies: { expo: '~58.0.14', ...frontendDependencies },
          ...manifest,
        }),
      );
      for (const [file, contents] of Object.entries(frontendFiles)) {
        if (contents === null)
          await mkdir(join(root, 'packages/frontend', file), { recursive: true });
        else await write(join('packages/frontend', dirname(file)), basename(file), contents);
      }
      await writeFile(join(root, 'bun.lock'), '{}');
      for (const [name, kind] of Object.entries(installed)) {
        const dir = join('node_modules', name);
        await write(
          dir,
          'package.json',
          JSON.stringify(name === '@oxy.so/services' ? SERVICES : { name }),
        );
        if (kind === 'expo') await write(dir, 'expo-module.config.json', '{}');
        if (kind === 'android') await mkdir(join(root, dir, 'android'), { recursive: true });
      }
      return root;
    }
    const current = release('13.5.0', '2026-10-24T00:00:00.000Z');

    test('a missing required native peer is an error that names the install line', async () => {
      const root = await appRepo(
        { '@oxy.so/services': '^13.5.0', 'expo-secure-store': '~58.0.2' },
        {
          '@oxy.so/services': 'js',
          'expo-crypto': 'expo',
          'expo-secure-store': 'expo',
          'expo-haptics': 'expo',
          zustand: 'js',
        },
      );
      try {
        const report = await inspectRepository(root, current);
        expect(report.findings).toEqual([
          expect.objectContaining({
            severity: 'error',
            code: 'undeclared-native-peer',
            manifest: 'packages/frontend/package.json',
            missing: ['expo-crypto'],
          }),
        ]);
        expect(report.findings[0].message).toContain('npx expo install expo-crypto');
        expect(report.nativePeersUnverified).toEqual([]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    test('declared peers, optional ones and JS-only ones report nothing', async () => {
      const root = await appRepo(
        {
          '@oxy.so/services': '^13.5.0',
          'expo-crypto': '~58.0.7',
          'expo-secure-store': '~58.0.2',
        },
        {
          '@oxy.so/services': 'js',
          'expo-crypto': 'android',
          'expo-secure-store': 'expo',
          'expo-haptics': 'expo',
          zustand: 'js',
        },
      );
      try {
        expect((await inspectRepository(root, current)).findings).toEqual([]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    test('a required peer that is not installed at all is reported too', async () => {
      const root = await appRepo(
        { '@oxy.so/services': '^13.5.0', 'expo-secure-store': '~58.0.2' },
        { '@oxy.so/services': 'js', 'expo-secure-store': 'expo', zustand: 'js' },
      );
      try {
        const [finding] = (await inspectRepository(root, current)).findings;
        expect(finding.missing).toEqual(['expo-crypto']);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    test('without an install the manifest is unverified, not passed', async () => {
      const root = await appRepo({ '@oxy.so/services': '^13.5.0' }, {});
      try {
        const report = await inspectRepository(root, current);
        expect(report.findings).toEqual([]);
        expect(report.nativePeersUnverified).toEqual(['packages/frontend/package.json']);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    test('a manifest that is not an Expo or React Native app is not checked', async () => {
      const root = await appRepo({ '@oxy.so/services': '^13.5.0' }, { '@oxy.so/services': 'js' });
      try {
        await writeFile(
          join(root, 'package.json'),
          JSON.stringify({
            name: 'app',
            workspaces: { packages: [] },
            dependencies: { '@oxy.so/services': '^13.5.0' },
          }),
        );
        const report = await inspectRepository(root, current);
        expect(report.findings).toEqual([]);
        expect(report.nativePeersUnverified).toEqual([]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    const missingCrypto = [
      { '@oxy.so/services': '^13.5.0', 'expo-secure-store': '~58.0.2' },
      {
        '@oxy.so/services': 'js',
        'expo-crypto': 'expo',
        'expo-secure-store': 'expo',
        zustand: 'js',
      },
    ];
    async function inspectApp(options) {
      const root = await appRepo(...missingCrypto, options);
      try {
        return await inspectRepository(root, current);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
    const notRequired = (reason) => ({
      findings: [],
      nativePeersUnverified: [],
      nativePeersNotRequired: [
        { manifest: 'packages/frontend/package.json', reason: expect.stringContaining(reason) },
      ],
    });
    const fails = (missing = ['expo-crypto']) =>
      expect.objectContaining({
        findings: [expect.objectContaining({ code: 'undeclared-native-peer', missing })],
        nativePeersNotRequired: [],
      });

    test('a web-only manifest (no app config, no native directory) requires no native peer', async () => {
      const report = await inspectApp({
        frontendFiles: { 'vite.config.ts': 'export default {};' },
        manifest: { dependencies: { 'react-native': '0.88.0', ...missingCrypto[0] } },
      });
      expect(report).toMatchObject(notRequired('no native project'));
    });
    test('an Expo app whose platforms are only web requires no native peer', async () => {
      const report = await inspectApp({
        frontendFiles: { 'app.json': JSON.stringify({ expo: { platforms: ['web'] } }) },
      });
      expect(report).toMatchObject(notRequired('no native project'));
    });
    test('an Expo app with a native platform among web still fails', async () => {
      const report = await inspectApp({
        frontendFiles: { 'app.json': JSON.stringify({ expo: { platforms: ['android', 'web'] } }) },
      });
      expect(report).toEqual(fails());
    });
    test('a dynamic app config, a native directory or an unreadable app.json keeps the check on', async () => {
      for (const frontendFiles of [
        { 'app.config.ts': 'export default {};' },
        { android: null },
        { macos: null },
        { 'app.json': '{ not json' },
      ])
        expect(await inspectApp({ frontendFiles })).toEqual(fails());
    });
    test('the platforms an app builds', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'oxy-doctor-app-'));
      try {
        expect(await nativePlatforms(dir)).toEqual([]);
        await writeFile(
          join(dir, 'app.json'),
          JSON.stringify({ name: 'Astro', displayName: 'Astro' }),
        );
        expect(await nativePlatforms(dir)).toEqual(['android', 'ios']);
        await writeFile(join(dir, 'app.json'), JSON.stringify({ expo: { platforms: ['ios'] } }));
        await mkdir(join(dir, 'macos'));
        expect(await nativePlatforms(dir)).toEqual(['ios', 'macos']);
        await writeFile(join(dir, 'windows'), 'a file, not a project');
        expect(await nativePlatforms(dir)).toEqual(['ios', 'macos']);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test('services excluded from Expo autolinking requires no native peer', async () => {
      const report = await inspectApp({
        manifest: { expo: { autolinking: { exclude: ['@oxy.so/services'] } } },
      });
      expect(report).toMatchObject(notRequired('excluded from autolinking on android, ios'));
    });
    test('a platform-specific Expo exclusion counts only on the platforms it names', async () => {
      const androidOnly = JSON.stringify({ expo: { platforms: ['android'] } });
      const exclude = { expo: { autolinking: { android: { exclude: ['@oxy.so/services'] } } } };
      expect(
        await inspectApp({ frontendFiles: { 'app.json': androidOnly }, manifest: exclude }),
      ).toMatchObject(notRequired('excluded from autolinking on android'));
      expect(await inspectApp({ manifest: exclude })).toEqual(fails());
      expect(
        await inspectApp({
          manifest: {
            expo: {
              autolinking: {
                android: { exclude: ['@oxy.so/services'] },
                apple: { exclude: ['@oxy.so/services'] },
              },
            },
          },
        }),
      ).toMatchObject(notRequired('excluded from autolinking on android, ios'));
    });
    test('services with every platform null in react-native.config.js requires no native peer (Astro)', async () => {
      const report = await inspectApp({
        frontendFiles: {
          'app.json': JSON.stringify({ name: 'Astro', displayName: 'Astro' }),
          macos: null,
          'react-native.config.js': `module.exports = {
            project: { ios: { sourceDir: './macos' }, macos: { sourceDir: './macos' } },
            dependencies: { '@oxy.so/services': { platforms: { ios: null, macos: null, android: null } } },
          };`,
        },
      });
      expect(report).toMatchObject(notRequired('excluded from autolinking on android, ios, macos'));
    });
    test('a react-native.config that nulls only some platforms, or fails to load, keeps the check on', async () => {
      for (const config of [
        `module.exports = { dependencies: { '@oxy.so/services': { platforms: { ios: null } } } };`,
        `module.exports = { dependencies: { '@oxy.so/services': {} } };`,
        `throw new Error('cannot load');`,
      ])
        expect(
          await inspectApp({
            frontendFiles: { 'app.json': '{}', 'react-native.config.js': config },
          }),
        ).toEqual(fails());
      expect(
        await inspectApp({
          frontendFiles: {
            'app.json': '{}',
            'react-native.config.json': JSON.stringify({
              dependencies: { '@oxy.so/services': { platforms: { ios: null, android: null } } },
            }),
          },
        }),
      ).toMatchObject(notRequired('excluded from autolinking'));
    });
    test('a peer the app excludes from autolinking on every platform is not demanded', async () => {
      expect(
        await inspectApp({ manifest: { expo: { autolinking: { exclude: ['expo-crypto'] } } } }),
      ).toMatchObject({ findings: [], nativePeersNotRequired: [] });
      expect(
        await inspectApp({
          manifest: { expo: { autolinking: { ios: { exclude: ['expo-crypto'] } } } },
        }),
      ).toEqual(fails());
    });

    test('recognises a native module by its autolinking markers', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'oxy-doctor-pkg-'));
      try {
        expect(isNativeModulePackage(dir)).toBe(false);
        await writeFile(join(dir, 'Thing.podspec'), '');
        expect(isNativeModulePackage(dir)).toBe(true);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });
  describe('installable web exports', () => {
    const app = (scripts, extra = {}) => ({ name: 'frontend', scripts, ...extra });
    test('an Expo web export without oxy-web-pwa is a warning', () => {
      for (const build of [
        'expo export --platform web',
        'bun x expo export --platform web --output-dir dist && bun run check:web-bundle',
        'expo export -p web',
        'EXPO_UNSTABLE_TREE_SHAKING=1 expo export --platform=web --output-dir dist',
      ]) {
        expect(webInstallFinding('packages/frontend/package.json', app({ build }))).toMatchObject({
          severity: 'warning',
          code: 'web-not-installable',
          manifest: 'packages/frontend/package.json',
        });
      }
    });
    test('an export followed by oxy-web-pwa, or in another script, reports nothing', () => {
      expect(
        webInstallFinding(
          'p',
          app({ build: 'expo export --platform web --output-dir dist && oxy-web-pwa dist' }),
        ),
      ).toBeNull();
      expect(
        webInstallFinding(
          'p',
          app({
            'export:web': 'expo export --platform web',
            build: 'bun run export:web && oxy-web-pwa dist',
          }),
        ),
      ).toBeNull();
    });
    test('a native-only export, no export at all, or an explicit opt-out reports nothing', () => {
      expect(webInstallFinding('p', app({ build: 'expo export --platform android' }))).toBeNull();
      expect(webInstallFinding('p', app({ build: 'tsc -b' }))).toBeNull();
      expect(
        webInstallFinding(
          'p',
          app({ build: 'expo export --platform web' }, { oxy: { webInstallable: false } }),
        ),
      ).toBeNull();
    });
  });

  test('the default grace window is fourteen days', () => {
    expect(DEFAULT_GRACE_DAYS).toBe(14);
  });
  test('rejects a bad --grace-days', () => {
    const cli = join(import.meta.dir, '../src/cli.mjs');
    const bad = spawnSync(process.execPath, [cli, '--ci', '--grace-days=-1'], { encoding: 'utf8' });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('--grace-days must be a non-negative integer');
  });
});

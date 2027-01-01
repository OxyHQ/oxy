import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import path from 'node:path';
import {
  compareVersions,
  entryFor,
  sdksRead,
  unlisted,
  compilesKotlin,
  pendingOf,
  honesty,
  inScope,
  matrix,
  parseJsonc,
  pathDeps,
  reach,
  readersOf,
  repoAt,
  toolchainLag,
  validateConfig,
} from './sdk-consumers.mjs';

const read = (file) => readFileSync(path.resolve(import.meta.dirname, '../..', file), 'utf8');
const hostApp = 'docs/auth/examples/oxy-host-app';
const hostManifest = `${hostApp}/bloom.json`;

const mention = {
  sdk: 'Allo',
  paths: ['packages/sdk/bloom', 'packages/engine/'],
  consumers: [
    {
      repo: 'Mention',
      line: 'main',
      app: 'packages/frontend',
      pin: 'packages/frontend/pins/Allo.pin',
      platforms: ['web', 'android'],
    },
  ],
};

test('bloom.json is read with its comments and trailing commas, never inside a string', () => {
  const json = parseJsonc(`{
    // Mention: "AlloSDK": { "path": "../../../../../Allo/packages/sdk/bloom" },
    "name": "A // not a comment, /* nor this */",
    /* a block */ "dependencies": { "AlloSDK": { "path": "../sdk/bloom" }, "Bloom": "3.0.0", },
    "escaped": "a \\" quote, }",
  }`);
  assert.equal(json.name, 'A // not a comment, /* nor this */');
  assert.equal(json.escaped, 'a " quote, }');
  assert.deepEqual(pathDeps(json), [{ name: 'AlloSDK', path: '../sdk/bloom' }]);
});

test("paths land in the owner's tree: Mention's checkout and its oxy link", () => {
  assert.deepEqual(
    reach('Mention', 'packages/frontend/bloom.json', '../../../../../Allo/packages/sdk/bloom'),
    {
      repo: 'Allo',
      sub: 'packages/sdk/bloom',
    },
  );
  assert.deepEqual(reach('Mention', 'packages/frontend/bloom.json', '../../../oxy/packages/core'), {
    repo: 'oxy',
    sub: 'packages/core',
  });
  assert.deepEqual(reach('Mention', 'packages/frontend/bloom.json', '../shared-types'), {
    repo: 'Mention',
    sub: 'packages/shared-types',
  });
  assert.deepEqual(
    reach('Allo', 'packages/frontend/bloom.json', '../../../oxy/packages/services'),
    {
      repo: 'oxy',
      sub: 'packages/services',
    },
  );
  assert.deepEqual(reach('oxy', hostManifest, '../../../../packages/core'), {
    repo: 'oxy',
    sub: 'packages/core',
  });
  assert.equal(repoAt('../outside'), null);
});

test('the honesty check names an unlisted reader, and a listed consumer that reads nothing', () => {
  const files = [
    {
      repo: 'Mention',
      line: 'main',
      file: 'packages/frontend/bloom.json',
      json: { dependencies: { AlloSDK: { path: '../../../../../Allo/packages/sdk/bloom' } } },
    },
    {
      repo: 'Inbox',
      line: 'bloom',
      file: 'packages/frontend/bloom.json',
      json: { dependencies: { AlloSDK: { path: '../../../Allo/packages/sdk/bloom' } } },
    },
    {
      repo: 'Allo',
      line: '(this change)',
      file: 'packages/frontend/bloom.json',
      json: { dependencies: { AlloSDK: { path: '../sdk/bloom' } } },
    },
    {
      repo: 'Peable',
      line: 'bloom',
      file: 'packages/orbit/bloom.json',
      json: { dependencies: { OxyCore: { path: '../../../oxy/packages/core' } } },
    },
  ];
  const found = readersOf('Allo', files);
  assert.deepEqual(
    found.map((f) => `${f.repo}@${f.line} ${f.app}`),
    [
      'Mention@main packages/frontend',
      'Inbox@bloom packages/frontend',
      'Allo@(this change) packages/frontend',
    ],
  );
  const { missing, stale } = honesty(mention, found);
  assert.deepEqual(
    missing.map((m) => `${m.repo}@${m.line} ${m.app}`),
    ['Inbox@bloom packages/frontend'],
  );
  assert.deepEqual(stale, []);

  const moved = honesty(
    { ...mention, consumers: [{ ...mention.consumers[0], line: 'bloom' }] },
    found,
  );
  assert.deepEqual(
    moved.stale.map((s) => s.line),
    ['bloom'],
  );
  assert.equal(moved.missing.length, 2);
});

test("the SDK's own app may be listed; it is stale once it no longer reads the SDK", () => {
  const config = {
    sdk: 'oxy',
    paths: ['packages/core'],
    consumers: [{ repo: 'oxy', line: 'main', app: hostApp, platforms: ['web'] }],
  };
  const reads = [
    {
      repo: 'oxy',
      line: '(this change)',
      file: hostManifest,
      json: parseJsonc(read(hostManifest)),
    },
  ];
  assert.deepEqual(honesty(config, readersOf('oxy', reads)), { missing: [], stale: [] });
  assert.equal(honesty(config, []).stale.length, 1);
});

test('the Oxy inventory resolves its compiler pin and every local app in this checkout', () => {
  const config = parseJsonc(read('consumers.json'));
  assert.deepEqual(validateConfig(config, 'oxy'), []);
  assert.match(read(config.bloomPin).trim(), /^[0-9a-f]{40}$/);
  for (const { repo, app, line } of config.consumers) {
    if (repo !== config.sdk) continue;
    const file = `${app}/bloom.json`;
    const readers = readersOf(config.sdk, [{ repo, line, file, json: parseJsonc(read(file)) }]);
    assert.ok(readers.length > 0, `${file} must read the SDK by path`);
  }
});

test('consumers.json is validated', () => {
  assert.deepEqual(validateConfig(mention, 'Allo'), []);
  assert.match(validateConfig(mention, 'oxy').join('\n'), /`sdk` is Allo, but this is oxy/);
  const bad = {
    sdk: 'Allo',
    paths: [],
    consumers: [
      { repo: 'Mention', line: 'main', app: 'x', platforms: ['tv'] },
      { repo: 'Mention', line: 'main', app: 'x', pin: 'p', platforms: ['web'] },
    ],
  };
  const errors = validateConfig(bad, 'Allo').join('\n');
  assert.match(errors, /`paths`/);
  assert.match(errors, /consumers\[0\]\.pin is missing/);
  assert.match(errors, /consumers\[0\]\.platforms/);
  assert.match(errors, /Mention@main x is listed twice/);
  const own = {
    sdk: 'oxy',
    paths: ['packages/core'],
    consumers: [{ repo: 'oxy', line: 'main', app: hostApp, platforms: ['web'] }],
  };
  assert.deepEqual(validateConfig(own, 'oxy'), []);
});

test('every Android consumer compiles its Kotlin, and no consumer can opt out', () => {
  assert.equal(compilesKotlin(mention.consumers[0]), true);
  assert.equal(compilesKotlin({ ...mention.consumers[0], platforms: ['web'] }), false);
  assert.equal(compilesKotlin({ ...mention.consumers[0], platforms: ['ios', 'android'] }), true);
  for (const kotlin of [true, false, null]) {
    const errors = validateConfig(
      { ...mention, consumers: [{ ...mention.consumers[0], kotlin }] },
      'Allo',
    );
    assert.equal(errors.length, 1);
    assert.match(errors[0], /consumers\[0\]\.kotlin is not a field/);
  }
});

test('a pending platform is the one tracked exception: an issue, never also a platform', () => {
  const orbit = {
    ...mention.consumers[0],
    platforms: ['web'],
    pendingPlatforms: { android: 'https://github.com/OxyHQ/Peable/issues/370' },
  };
  assert.deepEqual(validateConfig({ ...mention, consumers: [orbit] }, 'Allo'), []);
  assert.deepEqual(pendingOf(orbit), [['android', 'https://github.com/OxyHQ/Peable/issues/370']]);
  assert.deepEqual(pendingOf(mention.consumers[0]), []);
  assert.equal(compilesKotlin(orbit), false);
  const errors = (pendingPlatforms, platforms = ['web']) =>
    validateConfig(
      { ...mention, consumers: [{ ...orbit, platforms, pendingPlatforms }] },
      'Allo',
    ).join('\n');
  assert.match(errors({ android: 'later' }), /pendingPlatforms\.android is the URL/);
  assert.match(errors({ android: '' }), /pendingPlatforms\.android is the URL/);
  assert.match(
    errors({ android: 'https://github.com/OxyHQ/Peable/issues/370' }, ['web', 'android']),
    /pendingPlatforms\.android is also in platforms/,
  );
  assert.match(
    errors({ tv: 'https://github.com/OxyHQ/Peable/pull/1' }),
    /pendingPlatforms\.tv is not web, android or ios/,
  );
  assert.match(errors(['android']), /maps a platform to the issue/);
});

test('a change outside the SDK paths, consumers.json and the guard does not run it', () => {
  assert.equal(inScope(['packages/engine/src/lib.rs'], mention), true);
  assert.equal(inScope(['packages/engine'], mention), true);
  assert.equal(inScope(['packages/sdk/bloomish/x'], mention), false);
  assert.equal(inScope(['packages/backend/src/index.ts', 'docs/x.md'], mention), false);
  assert.equal(inScope(['consumers.json'], mention), true);
  assert.equal(inScope(['.github/workflows/sdk-consumers.yml'], mention), true);
  assert.equal(
    inScope(
      ['.github/workflows/sdk-consumers-check.yml', '.github/scripts/sdk-consumers.mjs'],
      mention,
    ),
    true,
  );
  assert.equal(inScope(['ci/consumers.json'], mention, 'ci/consumers.json'), true);
  assert.equal(inScope(['consumers.json'], mention, 'ci/consumers.json'), false);
});

test('one matrix entry per consumer, named by repository, app and line', () => {
  const config = {
    ...mention,
    consumers: [
      ...mention.consumers,
      { ...mention.consumers[0], repo: 'Gemies', line: 'bloom', app: 'packages/native' },
    ],
  };
  assert.deepEqual(matrix(config), {
    include: [
      { index: 0, name: 'Mention packages/frontend' },
      { index: 1, name: 'Gemies packages/native (bloom)' },
    ],
  });
});

test('bloomPin is optional, and names a file when given', () => {
  assert.deepEqual(validateConfig(mention, 'Allo'), []);
  assert.deepEqual(
    validateConfig({ ...mention, bloomPin: 'packages/frontend/pins/Bloom.pin' }, 'Allo'),
    [],
  );
  assert.equal(validateConfig({ ...mention, bloomPin: '' }, 'Allo').length, 1);
  assert.equal(validateConfig({ ...mention, bloomPin: 7 }, 'Allo').length, 1);
});

test("a consumer's toolchain lags the SDK's Bloom when that Bloom is newer, or the same version with changes unreleased", () => {
  const files = (installed, bloom) => (f) =>
    f.endsWith(path.join('toolchain', 'package.json'))
      ? JSON.stringify({ dependencies: { '@oxy.so/bloom-language-compiler': installed } })
      : JSON.stringify({ version: bloom });
  const lag = (installed, bloom, pending) =>
    toolchainLag('app', 'bloom', files(installed, bloom), () => pending);
  assert.equal(lag('2.6.0', '2.6.0', 0), null, 'the release it installs');
  assert.equal(lag('2.7.0', '2.6.0', 3), null, 'a newer toolchain carries it');
  assert.match(lag('2.6.0', '2.6.0', 4), /release after 2\.6\.0 \(4 change/);
  assert.match(lag('2.6.0', '2.7.0', 0), /needs 2\.7\.0/);
  assert.equal(lag('^2.6.0', '2.7.0', 0), null, 'a range is not judged');
  assert.equal(compareVersions('2.10.0', '2.9.1'), 1);
  assert.equal(compareVersions('2.6.0', '2.6.0'), 0);
  assert.equal(compareVersions('1.9.9', '2.0.0'), -1);
});

test("the consumer's side: each SDK a repository reads by path, and the entry an unlisted app adds", () => {
  const files = [
    {
      file: 'packages/native/bloom.json',
      json: {
        app: { platforms: { android: 26, web: true, ios: 17 } },
        dependencies: {
          OxyCore: { path: '../../../oxy/packages/core' },
          OxyServices: { path: '../../../oxy/packages/services' },
          GemiesSDK: { path: '../../../Gemies/packages/sdk/bloom' },
          Shared: { path: '../shared' },
        },
      },
    },
    { file: 'packages/shared/bloom.json', json: { dependencies: {} } },
  ];
  const read = sdksRead('Homiio', 'bloom', files);
  assert.deepEqual([...read.keys()].sort(), ['Gemies', 'oxy']);
  assert.equal(read.get('oxy').length, 1, 'one app, however many of its packages it reads');
  const reader = read.get('oxy')[0];
  assert.deepEqual(entryFor('oxy', reader), {
    repo: 'Homiio',
    line: 'bloom',
    app: 'packages/native',
    pin: 'packages/native/pins/oxy.pin',
    platforms: ['web', 'android'],
  });
  assert.deepEqual(entryFor('oxy', { ...reader, json: {} }).platforms, ['web']);
  const config = {
    sdk: 'oxy',
    paths: ['packages/core'],
    consumers: [
      { repo: 'Homiio', line: 'bloom', app: 'packages/native', pin: 'p', platforms: ['web'] },
    ],
  };
  assert.deepEqual(unlisted(config, read.get('oxy')), []);
  assert.deepEqual(unlisted({ ...config, consumers: [] }, read.get('oxy')), [reader]);
  assert.equal(
    unlisted(config, [{ ...reader, line: 'main' }]).length,
    1,
    'listed on another line is not listed',
  );
});

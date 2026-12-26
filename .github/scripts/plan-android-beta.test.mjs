import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  builtWith,
  heldByInterval,
  heldByNoChange,
  heldUntilProduction,
  RELEASE_INTERVAL_HOURS,
  lastReleased,
  nextVersion,
  noteLine,
  parseJsonc,
  parseUpstream,
  releaseNotes,
  touches,
} from './plan-android-beta.mjs';

test('the last release is the highest version of the prefix', () => {
  const tags = [
    'android-v2.2.0',
    'android-native-v2.3.0',
    'android-native-v2.3.10',
    'android-native-v2.3.9',
    'android-native-vx',
  ];
  assert.equal(lastReleased(tags, 'android-native'), '2.3.10');
  assert.equal(lastReleased(['android-v2.2.0'], 'android-native'), undefined);
});

test('the next version is the last patch plus one, or bloom.json when bumped above it', () => {
  assert.equal(nextVersion('2.3.0', undefined), '2.3.0');
  assert.equal(nextVersion('2.3.0', '2.3.0'), '2.3.1');
  assert.equal(nextVersion('2.3.0', '2.3.41'), '2.3.42');
  assert.equal(nextVersion('2.4.0', '2.3.41'), '2.4.0');
  assert.equal(nextVersion('2.3.0', '2.3.999'), '2.4.0');
  assert.equal(nextVersion('2.3.0', '2.999.999'), '3.0.0');
});

test('upstream specs, recorded heads and paths', () => {
  assert.deepEqual(
    parseUpstream('Bloom@main:compiler,ui Gemies@bloom:packages/sdk/bloom oxy@main'),
    [
      { repo: 'Bloom', line: 'main', paths: ['compiler', 'ui'] },
      { repo: 'Gemies', line: 'bloom', paths: ['packages/sdk/bloom'] },
      { repo: 'oxy', line: 'main', paths: [] },
    ],
  );
  const sha = 'a'.repeat(40);
  assert.deepEqual(
    builtWith(`Android build …\n\nBuilt with OxyHQ/Bloom@${sha}, OxyHQ/oxy@${'b'.repeat(40)}.`),
    {
      Bloom: sha,
      oxy: 'b'.repeat(40),
    },
  );
  assert.deepEqual(builtWith(null), {});
  assert.ok(touches(['ui/Button.bloom'], ['ui']));
  assert.ok(!touches(['uix/a'], ['ui']));
  assert.ok(touches(['anything'], []));
});

test('bloom.json is read past comments and trailing commas', () => {
  assert.equal(
    parseJsonc(
      '{\n // a "version": "9.9.9"\n "app": { "version": "2.3.0", /* x */ "build": 2003000, },\n}',
    ).app.version,
    '2.3.0',
  );
});

test("What's new lists the newest PR titles in both languages, within Play's 500 characters", () => {
  assert.equal(noteLine('fix(feed): A clip opens (#2721)'), 'A clip opens');
  const notes = releaseNotes(
    [
      'A clip opens (#2721)',
      'chore(deps): newest Oxy packages (#2723)',
      'Push notifications again (#2724)',
      ...Array(20).fill('x'.repeat(200)),
    ],
    false,
  );
  assert.equal(notes[0].language, 'en-US');
  assert.equal(notes[1].language, 'es-ES');
  assert.match(
    notes[0].text,
    /^What's new in this beta:\n• A clip opens\n• Push notifications again/,
  );
  assert.match(notes[1].text, /^Novedades de esta beta:\n• A clip opens/);
  assert.ok(!notes[0].text.includes('newest Oxy packages'));
  for (const note of notes) assert.ok(note.text.length <= 500);
  assert.deepEqual(
    releaseNotes([], true).map((note) => note.text),
    ['Improvements and fixes from Bloom and Oxy.', 'Mejoras y correcciones de Bloom y Oxy.'],
  );
});

test('an automatic run releases at most once a day; a dispatch never waits', () => {
  assert.equal(RELEASE_INTERVAL_HOURS, 24);
  const tag = 'android-native-v2.3.40';
  const publishedAt = '2026-12-14T08:00:00Z';
  const at = (iso) => new Date(iso);
  const held = heldByInterval({
    dispatched: false,
    tag,
    publishedAt,
    now: at('2026-12-14T20:30:00Z'),
  });
  assert.match(held, /android-native-v2\.3\.40, went out 12 h ago/);
  assert.match(held, /from 2026-12-15T08:00:00\.000Z/);
  assert.match(held, /dispatch/);
  assert.ok(
    heldByInterval({ dispatched: false, tag, publishedAt, now: at('2026-12-15T07:59:59Z') }),
  );
  assert.equal(
    heldByInterval({ dispatched: false, tag, publishedAt, now: at('2026-12-15T08:00:00Z') }),
    undefined,
  );
  assert.equal(
    heldByInterval({ dispatched: false, tag, publishedAt, now: at('2026-12-20T00:00:00Z') }),
    undefined,
  );
  // A dispatch is the urgent path: one minute after the last release, it still releases.
  assert.equal(
    heldByInterval({ dispatched: true, tag, publishedAt, now: at('2026-12-14T08:01:00Z') }),
    undefined,
  );
  // The first release (no tag) is not held by the day; it is dispatched by hand.
  assert.equal(
    heldByInterval({
      dispatched: false,
      tag: undefined,
      publishedAt: undefined,
      now: at('2026-12-14T08:01:00Z'),
    }),
    undefined,
  );
  assert.throws(() =>
    heldByInterval({
      dispatched: false,
      tag,
      publishedAt: 'nope',
      now: at('2026-12-14T09:00:00Z'),
    }),
  );
});

test('an automatic run releases only when something the app is built from changed; a dispatch always does', () => {
  const tag = 'android-native-v2.3.40';
  assert.match(
    heldByNoChange({ dispatched: false, tag, changes: 0, moved: [] }),
    /nothing the Android app is built from changed since android-native-v2\.3\.40/,
  );
  assert.equal(heldByNoChange({ dispatched: false, tag, changes: 3, moved: [] }), undefined);
  assert.equal(heldByNoChange({ dispatched: false, tag, changes: 0, moved: ['Bloom'] }), undefined);
  assert.equal(heldByNoChange({ dispatched: true, tag, changes: 0, moved: [] }), undefined);
});

test('with AUTOMATIC_AFTER_PRODUCTION an automatic run waits for a production release of its prefix', () => {
  const testing = [
    { tagName: 'android-native-v1.3.0', isPrerelease: true },
    { tagName: 'android-v1.2.0', isPrerelease: false },
  ];
  const held = heldUntilProduction({
    dispatched: false,
    wait: true,
    releases: testing,
    prefix: 'android-native',
  });
  assert.match(
    held,
    /no android-native-v\* release is a production one yet \(1 on testing tracks\)/,
  );
  // The promotion marks the build's release a production one: automatic runs start by themselves.
  const promoted = [{ tagName: 'android-native-v1.3.0', isPrerelease: false }, ...testing.slice(1)];
  assert.equal(
    heldUntilProduction({
      dispatched: false,
      wait: true,
      releases: promoted,
      prefix: 'android-native',
    }),
    undefined,
  );
  // A dispatch is never held, and without the setting nothing changes for the apps that release straight to a track.
  assert.equal(
    heldUntilProduction({
      dispatched: true,
      wait: true,
      releases: testing,
      prefix: 'android-native',
    }),
    undefined,
  );
  assert.equal(
    heldUntilProduction({
      dispatched: false,
      wait: false,
      releases: testing,
      prefix: 'android-native',
    }),
    undefined,
  );
});

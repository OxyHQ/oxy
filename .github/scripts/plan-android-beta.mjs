#!/usr/bin/env node
// Decides whether an app's automatic Android release runs, at which version and with which "What's new": the `plan` job of
// Mention's and Allo's android-release.yml, on a hosted runner, from the caller's full checkout (tags included).
// docs/engineering/build-and-deploy.md#native-android-releases ("Automatic releases").
//
// An automatic run (a push or the cron) releases at most once a day (owner decision, 2026-12-14): only when the last
// `<TAG_PREFIX>-v*` release went out RELEASE_INTERVAL_HOURS or more ago, and only when the app's own paths changed since that
// tag, or a repository laid out beside the app moved on the paths the app reads since the commit that release's notes name
// (`OxyHQ/<Repo>@<sha>`, written by android-release.yml; a release without them is compared from its tagged commit's date).
// So everything merged within a day goes out together, with the first push after the day is up (the cron is the backstop
// for a quiet day). A dispatch always releases: the urgent path, whatever the time and whatever changed. An automatic run
// never makes the first release: with no tag yet it stops, and that one is dispatched by hand. Every stop says why and is green.
//
// Environment:
//   EVENT        github.event_name
//   TAG_PREFIX   android-native
//   BLOOM_JSON   the app's bloom.json, from the repository root
//   APP_PATHS    the caller's paths the app is built from, space-separated
//   UPSTREAM     the repositories beside it, space-separated `Repo@line:path,path` (no paths: the whole repository)
//   NOTES_EN, NOTES_ES   a dispatch's own "What's new" (empty: generated)
//   FIRST_NOTES_EN, FIRST_NOTES_ES   the "What's new" of an app's first native release (empty: generated)
//   AUTOMATIC_AFTER_PRODUCTION   `true`: an automatic run waits until a `<TAG_PREFIX>-v*` GitHub release is a production one
//                (not a prerelease: android-release.yml marks a production release so, and a promotion to production marks the
//                promoted build's), so an app whose first builds go to a testing track (an owner's check before a cutover)
//                makes no automatic release before one of them is promoted: the promotion turns them on, nothing to flip.
//   GH_TOKEN, GITHUB_REPOSITORY, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** bloom.json is JSONC: comments and trailing commas. */
export function parseJsonc(src) {
  let code = '';
  for (let i = 0, str = false; i < src.length; i++) {
    const c = src[i];
    if (str) {
      code += c;
      if (c === '\\') code += src[++i] ?? '';
      else if (c === '"') str = false;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      code += '\n';
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i + 2) + 1;
      if (i === 0) break;
      continue;
    }
    if (c === '"') str = true;
    code += c;
  }
  return JSON.parse(code.replace(/,(\s*[}\]])/g, '$1'));
}

/** An automatic release waits this long after the last one; a dispatch never waits. */
export const RELEASE_INTERVAL_HOURS = 24;
const HOUR = 3_600_000;

/**
 * Why an automatic run must not release yet, or undefined: the last release (`tag`, published at `publishedAt`) is less than
 * RELEASE_INTERVAL_HOURS old at `now`. A dispatch is never held.
 */
export function heldByInterval({ dispatched, tag, publishedAt, now }) {
  if (dispatched || !tag || !publishedAt) return undefined;
  const published = new Date(publishedAt);
  if (Number.isNaN(published.getTime()))
    throw new Error(`${tag} has no publish time: ${publishedAt}`);
  const next = new Date(published.getTime() + RELEASE_INTERVAL_HOURS * HOUR);
  if (now.getTime() >= next.getTime()) return undefined;
  const hours = Math.max(0, Math.floor((now.getTime() - published.getTime()) / HOUR));
  return (
    `the last release, ${tag}, went out ${hours} h ago (${published.toISOString()}); automatic releases go out at most once every ` +
    `${RELEASE_INTERVAL_HOURS} h, so the next one can go out from ${next.toISOString()}, with everything merged until then. ` +
    'An urgent release is a dispatch (Run workflow), which releases now.'
  );
}

/**
 * Why an automatic run must wait for a production release, or undefined: with `wait` (AUTOMATIC_AFTER_PRODUCTION), until one of
 * `releases` (`{ tagName, isPrerelease }`) of `prefix` is not a prerelease. A dispatch is never held.
 */
export function heldUntilProduction({ dispatched, wait, releases, prefix }) {
  if (dispatched || !wait) return undefined;
  const ours = releases.filter((release) => release.tagName.startsWith(`${prefix}-v`));
  if (ours.some((release) => !release.isPrerelease)) return undefined;
  return (
    `no ${prefix}-v* release is a production one yet (${ours.length} on testing tracks); automatic releases start once one is ` +
    'promoted to production (promote-version-code) or released there. An urgent release is a dispatch (Run workflow).'
  );
}

/** Why an automatic run has nothing to release, or undefined: nothing the app is built from changed since `tag`. */
export function heldByNoChange({ dispatched, tag, changes, moved }) {
  if (dispatched || !tag || changes > 0 || moved.length > 0) return undefined;
  return `nothing the Android app is built from changed since ${tag} (a backend-only or web-only change never makes a release).`;
}

const parse = (version) => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) throw new Error(`${version} is not MAJOR.MINOR.PATCH`);
  return [+m[1], +m[2], +m[3]];
};
const compare = (a, b) => {
  const [x, y] = [parse(a), parse(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

/** The highest released version among `<prefix>-v<version>` tags, or undefined. */
export function lastReleased(tags, prefix) {
  const versions = tags
    .map((tag) => tag.trim())
    .filter((tag) => tag.startsWith(`${prefix}-v`))
    .map((tag) => tag.slice(prefix.length + 2))
    .filter((version) => /^\d+\.\d+\.\d+$/.test(version));
  return versions.sort(compare).pop();
}

/**
 * The next version: bloom.json's own when someone bumped it above the last release, else the last release's patch plus one
 * (minor plus one after patch 999, major plus one after minor 999: versionCode is major*1e6 + minor*1e3 + patch).
 */
export function nextVersion(configured, last) {
  if (!last || compare(configured, last) > 0) return configured;
  let [major, minor, patch] = parse(last);
  patch += 1;
  if (patch > 999) [minor, patch] = [minor + 1, 0];
  if (minor > 999) [major, minor] = [major + 1, 0];
  return `${major}.${minor}.${patch}`;
}

/** `Repo@line:path,path` → { repo, line, paths }. */
export function parseUpstream(spec) {
  return spec
    .split(/\s+/)
    .filter(Boolean)
    .map((entry) => {
      const m = /^([A-Za-z0-9_.-]+)@([^:]+)(?::(.*))?$/.exec(entry);
      if (!m) throw new Error(`UPSTREAM entry ${entry} is not Repo@line:path,path`);
      return { repo: m[1], line: m[2], paths: (m[3] ?? '').split(',').filter(Boolean) };
    });
}

/** The commits a release's notes name: `OxyHQ/<Repo>@<sha>`. */
export function builtWith(body) {
  return Object.fromEntries(
    [...String(body ?? '').matchAll(/OxyHQ\/([A-Za-z0-9_.-]+)@([0-9a-f]{40})/g)].map((m) => [
      m[1],
      m[2],
    ]),
  );
}

export const touches = (files, paths) =>
  paths.length === 0 ||
  files.some((file) => paths.some((path) => file === path || file.startsWith(`${path}/`)));

/** A PR title as a line of "What's new": no `(#123)`, no conventional prefix, at most 110 characters. */
export function noteLine(subject) {
  let line = subject
    .replace(/\s*\(#\d+\)\s*$/, '')
    .replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '')
    .trim();
  if (line.length > 110) line = `${line.slice(0, 109).trimEnd()}…`;
  return line;
}

/** "What's new" in English and Spanish (Play: 500 characters each), from the merged PRs' titles, newest first. */
export function releaseNotes(subjects, upstreamMoved) {
  const lines = [];
  for (const subject of subjects) {
    if (/^(chore|ci|build|test|docs)(\(|:)/i.test(subject) || /^Revert\b/.test(subject)) continue;
    const line = noteLine(subject);
    if (line && !lines.includes(line)) lines.push(line);
  }
  const compose = (head, fallback) => {
    if (lines.length === 0) return fallback;
    let text = head;
    for (const line of lines) {
      const next = `${text}\n• ${line}`;
      if (next.length > 500 || text.split('\n').length > 4) break;
      text = next;
    }
    return text;
  };
  const en = compose(
    "What's new in this beta:",
    upstreamMoved ? 'Improvements and fixes from Bloom and Oxy.' : 'Improvements and fixes.',
  );
  const es = compose(
    'Novedades de esta beta:',
    upstreamMoved ? 'Mejoras y correcciones de Bloom y Oxy.' : 'Mejoras y correcciones.',
  );
  return [
    { language: 'en-US', text: en },
    { language: 'es-ES', text: es },
  ];
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const gh = (...args) =>
  JSON.parse(
    execFileSync('gh', args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  );

/** Whether `repo`'s `line` moved on `paths` since `sha` (or, without one, since `since`). */
export function upstreamMoved({ repo, line, paths }, sha, since) {
  if (sha) {
    const cmp = gh('api', `repos/OxyHQ/${repo}/compare/${sha}...${line}`);
    if (cmp.status === 'identical' || cmp.status === 'behind') return false;
    const files = (cmp.files ?? []).map((file) => file.filename);
    // The compare lists at most 300 files: more is a move.
    return files.length >= 300 || touches(files, paths);
  }
  for (const path of paths.length ? paths : ['']) {
    const query = new URLSearchParams({
      sha: line,
      since,
      per_page: '1',
      ...(path ? { path } : {}),
    });
    if (gh('api', `repos/OxyHQ/${repo}/commits?${query}`).length > 0) return true;
  }
  return false;
}

function main() {
  const env = process.env;
  const out = (key, value) => appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
  const summary = (text) =>
    env.GITHUB_STEP_SUMMARY && appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
  const stop = (why) => {
    console.log(`::notice::No Android release: ${why}`);
    summary(`No Android release: ${why}`);
    out('release', 'false');
  };
  const dispatched = env.EVENT === 'workflow_dispatch';
  const prefix = env.TAG_PREFIX;
  const appPaths = env.APP_PATHS.split(/\s+/).filter(Boolean);
  const configured = parseJsonc(readFileSync(env.BLOOM_JSON, 'utf8')).app?.version;
  if (typeof configured !== 'string') throw new Error(`${env.BLOOM_JSON} names no app.version`);

  const last = lastReleased(git('tag', '--list', `${prefix}-v*`).split('\n'), prefix);
  if (!last && !dispatched)
    return stop(
      `no ${prefix}-v* release yet; an app's first native release is dispatched by hand.`,
    );
  const waiting = heldUntilProduction({
    dispatched,
    wait: env.AUTOMATIC_AFTER_PRODUCTION === 'true',
    releases:
      env.AUTOMATIC_AFTER_PRODUCTION === 'true' && !dispatched
        ? gh('release', 'list', '--limit', '200', '--json', 'tagName,isPrerelease')
        : [],
    prefix,
  });
  if (waiting) return stop(waiting);
  const version = nextVersion(configured, last);

  let subjects = [];
  let moved = [];
  if (last) {
    const tag = `${prefix}-v${last}`;
    let release = {};
    try {
      release = gh('release', 'view', tag, '--json', 'body,publishedAt');
    } catch {
      // A tag with no release: its own date, and compare from it.
    }
    // First the day, so a run inside it stops before asking GitHub about the repositories beside the app.
    const publishedAt =
      release.publishedAt ||
      git('for-each-ref', '--format=%(creatordate:iso-strict)', `refs/tags/${tag}`);
    const held = heldByInterval({ dispatched, tag, publishedAt, now: new Date() });
    if (held) return stop(held);

    subjects = git('log', '--no-merges', '--format=%s', `${tag}..HEAD`, '--', ...appPaths)
      .split('\n')
      .filter(Boolean);
    const heads = builtWith(release.body);
    const since = git('log', '-1', '--format=%cI', tag);
    moved = parseUpstream(env.UPSTREAM ?? '')
      .filter((upstream) => upstreamMoved(upstream, heads[upstream.repo], since))
      .map(({ repo }) => repo);
    const unchanged = heldByNoChange({ dispatched, tag, changes: subjects.length, moved });
    if (unchanged) return stop(unchanged);
  }

  let notes = releaseNotes(subjects, moved.length > 0);
  if (!last && env.FIRST_NOTES_EN?.trim()) notes[0].text = env.FIRST_NOTES_EN.trim();
  if (!last && env.FIRST_NOTES_ES?.trim()) notes[1].text = env.FIRST_NOTES_ES.trim();
  if (env.NOTES_EN?.trim()) notes[0].text = env.NOTES_EN.trim();
  if (env.NOTES_ES?.trim()) notes[1].text = env.NOTES_ES.trim();
  notes = notes.map((note) => ({ ...note, text: note.text.slice(0, 500) }));

  const why = [
    subjects.length ? `${subjects.length} change(s) to the app` : '',
    moved.length ? `${moved.join(', ')} moved` : '',
    dispatched ? 'dispatched by hand (no daily wait)' : '',
  ].filter(Boolean);
  console.log(`::notice::Android release ${version} (last ${last ?? 'none'}): ${why.join('; ')}.`);
  summary(
    `### Android release ${version}\n\nLast release: ${last ?? 'none'}. Why: ${why.join('; ')}.\n\n${notes.map((n) => `**${n.language}**\n\n${n.text}`).join('\n\n')}`,
  );
  out('release', 'true');
  out('version', version);
  out('notes', JSON.stringify(notes));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (error) {
    console.log(`::error::${error.message}`);
    process.exit(1);
  }
}

#!/usr/bin/env node
// Decides whether an app's automatic Android beta runs, at which version and with which "What's new": the `plan` job of
// Mention's and Allo's android-release.yml, on a hosted runner, from the caller's full checkout (tags included).
// docs/engineering/build-and-deploy.md#native-android-releases ("Automatic releases").
//
// It releases when the app's own paths changed since the last `<TAG_PREFIX>-v*` tag, or when a repository laid out beside
// the app moved on the paths the app reads since the commit that release's notes name (`OxyHQ/<Repo>@<sha>`, written by
// android-release.yml; a release without them is compared from its tagged commit's date). A dispatch always releases. An
// automatic run never makes the first release: with no tag yet it stops, and that one is dispatched by hand.
//
// Environment:
//   EVENT        github.event_name
//   TAG_PREFIX   android-native
//   BLOOM_JSON   the app's bloom.json, from the repository root
//   APP_PATHS    the caller's paths the app is built from, space-separated
//   UPSTREAM     the repositories beside it, space-separated `Repo@line:path,path` (no paths: the whole repository)
//   NOTES_EN, NOTES_ES   a dispatch's own "What's new" (empty: generated)
//   FIRST_NOTES_EN, FIRST_NOTES_ES   the "What's new" of an app's first native release (empty: generated)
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
    console.log(`::notice::No Android beta: ${why}`);
    summary(`No Android beta: ${why}`);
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
  const version = nextVersion(configured, last);

  let subjects = [];
  let moved = [];
  if (last) {
    const tag = `${prefix}-v${last}`;
    subjects = git('log', '--no-merges', '--format=%s', `${tag}..HEAD`, '--', ...appPaths)
      .split('\n')
      .filter(Boolean);
    let body = '';
    try {
      body = gh('release', 'view', tag, '--json', 'body').body;
    } catch {
      // A tag with no release: compare from its date.
    }
    const heads = builtWith(body);
    const since = git('log', '-1', '--format=%cI', tag);
    moved = parseUpstream(env.UPSTREAM ?? '')
      .filter((upstream) => upstreamMoved(upstream, heads[upstream.repo], since))
      .map(({ repo }) => repo);
    if (!dispatched && subjects.length === 0 && moved.length === 0) {
      return stop(`nothing the app is built from changed since ${tag}.`);
    }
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
    dispatched ? 'dispatched' : '',
  ].filter(Boolean);
  console.log(`::notice::Android beta ${version} (last ${last ?? 'none'}): ${why.join('; ')}.`);
  summary(
    `### Android beta ${version}\n\nLast release: ${last ?? 'none'}. Why: ${why.join('; ')}.\n\n${notes.map((n) => `**${n.language}**\n\n${n.text}`).join('\n\n')}`,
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

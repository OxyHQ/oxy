#!/usr/bin/env node
// The Bloom pin of an app (docs/engineering/build-and-deploy.md#the-bloom-pin): the plan of bloom-pin.yml's bump.
//
// Every Bloom app builds, in CI, in its deploys and in its pre-push check, against ONE commit of OxyHQ/Bloom, the one its
// `bloom.pin` names (beside its bloom.json: one line, the commit's 40 hex digits). Bloom's `main` reaches the app only through
// a pull request that moves the pin: it runs the app's own CI against the new Bloom, a migration the new Bloom needs goes into
// it, and production changes only when it merges. Why: Bloom #2066 changed the existing bottom bar in place, every app built
// against Bloom's `main` as it moved, and mention.org's mobile bottom bar broke with no change of Mention's (fixed by #2089).
//
// This reads the pin on the app's base branch and a checkout of Bloom's `main` (with history), and writes for the workflow:
//   changed   `true` when Bloom's main is not the pinned commit
//   to        Bloom's main, the commit the pull request pins
//   automerge `true` unless a changelog fragment Bloom added since the pin cannot be read for what apps see: it says no
//             `existing` (written before the field), or `existing: changed` with neither `opt-in:` nor `approved:` (Bloom's
//             changelog check refuses that). Those wait for a person. A change that says how apps switch it on (`opt-in:`)
//             or who approved it as global by design (`approved:`, the owner's consent recorded on the Bloom pull request)
//             merges once CI is green, listed first in the description
//   title, body_file   the pull request's
//
// Environment: PIN_FILE (the caller's bloom.pin, from its checkout's root), BLOOM_DIR (Bloom's checkout at main, full
// history), GITHUB_OUTPUT, GITHUB_STEP_SUMMARY (optional), RUNNER_TEMP (where the body is written).

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;

/** A bloom.pin's commit: one line, 40 lowercase hex digits (a trailing newline is fine, nothing else is). */
export function parsePin(text, file = 'bloom.pin') {
  const sha = String(text ?? '').trim();
  if (!SHA.test(sha))
    throw new Error(
      `${file} must hold one Bloom commit (40 lowercase hex digits), not ${JSON.stringify(sha.slice(0, 60))}`,
    );
  return sha;
}

/** A changelog fragment's front matter (Bloom's changes/README.md): `key: value` lines between `---` fences. */
export function parseFragment(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text ?? ''));
  const fields = {};
  if (!m) return fields;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (kv) fields[kv[1]] = kv[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return fields;
}

/**
 * Why a fragment holds the bump for a person, or '' when it does not. Only a fragment the bump cannot read for what apps see
 * holds it: one that does not say (`existing` missing, or not `unchanged`/`changed`: written before the field), or
 * `existing: changed` with neither `opt-in:` nor `approved:` (Bloom's changelog check refuses that). A change that names its
 * opt-in, or who approved it as global by design (the owner's consent, recorded on the Bloom pull request), merges once CI is
 * green: the owner wants Bloom's work in production at once (2026-12-14), and `approved:` is that consent.
 */
export function holdReason(fields) {
  const existing = fields.existing;
  if (existing === 'changed') {
    if (fields.approved || fields['opt-in']) return '';
    return 'changes what apps already see and names neither `opt-in:` nor `approved:`';
  }
  if (existing !== 'unchanged')
    return 'does not say whether it changes what apps already see (`existing`)';
  return '';
}

/**
 * How a change that apps already see is switched on, or '' for one apps do not see: global by design with who approved it
 * (listed first: no app can switch it off), or the opt-in apps use.
 */
export function seenReason(fields) {
  if (fields.existing !== 'changed') return '';
  if (fields.approved)
    return `**global by design, every app gets it**: approved: ${fields.approved}${fields['opt-in'] ? `; opt-in: ${fields['opt-in']}` : ''}`;
  if (fields['opt-in']) return `opt-in: ${fields['opt-in']}`;
  return '';
}

/** `subject (#123)` → { subject, number }. */
export function prOf(subject) {
  const m = /^(.*?)\s*\(#(\d+)\)\s*$/.exec(subject);
  return m ? { subject: m[1], number: m[2] } : { subject, number: '' };
}

/**
 * The pull request's description. Bloom's pull requests are named in code (`Bloom #123`), never as links or `OxyHQ/Bloom#123`:
 * a reference in a description that is rewritten on every move would put a back-link on each of them every time.
 */
export function prBody({ from, to, commits, fragments, held, seen = [] }) {
  const lines = [
    `Moves this app's Bloom pin from \`${from.slice(0, 12)}\` to \`${to.slice(0, 12)}\`, Bloom's \`main\`.`,
    '',
    'CI builds and tests the app against the new Bloom here; production changes only when this merges. A migration the',
    'new Bloom needs goes into this pull request (push it to this branch: the bump keeps your commits and moves the pin',
    'on top of them).',
    '',
  ];
  if (held.length) {
    lines.push(
      '**Held for a person.** These changes cannot be read for what apps already see; check them before merging:',
      '',
      ...held.map(({ path, reason }) => `- \`${path}\`: ${reason}`),
      '',
    );
  } else {
    lines.push('It merges once CI is green.', '');
  }
  if (seen.length) {
    lines.push(
      '**What apps already see changes.** Each says how, global ones (approved by the owner) first:',
      '',
      ...seen.map(({ path, reason }) => `- \`${path}\`: ${reason}`),
      '',
    );
  }
  if (fragments.length) {
    lines.push('<details><summary>Changelog fragments</summary>', '');
    for (const { path, fields } of fragments) {
      lines.push(
        `- \`${path}\` (${fields.package ?? '?'}, ${fields.section ?? '?'}, existing: ${fields.existing ?? 'not said'}${fields['opt-in'] ? `, opt-in: ${fields['opt-in']}` : ''}${fields.approved ? `, approved: ${fields.approved}` : ''})`,
      );
    }
    lines.push('', '</details>', '');
  }
  const shown = commits.slice(0, 150);
  lines.push(`<details><summary>Bloom commits (${commits.length})</summary>`, '');
  for (const { sha, subject } of shown) {
    const { subject: text, number } = prOf(subject);
    lines.push(
      `- \`${sha.slice(0, 9)}\`${number ? ` \`Bloom #${number}\`` : ''} ${text.replace(/[<>]/g, '')}`,
    );
  }
  if (commits.length > shown.length) lines.push(`- … and ${commits.length - shown.length} more`);
  lines.push('', '</details>', '', 'Opened by OxyHQ/oxy `bloom-pin.yml`.');
  return lines.join('\n');
}

function main() {
  const env = process.env;
  const out = (key, value) => appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
  const git = (...args) =>
    execFileSync('git', ['-C', env.BLOOM_DIR, ...args], {
      encoding: 'utf8',
      maxBuffer: 64 << 20,
    }).trim();

  const from = parsePin(readFileSync(env.PIN_FILE, 'utf8'), env.PIN_FILE);
  const to = git('rev-parse', 'HEAD');
  out('to', to);
  if (from === to) {
    console.log(`${env.PIN_FILE} is Bloom's main (${to}); nothing to bump.`);
    out('changed', 'false');
    return;
  }
  // Bloom's main never rewrites history (the merge queue only adds), so the pin is an ancestor; if not, say so and bump.
  let ancestor = true;
  try {
    git('merge-base', '--is-ancestor', from, to);
  } catch {
    ancestor = false;
    console.log(
      `::warning::${from} is not an ancestor of Bloom's main ${to}; the range below is what main has that it lacks.`,
    );
  }

  const commits = git('log', '--first-parent', '--format=%H%x09%s', `${from}..${to}`)
    .split('\n')
    .filter(Boolean)
    .map((line) => ({ sha: line.slice(0, 40), subject: line.slice(41) }));

  // Each fragment added in the range, read where it is now, or (compiled and deleted by a release since) where it was added.
  const added = new Map();
  let commit = '';
  for (const line of git(
    'log',
    '--diff-filter=A',
    '--name-only',
    '--format=commit %H',
    `${from}..${to}`,
    '--',
    'changes',
  ).split('\n')) {
    if (line.startsWith('commit ')) commit = line.slice(7);
    else if (/^changes\/[^/]+\.md$/.test(line) && line !== 'changes/README.md' && !added.has(line))
      added.set(line, commit);
  }
  const fragments = [...added].map(([path, at]) => {
    let text;
    try {
      text = git('show', `${to}:${path}`);
    } catch {
      text = git('show', `${at}:${path}`);
    }
    return { path, fields: parseFragment(text) };
  });
  const held = fragments
    .map(({ path, fields }) => ({ path, reason: holdReason(fields) }))
    .filter(({ reason }) => reason);
  const seen = fragments
    .map(({ path, fields }) => ({
      path,
      reason: seenReason(fields),
      approved: Boolean(fields.approved),
    }))
    .filter(({ reason }) => reason)
    // The approved, global changes first: no app can switch them off.
    .sort((a, b) => Number(b.approved) - Number(a.approved));

  const body = prBody({ from, to, commits, fragments, held, seen });
  const bodyFile = join(env.RUNNER_TEMP ?? '.', 'bloom-pin-body.md');
  writeFileSync(
    bodyFile,
    `${body}\n${ancestor ? '' : `\n> The old pin \`${from}\` is not on Bloom's main.\n`}`,
  );
  out('changed', 'true');
  out('automerge', held.length ? 'false' : 'true');
  out('title', `Build with Bloom ${to.slice(0, 12)}`);
  out('body_file', bodyFile);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${body}\n`);
  console.log(
    `Bloom ${from.slice(0, 12)} → ${to.slice(0, 12)}: ${commits.length} commit(s), ${fragments.length} fragment(s), ${held.length} held.`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();

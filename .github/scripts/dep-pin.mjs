#!/usr/bin/env node
// The pin of a repository an app reads by path (docs/engineering/build-and-deploy.md#the-sdk-pins): the plan of dep-pin.yml's
// bump for oxy, Gemies, Allo or Clarity (Bloom's has its own plan, bloom-pin.mjs, which also reads Bloom's changelog fragments).
//
// An app that reads another repository by path (bloom.json's `"path"`) builds, in CI, in its deploys and in its pre-push check,
// against ONE commit of it, the one `pins/<Repo>.pin` names (one line, 40 hex digits). The repository's line reaches the app only
// through a pull request that moves the pin: the app's own CI runs on it first. Why: Mention built against Allo's `main` as it
// moved, and AlloSDK making a parameter required broke Mention's main (OxyHQ/Allo#458, OxyHQ/Mention#3052).
//
// This reads the pin on the app's base branch and a checkout of the repository's line (with history), and writes:
//   changed   `true` when the line's head is not the pinned commit
//   to        the line's head, the commit the pull request pins
//   automerge `true`: the SDK repository's consumer guard (sdk-consumers.yml) and the app's CI on the pull request decide
//   title, body_file   the pull request's
//
// Environment: PIN_FILE (the pin, from the caller's checkout's root), REPO (OxyHQ/<REPO>), DEP_DIR (its checkout at the line,
// full history), GITHUB_OUTPUT, GITHUB_STEP_SUMMARY (optional), RUNNER_TEMP (where the body is written).

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parsePin } from './bloom-pin.mjs';

/** The pull request's description: the range and its first-parent commits, each a link. */
export function depPrBody({ repo, from, to, commits, ancestor = true }) {
  const lines = [
    `Moves the pin of OxyHQ/${repo} from \`${from.slice(0, 12)}\` to \`${to.slice(0, 12)}\` ([compare](https://github.com/OxyHQ/${repo}/compare/${from}...${to})).`,
  ];
  if (!ancestor)
    lines.push(
      '',
      `> The pinned commit is not an ancestor of the new one: the list is what the new one has that it lacks.`,
    );
  lines.push('', `<details><summary>${commits.length} commit(s)</summary>`, '');
  for (const { sha, subject } of commits.slice(0, 200))
    lines.push(
      `- [\`${sha.slice(0, 9)}\`](https://github.com/OxyHQ/${repo}/commit/${sha}) ${subject}`,
    );
  if (commits.length > 200) lines.push(`- … and ${commits.length - 200} more`);
  lines.push('', '</details>', '', 'Opened by OxyHQ/oxy `dep-pin.yml`.');
  return lines.join('\n');
}

export const depTitle = (repo, to) => `Build with ${repo} ${to.slice(0, 12)}`;

function main() {
  const env = process.env;
  const out = (key, value) => appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
  const git = (...args) =>
    execFileSync('git', ['-C', env.DEP_DIR, ...args], {
      encoding: 'utf8',
      maxBuffer: 64 << 20,
    }).trim();
  const repo = env.REPO;
  if (!/^[A-Za-z0-9_.-]+$/.test(repo ?? ''))
    throw new Error(`REPO must name an OxyHQ repository, not ${JSON.stringify(repo)}`);

  const from = parsePin(readFileSync(env.PIN_FILE, 'utf8'), env.PIN_FILE);
  const to = git('rev-parse', 'HEAD');
  out('to', to);
  if (from === to) {
    console.log(`${env.PIN_FILE} is ${repo}'s head (${to}); nothing to bump.`);
    out('changed', 'false');
    return;
  }
  let ancestor = true;
  try {
    git('merge-base', '--is-ancestor', from, to);
  } catch {
    ancestor = false;
  }
  const commits = git('log', '--first-parent', '--format=%H%x09%s', `${from}..${to}`)
    .split('\n')
    .filter(Boolean)
    .map((line) => ({ sha: line.slice(0, 40), subject: line.slice(41) }));
  const body = depPrBody({ repo, from, to, commits, ancestor });
  const bodyFile = join(env.RUNNER_TEMP ?? '.', 'dep-pin-body.md');
  writeFileSync(bodyFile, `${body}\n`);
  out('changed', 'true');
  out('automerge', 'true');
  out('title', depTitle(repo, to));
  out('body_file', bodyFile);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${body}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (error) {
    console.log(`::error::${error.message}`);
    process.exit(1);
  }
}

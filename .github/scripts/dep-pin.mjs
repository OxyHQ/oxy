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
//
// The toolchain moves with the pin. An SDK whose consumers.json names its `bloomPin` is written against that Bloom commit, and its
// consumer guard (sdk-consumers.yml) checks the apps with that Bloom, not their published toolchain. An app whose published
// toolchain (`toolchain/` beside its `pins/`) is older than the first Bloom release carrying that commit gets the toolchain moved
// in the same pull request (`staged_toolchain`, `toolchain_dir`); while no release carries it yet the bump waits (`wait=true`),
// and the next run, after Bloom's release, opens it. BLOOM_DIR: Bloom's main with its history (no blobs).

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { COMPILER, newer, stageToolchain } from './bloom-release.mjs';
import { parsePin } from './bloom-pin.mjs';

/**
 * The first Bloom release that carries commit `sha`: the compiler's version at `sha` when no changelog fragment waits there (that
 * release already holds everything an app compiles), else the first version `main` set after it. Null when none has yet.
 * `git` runs in a Bloom checkout with main's history (`origin/main` or `HEAD`).
 */
export function releaseCarrying(git, sha, mainRef = 'HEAD') {
  const versionAt = (commit) => JSON.parse(git('show', `${commit}:compiler/package.json`)).version;
  const at = versionAt(sha);
  const pending = git('ls-tree', '--name-only', sha, 'changes/')
    .split('\n')
    .filter((f) => f.endsWith('.md') && !f.endsWith('/README.md'));
  if (pending.length === 0) return at;
  const after = git(
    'rev-list',
    '--reverse',
    '--ancestry-path',
    `${sha}..${mainRef}`,
    '--',
    'compiler/package.json',
  )
    .split('\n')
    .filter(Boolean);
  for (const commit of after) {
    const version = versionAt(commit);
    if (newer(at, version)) return version;
  }
  return null;
}

/** The toolchain an app's pin sits beside (`<app>/pins/<Repo>.pin` → `<app>/toolchain`), or null when the app has none. */
export function toolchainBeside(pinFile, exists = existsSync) {
  const dir = join(dirname(dirname(pinFile)), 'toolchain');
  return exists(join(dir, 'package.json')) ? dir : null;
}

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

/** The SDK's consumers.json at `commit`, or null where it has none. */
function readConsumers(git, commit) {
  try {
    return JSON.parse(git('show', `${commit}:consumers.json`));
  } catch {
    return null;
  }
}

/** Whether the compiler `version` is on npm (a release merges before CI publishes it). */
function published(version) {
  try {
    return (
      execFileSync('npm', ['view', `${COMPILER}@${version}`, 'version'], {
        encoding: 'utf8',
      }).trim() === version
    );
  } catch {
    return false;
  }
}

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
  let body = depPrBody({ repo, from, to, commits, ancestor });
  let automerge = true;

  // The toolchain the SDK at `to` needs: the first Bloom release carrying the Bloom it is written against.
  const toolchain = toolchainBeside(env.PIN_FILE);
  const config = toolchain && env.BLOOM_DIR ? readConsumers(git, to) : null;
  if (config?.bloomPin) {
    const bloomSha = parsePin(
      git('show', `${to}:${config.bloomPin}`),
      `${repo}'s ${config.bloomPin}`,
    );
    const bloomGit = (...args) =>
      execFileSync('git', ['-C', env.BLOOM_DIR, ...args], {
        encoding: 'utf8',
        maxBuffer: 64 << 20,
      }).trim();
    const needed = releaseCarrying(bloomGit, bloomSha);
    const installed = JSON.parse(readFileSync(join(toolchain, 'package.json'), 'utf8'))
      .dependencies?.[COMPILER];
    if (!needed || !published(needed)) {
      const why = `${repo} ${to.slice(0, 12)} is written against Bloom ${bloomSha.slice(0, 12)}, which no published Bloom release carries yet${needed ? ` (${needed} is not on npm yet)` : ''}: the bump waits for it.`;
      console.log(`::notice::${why}`);
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${why}\n`);
      out('changed', 'false');
      out('wait', 'true');
      return;
    }
    if (newer(installed, needed)) {
      const staged = stageToolchain({
        dir: toolchain,
        to: needed,
        runnerTemp: env.RUNNER_TEMP ?? '.',
      });
      out('staged_toolchain', staged.work);
      out('toolchain_dir', toolchain.replace(/^app\//, ''));
      body += `\n\n**The toolchain moves with it:** ${repo} at this commit is written against Bloom \`${bloomSha.slice(0, 12)}\`, which Bloom ${needed} is the first release to carry; \`${toolchain.replace(/^app\//, '')}\` moves from ${installed} to ${needed}.`;
      if (staged.reasons.length > 0) {
        automerge = false;
        body += `\n\nReview these changes before merging:\n\n${staged.reasons.map((r) => `- ${r}`).join('\n')}`;
      }
    }
  }

  const bodyFile = join(env.RUNNER_TEMP ?? '.', 'dep-pin-body.md');
  writeFileSync(bodyFile, `${body}\n`);
  out('changed', 'true');
  out('automerge', automerge ? 'true' : 'false');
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

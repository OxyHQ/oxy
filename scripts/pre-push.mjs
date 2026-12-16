#!/usr/bin/env bun
/**
 * The fast checks CI's `Guards` job runs, on the developer's own machine, before
 * a push leaves it. A push that fails one never reaches GitHub, so it never
 * becomes a pull request, never takes a CI slot and never expels a merge-queue
 * entry (docs/engineering/pre-push-verify.md).
 *
 * It is the FIRST filter, not the gate: CI still runs everything, because a hook
 * can be skipped and differs per machine. It only runs what costs seconds and
 * needs no network or database. The slow suites (API Jest, platform, apps) stay
 * in CI. That is why it is a subset of `bun run check` rather than `check`
 * itself: `check` builds and runs every suite, minutes and a database a hook
 * cannot ask for (docs/engineering/standards.md#oxy).
 *
 *   git push                       git runs it (core.hooksPath = .githooks)
 *   bun scripts/pre-push.mjs --all  by hand, against origin/main
 *   OXY_SKIP_PRE_PUSH=1 git push    skip it, once
 *
 * It FAILS CLOSED only when a check fails. A missing tool, an unreachable base
 * or an unexpected error lets the push through with a warning, so a broken
 * installation can never block someone from pushing.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ZERO = /^0+$/;
// Git exports GIT_DIR, GIT_INDEX_FILE and friends to a hook. A check that runs its own
// `git init` / `git add` (the secret-scan test does) would inherit them and write into THIS
// worktree's index, leaving it with one file and failing every later check. Children find the
// repository from their own cwd instead.
const cleanEnv = () => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_') && k !== 'GIT_EDITOR') delete env[k];
  return env;
};
const run = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: cleanEnv(),
    ...opts,
  });
const git = (...args) => run('git', args);

/** The checks, each with the changed files that make it relevant. */
export const CHECKS = [
  {
    name: 'Biome (changed files)',
    when: (files) => files.some((f) => /\.(m?[jt]sx?|jsonc?|css)$/.test(f)),
    command: (files) => [
      'bunx',
      [
        'biome',
        'check',
        '--no-errors-on-unmatched',
        '--files-ignore-unknown=true',
        ...files.filter((f) => /\.(m?[jt]sx?|jsonc?|css)$/.test(f)),
      ],
    ],
  },
  {
    name: 'Lockfile sync (a package.json changed)',
    when: (files) => files.some((f) => /(^|\/)package\.json$/.test(f) || f === 'bun.lock'),
    command: () => ['bun', ['scripts/check-lockfile-sync.mjs']],
  },
  {
    name: 'Migration phases',
    when: (files) => files.some((f) => f.startsWith('packages/api/drizzle/')),
    command: () => ['bun', ['scripts/check-migration-phases.mjs']],
  },
  {
    name: 'Migration journal order',
    when: (files) => files.some((f) => f.startsWith('packages/api/drizzle/')),
    command: () => ['bun', ['scripts/check-migration-journal-order.mjs']],
  },
  {
    name: 'Migration locks',
    when: (files) => files.some((f) => f.startsWith('packages/api/drizzle/')),
    command: () => ['bun', ['scripts/check-migration-locks.mjs']],
  },
  {
    name: 'First-party permission vocabulary (ADR 0066)',
    when: (files) => files.some((f) => f.startsWith('packages/') && /\.(ts|tsx)$/.test(f)),
    command: () => ['bun', ['scripts/check-first-party-permission-vocabulary.mjs']],
  },
  {
    name: 'drizzle-orm only through @oxy.so/db',
    when: (files) => files.some((f) => /\.(?:[cm]?[jt]s|tsx|jsx)$/.test(f)),
    command: () => ['bun', ['scripts/check-drizzle-owner.mjs']],
  },
  {
    name: 'AGENTS.md budget',
    when: (files) => files.some((f) => f.endsWith('AGENTS.md')),
    command: () => ['bun', ['run', 'validate:agents-md']],
  },
  {
    name: 'Secret scan',
    when: () => true,
    command: () => ['bun', ['scripts/check-secret-scan.mjs']],
  },
];

/** `[{ localSha, remoteSha }]` for the branches this push updates. */
function pushedRefs(stdin) {
  const out = [];
  for (const line of stdin.split('\n')) {
    const [localRef, localSha, , remoteSha] = line.trim().split(/\s+/);
    // `git push origin HEAD` hands the hook `HEAD`, not `refs/heads/<name>`.
    const isBranch = localRef === 'HEAD' || localRef?.startsWith('refs/heads/');
    if (!isBranch || !localSha || ZERO.test(localSha)) continue;
    out.push({ localSha, remoteSha: remoteSha ?? '0' });
  }
  return out;
}

function baseFor({ localSha, remoteSha }) {
  if (remoteSha && !ZERO.test(remoteSha) && git('cat-file', '-e', remoteSha).status === 0) {
    return remoteSha;
  }
  for (const ref of ['origin/main', 'origin/HEAD']) {
    const mb = git('merge-base', localSha, ref);
    if (mb.status === 0 && mb.stdout.trim()) return mb.stdout.trim();
  }
  return null;
}

function changedFiles(base, head) {
  const r = git('diff', '--name-only', '--diff-filter=ACMR', base, head);
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null;
}

function main() {
  const args = process.argv.slice(2);
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: a git hook, not a Turborepo task
  if (process.env.OXY_SKIP_PRE_PUSH === '1' || process.env.CI) return 0;

  const head = git('rev-parse', 'HEAD').stdout.trim();
  let refs;
  if (args.includes('--all')) {
    refs = [{ localSha: head, remoteSha: '0' }];
  } else {
    let stdin = '';
    try {
      stdin = readFileSync(0, 'utf8');
    } catch {}
    refs = pushedRefs(stdin);
  }
  if (refs.length === 0) return 0;

  const files = new Set();
  for (const ref of refs) {
    // The checks read the working tree, so they only speak for the commit that
    // is checked out. Pushing another branch from here is not checked.
    if (ref.localSha !== head) {
      console.warn('pre-push: not checking a branch that is not checked out.');
      continue;
    }
    const base = baseFor(ref);
    if (!base) {
      console.warn('pre-push: no base to compare with (fetch origin); skipping.');
      continue;
    }
    for (const f of changedFiles(base, ref.localSha) ?? []) files.add(f);
  }
  if (files.size === 0) return 0;

  const list = [...files];
  const failed = [];
  for (const check of CHECKS) {
    if (!check.when(list)) continue;
    const [cmd, cmdArgs] = check.command(list);
    const started = Date.now();
    const result = run(cmd, cmdArgs);
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (result.error) {
      console.warn(`pre-push: ${check.name}: cannot run ${cmd} (${result.error.code}); skipped.`);
      continue;
    }
    if (result.status === 0) {
      console.log(`  ok   ${check.name} (${seconds}s)`);
    } else {
      failed.push(check.name);
      console.error(`  FAIL ${check.name} (${seconds}s)`);
      console.error(`${result.stdout}${result.stderr}`.trim().split('\n').slice(-25).join('\n'));
    }
  }

  if (failed.length > 0) {
    console.error(
      `\npre-push: ${failed.length} check(s) failed, nothing was pushed: ${failed.join(', ')}.\n` +
        'Fix them, or push anyway once with OXY_SKIP_PRE_PUSH=1 git push (CI runs them all again).',
    );
    return 1;
  }
  return 0;
}

export { pushedRefs };

if (import.meta.main) process.exit(main());

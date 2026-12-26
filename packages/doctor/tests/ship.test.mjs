// bun test tests/ship.test.mjs: oxy-queue (src/ship.sh), the one source every repository ships through (its `ship` script). It runs
// under any locale: it crashed with `upstream…: unbound variable` when it had to rebase, because under a locale that is not UTF-8
// bash reads the bytes of `…` after a bare `$upstream` as part of the name. It braces a variable that text follows, and takes a
// UTF-8 locale itself.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'bun:test';

const root = join(import.meta.dirname, '..');
const ship = join(root, 'src/ship.sh');
test('ship.sh has no bare variable followed by non-ASCII text', () => {
  const bad = [];
  readFileSync(ship, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      if (/\$[A-Za-z_][A-Za-z0-9_]*[^\p{ASCII}]/u.test(line)) bad.push(`${i + 1}: ${line.trim()}`);
    });
  assert.deepEqual(bad, []);
});

test('the package runs it as oxy-queue', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.bin['oxy-queue'], './src/ship.sh');
  assert.ok(pkg.files.includes('src'));
  assert.match(readFileSync(ship, 'utf8'), /^#!\/usr\/bin\/env bash\n/);
});

test('ship.sh takes a UTF-8 locale and parses under a Latin-1 one', () => {
  assert.match(readFileSync(ship, 'utf8'), /export LC_ALL="\$utf8"/);
  const parsed = spawnSync('bash', ['-n', ship], {
    env: { ...process.env, LC_ALL: 'en_US.ISO8859-1' },
  });
  assert.equal(parsed.status, 0, String(parsed.stderr));
  const help = spawnSync('bash', [ship, '--help'], {
    env: { ...process.env, LC_ALL: 'en_US.ISO8859-1' },
    encoding: 'utf8',
  });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /merge queue/);
});

test("ship.sh names no repository: it is one file for every repository that ships this way (the remote's owner/name)", () => {
  const code = readFileSync(ship, 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'));
  assert.deepEqual(
    code.filter((line) => /OxyHQ\//.test(line)),
    [],
  );
  const derive = spawnSync(
    'bash',
    [
      '-c',
      `sed -n '/^origin_repo=/p' "${ship}" | sed 's/^origin_repo=//' > /dev/null; for url in https://github.com/OxyHQ/Mention.git git@github.com:OxyHQ/Allo.git; do origin_url="$url"; eval "$(sed -n '/^origin_repo=/p' "${ship}")"; echo "$origin_repo"; done`,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(derive.stdout, 'OxyHQ/Mention\nOxyHQ/Allo\n', derive.stderr);
});

// GitHub's proxy answers 504 now and then: a transient failure is retried (at most five times), any other fails at once, and
// `--wait` exits 0 only on a merge. A run once exited 0 after a "Gateway Timeout" with its pull request still open.
const retryBlock = () => {
  const text = readFileSync(ship, 'utf8');
  const block = /# --- retry[^\n]*\n([\s\S]*?)# --- end retry ---/.exec(text)?.[1];
  assert.ok(block, 'ship.sh keeps its retry block between the markers');
  return block;
};
const runRetry = (fake) =>
  spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail; say() { echo "ship: $*" >&2; }; ${retryBlock()}
count_file=$(mktemp); echo 0 >"$count_file"
fake() { n=$(($(cat "$count_file") + 1)); echo "$n" >"$count_file"; ${fake}; }
status=0; retry fake || status=$?; echo "calls=$(cat "$count_file") status=$status"`,
    ],
    { encoding: 'utf8', env: { ...process.env, SHIP_RETRY_SECONDS: '0' } },
  );

test('a transient GitHub failure is retried, then succeeds', () => {
  const r = runRetry(
    'if [ "$n" -lt 3 ]; then echo "Post https://api.github.com/graphql: Gateway Timeout" >&2; return 1; fi; echo ok',
  );
  assert.match(r.stdout, /ok\ncalls=3 status=0/, r.stderr);
});

test('a transient failure that does not end fails after five tries', () => {
  const r = runRetry(
    'echo "fatal: unable to access: CONNECT tunnel failed, response 504" >&2; return 1',
  );
  assert.match(r.stdout, /calls=5 status=1/, r.stderr);
});

test('any other failure fails at once (a red pre-push hook is never pushed again)', () => {
  const r = runRetry(
    'echo "pre-push: 1 check(s) failed, nothing was pushed: Rust lint (timed out after 30 min)" >&2; return 1',
  );
  assert.match(r.stdout, /calls=1 status=1/, r.stderr);
});

const requiredBlock = () => {
  const text = readFileSync(ship, 'utf8');
  const block = /# --- required[^\n]*\n([\s\S]*?)# --- end required ---/.exec(text)?.[1];
  assert.ok(block, 'ship.sh keeps its required-checks block between the markers');
  return block;
};
const verdict = (required, checks) =>
  spawnSync(
    'bash',
    ['-c', `${requiredBlock()}\nrequired_verdict "$1" "$2"`, 'x', required, checks],
    {
      encoding: 'utf8',
    },
  ).stdout.trim();

test('the queue takes a pull request once its required checks pass, whatever the others do', () => {
  const rows = (...r) => r.map((x) => x.join('\t')).join('\n');
  assert.equal(
    verdict('CI complete', rows(['CI complete', 'PASS'], ['simulator', 'PENDING'])),
    'pass',
  );
  assert.equal(
    verdict('CI complete', rows(['CI complete', 'PENDING'], ['simulator', 'PASS'])),
    'pending',
  );
  assert.equal(verdict('CI complete', rows(['CI complete', 'FAIL'])), 'fail');
  assert.equal(
    verdict('CI complete', rows(['CI complete', 'FAIL'], ['CI complete', 'PASS'])),
    'pass',
    'a rerun that passed',
  );
  assert.equal(verdict('CI complete', ''), 'pending', 'no check reported yet');
  assert.equal(verdict('A\nB', rows(['A', 'PASS'])), 'pending');
  assert.equal(verdict('A\nB', rows(['A', 'PASS'], ['B', 'PASS'])), 'pass');
  assert.equal(
    verdict('', rows(['A', 'PASS'])),
    'pending',
    'a base with no required check is never enqueued by this',
  );
});

test('ship.sh exits 0 only once its pull request is queued (merged with --wait); a state it cannot read is exit 3', () => {
  const text = readFileSync(ship, 'utf8');
  const loop = text.slice(text.indexOf('deadline=$((SECONDS'));
  assert.match(loop, /MERGED\)\s*\n\s*say[^\n]*\n[^\n]*\n\s*exit 0/);
  assert.match(loop, /queued" == true[\s\S]*?\$wait \|\| exit 0/);
  assert.match(loop, /cannot read #\$number's state[^\n]*\n\s*exit 3/);
  assert.match(loop, /enqueuePullRequest/);
  const exits = [...loop.matchAll(/exit (\d)/g)].map((m) => m[1]);
  assert.equal(exits.filter((e) => e === '0').length, 2, 'queued (without --wait) and merged');
});

test('a pull request the queue removed since the run began is never enqueued again', () => {
  const loop = readFileSync(ship, 'utf8');
  const removal = loop.indexOf('REMOVED_FROM_MERGE_QUEUE_EVENT');
  const enqueue = loop.indexOf('enqueuePullRequest(input');
  assert.ok(removal > 0 && enqueue > removal, 'the removal check comes before the enqueue');
  assert.match(loop, /was removed from the queue[^\n]*\n\s*exit 1/);
});

// A pull request already in the merge queue is never pushed to: GitHub refuses it ("protected branch hook declined", Bloom #2268),
// so a run whose branch is queued waits on it at the same HEAD and stops, pushing nothing, at another. A real repository and
// remote, with a fake gh that reports the branch's pull request as queued at a given head.
const runQueued = (queuedHead) => {
  const dir = mkdtempSync(join(tmpdir(), 'oxy-queue-queued-'));
  const git = (...args) => spawnSync('git', args, { cwd: join(dir, 'work'), encoding: 'utf8' });
  try {
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', join(dir, 'remote.git')]);
    spawnSync('git', ['clone', '-q', join(dir, 'remote.git'), join(dir, 'work')]);
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
    git('push', '-q', 'origin', 'HEAD:main');
    git(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'change',
    );
    const head = git('rev-parse', 'HEAD').stdout.trim();
    const bin = join(dir, 'bin');
    spawnSync('mkdir', [bin]);
    writeFileSync(
      join(bin, 'gh'),
      `#!/usr/bin/env bash
case "$1 $2" in
  "pr list") echo "7 ${queuedHead === 'head' ? head : '0123456789abcdef0123456789abcdef01234567'}" ;;
  "api graphql") echo true ;;
  "api repos/"*) echo "CI complete" ;;
  "pr view") echo "OPEN  auto" ;;
  *) echo "unexpected gh $*" >&2; exit 9 ;;
esac
`,
    );
    chmodSync(join(bin, 'gh'), 0o755);
    const run = spawnSync('bash', [ship, '--branch', 'ship/queued'], {
      cwd: join(dir, 'work'),
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        SHIP_REPO: 'OxyHQ/Example',
        SHIP_RETRY_SECONDS: '0',
      },
    });
    const pushed = spawnSync(
      'git',
      ['--git-dir', join(dir, 'remote.git'), 'branch', '--list', 'ship/queued'],
      {
        encoding: 'utf8',
      },
    ).stdout.trim();
    return { status: run.status, stdout: run.stdout, stderr: run.stderr, pushed };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('a pull request already in the queue at this HEAD is waited on, never pushed to', () => {
  const r = runQueued('head');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /#7 is already in the merge queue at this HEAD; nothing to push/);
  assert.equal(r.stdout, '7\n');
  assert.equal(r.pushed, '', 'nothing was pushed');
});

test('a pull request already in the queue at another HEAD stops the run before it pushes', () => {
  const r = runQueued('other');
  assert.equal(r.status, 1, r.stderr);
  assert.match(
    r.stderr,
    /#7 is already in the merge queue with 0123456789[^\n]*nothing was pushed/,
  );
  assert.doesNotMatch(r.stderr, /pushing/);
  assert.equal(r.pushed, '', 'nothing was pushed');
});

#!/usr/bin/env bun
/**
 * Fixture tests for scripts/pre-push.mjs: which pushed refs it looks at and which
 * checks a set of changed files wakes up. Run: bun scripts/test-pre-push.mjs
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHECKS, pushedRefs, runStep, verdict } from './pre-push.mjs';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const ZERO = '0'.repeat(40);

// A branch update is checked; a delete, a tag and an empty push are not.
assert.deepEqual(pushedRefs(`refs/heads/x ${SHA} refs/heads/x ${OTHER}\n`), [
  { localSha: SHA, remoteSha: OTHER },
]);
assert.deepEqual(pushedRefs(`refs/heads/new ${SHA} refs/heads/new ${ZERO}\n`), [
  { localSha: SHA, remoteSha: ZERO },
]);
assert.deepEqual(pushedRefs(`(delete) ${ZERO} refs/heads/gone ${OTHER}\n`), []);
assert.deepEqual(pushedRefs(`refs/heads/x ${ZERO} refs/heads/x ${OTHER}\n`), []);
assert.deepEqual(pushedRefs(`refs/tags/v1 ${SHA} refs/tags/v1 ${ZERO}\n`), []);
assert.deepEqual(pushedRefs(''), []);
// `git push origin HEAD` and `HEAD:refs/heads/x` pass the local ref as `HEAD`.
assert.deepEqual(pushedRefs(`HEAD ${SHA} refs/heads/x ${OTHER}\n`), [
  { localSha: SHA, remoteSha: OTHER },
]);

const woken = (files) => CHECKS.filter((c) => c.when(files)).map((c) => c.name);
const has = (files, fragment) => woken(files).some((n) => n.includes(fragment));

// Only the secret scan runs for a change nothing else cares about.
assert.deepEqual(woken(['docs/README.md']), ['Secret scan']);

assert.ok(has(['packages/core/src/a.ts'], 'Biome'));
assert.ok(!has(['docs/README.md'], 'Biome'));
assert.ok(has(['packages/core/package.json'], 'Lockfile'));
assert.ok(has(['bun.lock'], 'Lockfile'));
assert.ok(!has(['packages/core/src/a.ts'], 'Lockfile'));
assert.ok(has(['packages/api/drizzle/0273_x.sql'], 'Migration journal'));
assert.ok(!has(['packages/api/src/a.ts'], 'Migration'));
assert.ok(has(['AGENTS.md'], 'AGENTS.md'));
assert.ok(has(['packages/api/AGENTS.md'], 'AGENTS.md'));
assert.ok(has(['packages/core/src/a.ts'], 'permission vocabulary'));
assert.ok(!has(['scripts/a.mjs'], 'permission vocabulary'));

// The Biome command is given the files Biome handles, and only those.
const biome = CHECKS.find((c) => c.name.startsWith('Biome'));
const [, args] = biome.command(['a.ts', 'b.md', 'c.json', 'd.png']);
assert.deepEqual(args.slice(-2), ['a.ts', 'c.json']);

// The hook runs every check under the pinned Bun (docs/engineering/pre-push-verify.md#which-bun),
// never the `bun` first on PATH: under a newer global Bun the lockfile check rewrote bun.lock.
const hook = readFileSync(new URL('../.githooks/pre-push', import.meta.url), 'utf8');
assert.match(hook, /packages\/doctor\/src\/pinned-bun\.mjs/);
assert.match(hook, /^exec "\$bin\/bun" /m);
assert.doesNotMatch(hook, /^\s*(exec )?bun /m);

console.log('pre-push: all fixture tests passed');

// How a command ends decides the check: only exit code 0 passes. A tool killed by a signal, a hung one and a non-zero exit fail,
// whatever they printed (in Bloom's hook a rustfmt that hung and was killed once counted as passed).
const ended = (o) => ({
  status: 0,
  signal: null,
  timedOut: false,
  error: null,
  stdout: '',
  stderr: '',
  ...o,
});
assert.equal(verdict(ended({})).outcome, 'ok');
assert.equal(verdict(ended({ status: null, signal: 'SIGKILL' })).outcome, 'fail');
assert.equal(verdict(ended({ status: null, signal: 'SIGTERM', timedOut: true })).outcome, 'fail');
assert.match(
  verdict(ended({ timedOut: true }), { timeoutMs: 5 * 60_000 }).why,
  /timed out after 5 min/,
);
assert.equal(verdict(ended({ status: 1 })).outcome, 'fail');
assert.equal(verdict(ended({ status: 2, stderr: 'x: not found' })).outcome, 'fail');
assert.equal(verdict(ended({ status: 127, stderr: 'sh: 1: x: not found' })).outcome, 'fail');
assert.equal(verdict(ended({ status: null, error: { code: 'ENOENT' } })).outcome, 'skip');

// Real processes: a signal, a hang (stopped with what it started), a pass, a failure, a missing tool.
{
  const killed = await runStep('sh', ['-c', 'kill -KILL $$']);
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(verdict(killed).outcome, 'fail');
  const tmp = mkdtempSync(join(tmpdir(), 'pre-push-test-'));
  try {
    const pidFile = join(tmp, 'grandchild.pid');
    const started = Date.now();
    const hung = await runStep('sh', ['-c', `sleep 300 & echo $! > ${pidFile}; wait`], {
      timeoutMs: 300,
      graceMs: 200,
    });
    assert.ok(Date.now() - started < 10_000, 'a hung check is stopped at its time limit');
    assert.equal(hung.timedOut, true);
    assert.equal(verdict(hung).outcome, 'fail');
    const grandchild = Number(readFileSync(pidFile, 'utf8').trim());
    assert.ok(grandchild > 0);
    // Stopped means gone, or a zombie its parent never reaped (a container's PID 1 may not reap at once); give the kill
    // a moment to land.
    const stopped = () => {
      try {
        process.kill(grandchild, 0);
      } catch {
        return true;
      }
      try {
        return (
          readFileSync(`/proc/${grandchild}/stat`, 'utf8').split(') ')[1]?.startsWith('Z') ?? false
        );
      } catch {
        return true;
      }
    };
    for (let i = 0; i < 30 && !stopped(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(stopped(), 'what the hung check started is stopped too');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  assert.equal(verdict(await runStep('sh', ['-c', 'echo fine'])).outcome, 'ok');
  assert.equal(verdict(await runStep('sh', ['-c', 'exit 3'])).outcome, 'fail');
  assert.equal(verdict(await runStep('no-such-tool-for-pre-push', [])).outcome, 'skip');
  console.log('pre-push: how a check ends (signal, timeout, exit code) fixtures passed');
}

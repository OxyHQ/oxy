#!/usr/bin/env bun
/**
 * Fixture tests for scripts/pre-push.mjs: which pushed refs it looks at and which
 * checks a set of changed files wakes up. Run: bun scripts/test-pre-push.mjs
 */

import assert from 'node:assert/strict';
import { CHECKS, pushedRefs } from './pre-push.mjs';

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

console.log('pre-push: all fixture tests passed');

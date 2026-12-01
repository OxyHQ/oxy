#!/usr/bin/env node

/** Fixtures for decide() in scripts/cancel-superseded-merge-groups.mjs. */

import assert from 'node:assert/strict';
import { decide } from './cancel-superseded-merge-groups.mjs';

const LIVE = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const MAIN = 'c'.repeat(40);
const self = { id: 1, head_sha: LIVE };
const run = (over = {}) => ({
  id: 100,
  event: 'merge_group',
  status: 'queued',
  head_sha: OLD,
  ...over,
});
const onMain = (sha) => sha === MAIN;
const ids = (runs, queueHeads = [LIVE], merged = onMain) =>
  decide({ self, runs, queueHeads, merged });

// a replaced group's run, queued or running: cancel
assert.deepEqual(ids([run()]), [100]);
assert.deepEqual(ids([run({ status: 'in_progress' })]), [100]);
assert.deepEqual(ids([run({ status: 'waiting' })]), [100]);
// a live group's run, this run included: never
assert.deepEqual(ids([run({ head_sha: LIVE })]), []);
assert.deepEqual(ids([run({ id: 1, head_sha: OLD })]), []);
// a group that merged: its leftover runs belong to main
assert.deepEqual(ids([run({ head_sha: MAIN, status: 'in_progress' })]), []);
// completed runs and other events are left alone
assert.deepEqual(ids([run({ status: 'completed' })]), []);
assert.deepEqual(ids([run({ event: 'pull_request' })]), []);
assert.deepEqual(ids([run({ event: 'push' })]), []);
// a queue read that does not contain this run's own commit decides nothing
assert.deepEqual(ids([run()], []), []);
assert.deepEqual(ids([run()], [OLD]), []);
// several entries live: only the replaced one goes
const SECOND = 'd'.repeat(40);
assert.deepEqual(
  ids(
    [
      run({ id: 2, head_sha: SECOND }),
      run({ id: 3, head_sha: OLD }),
      run({ id: 4, head_sha: LIVE }),
    ],
    [LIVE, SECOND],
  ),
  [3],
);
// merged() is asked only about runs that are otherwise cancellable
const asked = [];
decide({
  self,
  runs: [run({ head_sha: LIVE }), run({ id: 5, status: 'completed' }), run({ id: 6 })],
  queueHeads: [LIVE],
  merged: (sha) => {
    asked.push(sha);
    return false;
  },
});
assert.deepEqual(asked, [OLD]);

console.log('cancel-superseded-merge-groups: all fixtures pass');

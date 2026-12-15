import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newer, review } from './bloom-release.mjs';

test('only a newer exact stable compiler version is eligible', () => {
  assert.ok(newer('2.9.9', '2.10.0'));
  assert.equal(newer('2.10.0', '2.9.9'), false);
  assert.equal(newer('2.3.0', '2.3.0'), false);
  for (const bad of ['latest', 'main', '2.4.0-dev', '2.5', '^2.3.0', '2.3.0\nbad'])
    assert.throws(() => newer('2.2.0', bad));
});
const range = {
  '2.4.0': { previous: '2.3.1', changes: [], unclassified: 0 },
  '2.3.1': { previous: '2.3.0', changes: [], unclassified: 0 },
};
test('green CI can merge a complete range of compatible releases', () => {
  assert.deepEqual(review('2.3.0', '2.4.0', { releases: range }), []);
});
test('a gap, a loop, a major or an unclassified release waits for review', () => {
  for (const previous of [null, '2.4.0', '2.4.1', '2.2.0', '2.3.2'])
    assert.ok(
      review('2.3.0', '2.4.0', { releases: { '2.4.0': { ...range['2.4.0'], previous } } }).length,
    );
  assert.ok(review('2.3.0', '3.0.0', { releases: { '3.0.0': range['2.3.1'] } }).length);
  assert.ok(
    review('2.3.0', '2.3.1', { releases: { '2.3.1': { ...range['2.3.1'], unclassified: 1 } } })
      .length,
  );
});
test('an intervening change remains visible with its opt-in or approval', () => {
  const affected = {
    ...range['2.3.1'],
    changes: [
      { body: 'New tabs', optIn: '.tabs()' },
      { body: 'Panel change', approved: 'owner' },
    ],
  };
  const reasons = review('2.3.0', '2.4.0', { releases: { ...range, '2.3.1': affected } });
  assert.equal(reasons.length, 2);
  assert.match(reasons[0], /2\.3\.1 .*New tabs .*\.tabs\(\)/);
  assert.match(reasons[1], /Panel change .*owner/);
});

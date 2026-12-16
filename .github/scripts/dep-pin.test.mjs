import assert from 'node:assert/strict';
import { test } from 'node:test';
import { depPrBody, depTitle } from './dep-pin.mjs';

const a = 'a'.repeat(40);
const b = 'b'.repeat(40);

test('the title names the repository and the new commit', () => {
  assert.equal(depTitle('Allo', b), 'Build with Allo bbbbbbbbbbbb');
});

test('the body links the range and each commit, and says who opened it', () => {
  const body = depPrBody({
    repo: 'Allo',
    from: a,
    to: b,
    commits: [{ sha: b, subject: 'AlloSDK: apiURL is required' }],
  });
  assert.match(body, /OxyHQ\/Allo\/compare\/a{40}\.\.\.b{40}/);
  assert.match(
    body,
    /\[`bbbbbbbbb`\]\(https:\/\/github\.com\/OxyHQ\/Allo\/commit\/b{40}\) AlloSDK: apiURL is required/,
  );
  assert.match(body, /Opened by OxyHQ\/oxy `dep-pin\.yml`\./);
  assert.doesNotMatch(body, /not an ancestor/);
});

test('a pin that is not an ancestor is said, and a long range is cut', () => {
  const commits = Array.from({ length: 205 }, (_, i) => ({ sha: b, subject: `c${i}` }));
  const body = depPrBody({ repo: 'oxy', from: a, to: b, commits, ancestor: false });
  assert.match(body, /not an ancestor/);
  assert.match(body, /… and 5 more/);
});

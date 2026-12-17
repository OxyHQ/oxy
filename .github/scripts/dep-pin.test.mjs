import assert from 'node:assert/strict';
import { test } from 'node:test';
import { depPrBody, depTitle, releaseCarrying, toolchainBeside } from './dep-pin.mjs';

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

// A fake Bloom history: `main` is c1 (release 2.6.0) → c2 (a change, fragment pending) → c3 (release 2.7.0) → c4 (a change).
function bloom({ released = true } = {}) {
  const versions = {
    c1: '2.6.0',
    c2: '2.6.0',
    c3: released ? '2.7.0' : '2.6.0',
    c4: released ? '2.7.0' : '2.6.0',
  };
  const fragments = { c1: [], c2: ['changes/toast.md'], c3: [], c4: ['changes/next.md'] };
  const order = ['c1', 'c2', 'c3', 'c4'];
  return (cmd, ...args) => {
    if (cmd === 'show') return JSON.stringify({ version: versions[args[0].split(':')[0]] });
    if (cmd === 'ls-tree') return ['changes/README.md', ...fragments[args[1]]].join('\n');
    if (cmd === 'rev-list') {
      const from = args.find((a) => a.includes('..')).split('..')[0];
      // Only the commits that touch compiler/package.json: the releases.
      return order
        .slice(order.indexOf(from) + 1)
        .filter((c) => c === 'c3' && released)
        .join('\n');
    }
    throw new Error(`unexpected git ${cmd}`);
  };
}

test('the release carrying a Bloom commit: its own version when nothing waits there, else the next release', () => {
  assert.equal(releaseCarrying(bloom(), 'c1'), '2.6.0');
  assert.equal(releaseCarrying(bloom(), 'c2'), '2.7.0');
  assert.equal(releaseCarrying(bloom(), 'c3'), '2.7.0');
  assert.equal(releaseCarrying(bloom(), 'c4'), null, 'a change no release carries yet');
  assert.equal(releaseCarrying(bloom({ released: false }), 'c2'), null);
});

test("the toolchain is the one beside the app's pins", () => {
  const has = (f) => f === 'app/packages/frontend/toolchain/package.json';
  assert.equal(
    toolchainBeside('app/packages/frontend/pins/Allo.pin', has),
    'app/packages/frontend/toolchain',
  );
  assert.equal(toolchainBeside('app/packages/native/pins/oxy.pin', has), null);
});

const assert = require('node:assert/strict');
const test = require('node:test');
const packageJson = require('../package.json');

// Oxy apps always run the latest Bloom, so the last alternative of its peer must
// be open-ended: a cap would make every new major a peer conflict until this
// package republished. Services skips the 17.x line, which omitted Expo plugins.
const lastAlternative = (range) => range.split('||').pop().trim();

test('the Bloom peer keeps a floor and has no cap above it', () => {
  assert.match(lastAlternative(packageJson.peerDependencies['@oxy.so/bloom']), /^>=\d+\.\d+\.\d+$/);
});

test('the Services peer skips 17.x and accepts the Expo plugins restored in 18.x', () => {
  assert.equal(packageJson.peerDependencies['@oxy.so/services'], '>=13.4.0 <17.0.0 || ^18.0.0');
  for (const plugin of ['withOxySharedPermissions', 'withOxyReleaseSigning']) {
    assert.ok(require.resolve(`@oxy.so/services/plugins/${plugin}`));
  }
});

const assert = require('node:assert/strict');
const test = require('node:test');
const packageJson = require('../package.json');

// Oxy apps always run the latest Bloom, so the last alternative of its peer must
// be open-ended: a cap would make every new major a peer conflict until this
// package republished. Services is the exception: 17.0.0 is the Bloom package
// alone, without the plugins this preset applies, so its peer stops below 17.
const lastAlternative = (range) => range.split('||').pop().trim();

test('the Bloom peer keeps a floor and has no cap above it', () => {
  assert.match(lastAlternative(packageJson.peerDependencies['@oxy.so/bloom']), /^>=\d+\.\d+\.\d+$/);
});

test('the Services peer stops below 17, the first release without its Expo plugins', () => {
  assert.match(
    lastAlternative(packageJson.peerDependencies['@oxy.so/services']),
    /^>=\d+\.\d+\.\d+ <17\.0\.0$/,
  );
});

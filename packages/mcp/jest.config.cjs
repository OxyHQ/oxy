const core = require('../core/jest.config.cjs');
const {
  NOBLE_ESM_PACKAGES,
  esmOnlyTransform,
  esmOnlyTransformIgnorePattern,
} = require('../../scripts/jest-esm-only.cjs');

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts'],
  transform: esmOnlyTransform(NOBLE_ESM_PACKAGES),
  transformIgnorePatterns: [esmOnlyTransformIgnorePattern(NOBLE_ESM_PACKAGES)],
  // Composition tests exercise the declared core dev dependency from source,
  // just as core's own suites do; CI must not rely on a previous local build.
  moduleNameMapper: {
    // Core's Bloom lane (`src/bloom/`, `bloomc --lib --emit ts`) imports its TS files with `.js`
    // specifiers, as NodeNext does; loaded from core's SOURCE here, they resolve to the `.ts`.
    '^(\\.{1,2}/.*)\\.js$': '$1',
    ...Object.fromEntries(
      Object.entries(core.moduleNameMapper).map(([pattern, target]) => [
        pattern,
        target.replaceAll('<rootDir>', '<rootDir>/../core'),
      ]),
    ),
    '^@oxy\\.so/core/server$': '<rootDir>/../core/src/server/index.ts',
  },
};

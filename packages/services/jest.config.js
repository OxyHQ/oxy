const {
  NOBLE_ESM_PACKAGES,
  esmOnlyTransform,
  esmOnlyTransformIgnorePattern,
} = require('../../scripts/jest-esm-only.cjs');

module.exports = {
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  testEnvironment: 'jsdom',
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
  transform: {
    '^.+\\.(ts|tsx)$': [
      'ts-jest',
      {
        diagnostics: false,
        tsconfig: {
          jsx: 'react-jsx',
          module: 'commonjs',
          moduleResolution: 'bundler',
          esModuleInterop: true,
          allowSyntheticDefaultImports: true,
          strict: true,
          skipLibCheck: true,
          resolveJsonModule: true,
          isolatedModules: true,
          target: 'es2020',
          lib: ['es2020', 'dom'],
        },
      },
    ],
    ...esmOnlyTransform(NOBLE_ESM_PACKAGES),
  },
  transformIgnorePatterns: [esmOnlyTransformIgnorePattern(NOBLE_ESM_PACKAGES)],
  testMatch: [
    '<rootDir>/__tests__/**/*.(test|spec).(ts|tsx|js)',
    '<rootDir>/src/**/__tests__/**/*.(test|spec).(ts|tsx|js)',
    '<rootDir>/src/**/*.(test|spec).(ts|tsx|js)',
  ],
  coverageDirectory: 'coverage',
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    '!src/**/*.d.ts',
    '!src/**/*.stories.{ts,tsx}',
    '!src/**/*.test.{ts,tsx}',
    '!src/**/__tests__/**',
  ],
  moduleNameMapper: {
    // Core's Bloom lane (`src/bloom/`, `bloomc --lib --emit ts`) imports its TS files with `.js`
    // specifiers, as NodeNext does; loaded from core's SOURCE here, they resolve to the `.ts`.
    '^(\\.{1,2}/.*)\\.js$': '$1',
    '^@oxy.so/bloom/color-presets$': require.resolve('@oxy.so/bloom/color-presets'),
    '^@expo/vector-icons/createIconSet$': '<rootDir>/__tests__/__mocks__/expo-create-icon-set.tsx',
    '\\.(ttf|jpg)$': '<rootDir>/__tests__/__mocks__/static-asset.ts',
    // Resolve workspace deps from TypeScript SOURCE so services tests do not
    // depend on packages being built first (mirrors packages/node/jest.config.cjs).
    '^@oxy.so/contracts$': '<rootDir>/../contracts/src/index.ts',
    '^@oxy.so/contracts/client$': '<rootDir>/../contracts/src/client/index.ts',
    '^@oxy.so/protocol$': '<rootDir>/../protocol/src/index.ts',
    '^@oxy.so/protocol/random$': '<rootDir>/../protocol/src/random.ts',
    '^@oxy.so/protocol/sign$': '<rootDir>/../protocol/src/sign.ts',
    '^@oxy.so/core/server$': '<rootDir>/../core/src/server/index.ts',
    '^@oxy.so/core$': '<rootDir>/../core/src/index.ts',
    '^@oxy.so/core/host$': '<rootDir>/../core/src/host/index.ts',
    '^@oxy.so/core/session$': '<rootDir>/../core/src/session/index.ts',
    '^@oxy.so/core/crypto$': '<rootDir>/../core/src/crypto/index.ts',
    '^@/(.*)$': '<rootDir>/src/$1',
    '^react-native$': '<rootDir>/__tests__/__mocks__/react-native.ts',
    '^expo-modules-core$': '<rootDir>/__tests__/__mocks__/expo-modules-core.ts',
    '^react-native-reanimated$': '<rootDir>/__tests__/__mocks__/reanimated.ts',
    '^react-native-svg$': '<rootDir>/__tests__/__mocks__/react-native-svg.ts',
    '^@oxy.so/bloom/package\\.json$': '<rootDir>/../../node_modules/@oxy.so/bloom/package.json',
    '^@oxy.so/bloom$': '<rootDir>/__tests__/__mocks__/bloom.ts',
    '^@oxy.so/bloom/(.*)$': '<rootDir>/__tests__/__mocks__/bloom.ts',
    '^@expo/vector-icons(/.*)?$': '<rootDir>/__tests__/__mocks__/expo-vector-icons.tsx',
  },
  testTimeout: 10000,
};

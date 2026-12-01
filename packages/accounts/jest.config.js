const {
  NOBLE_ESM_PACKAGES,
  esmOnlyTransform,
  esmOnlyTransformIgnorePattern,
} = require('../../scripts/jest-esm-only.cjs');

/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'jsdom',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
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
  testMatch: ['<rootDir>/__tests__/**/*.(test|spec).(ts|tsx)'],
  moduleNameMapper: {
    // Core's Bloom lane (`src/bloom/`, `bloomc --lib --emit ts`) imports its TS files with `.js`
    // specifiers, as NodeNext does; loaded from core's SOURCE here, they resolve to the `.ts`.
    '^(\\.{1,2}/.*)\\.js$': '$1',
    '^@/(.*)$': '<rootDir>/$1',
    '^@oxy.so/core$': '<rootDir>/../core/src/index.ts',
    '^@oxy.so/core/(session|crypto|civic|inference|server)$': '<rootDir>/../core/src/$1/index.ts',
    '^@oxy.so/protocol$': '<rootDir>/../protocol/src/index.ts',
    '^@oxy.so/protocol/random$': '<rootDir>/../protocol/src/random.ts',
    '^@oxy.so/protocol/sign$': '<rootDir>/../protocol/src/sign.ts',
    '^@oxy.so/contracts$': '<rootDir>/../contracts/src/index.ts',
    '^@oxy.so/contracts/client$': '<rootDir>/../contracts/src/client/index.ts',
    // Mock heavy native modules with lightweight stubs.
    '^react-native$': '<rootDir>/__mocks__/react-native.ts',
    '^@react-native-async-storage/async-storage$': '<rootDir>/__mocks__/async-storage.ts',
    '^@oxy.so/services$': '<rootDir>/__mocks__/oxy-services.ts',
    '^@oxy.so/bloom/theme$': '<rootDir>/__mocks__/bloom-theme.ts',
    '^expo-router$': '<rootDir>/__mocks__/expo-router.tsx',
    '^expo-secure-store$': '<rootDir>/__mocks__/expo-secure-store.ts',
    '^@expo/vector-icons(/.*)?$': '<rootDir>/__mocks__/expo-vector-icons.tsx',
  },
  testTimeout: 10000,
};

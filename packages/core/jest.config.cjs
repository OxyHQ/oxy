// TSPROBE-BEGIN (temporary diagnostic, removed in the next commit)
(() => {
  try {
    const fs = require('fs');
    const path = require('path');
    const real = (p) => { try { return fs.realpathSync(p); } catch { return 'MISSING'; } };
    const ver = (d) => { try { return JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')).name + '@' + JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')).version; } catch { return 'n/a'; } };
    const tj = require.resolve('ts-jest');
    const storeNm = tj.slice(0, tj.lastIndexOf(path.sep + 'ts-jest' + path.sep));
    const own = path.join(storeNm, 'typescript');
    const fallback = path.join(storeNm, '..', '..', 'node_modules', 'typescript');
    const rootTs = (() => { try { return path.dirname(require.resolve('typescript/package.json')); } catch (e) { return 'ERR ' + e.message; } })();
    console.log('TSPROBE ts-jest=' + tj);
    console.log('TSPROBE store-own typescript -> ' + real(own) + ' [' + ver(real(own)) + ']');
    console.log('TSPROBE fallback typescript -> ' + real(fallback) + ' [' + ver(real(fallback)) + ']');
    console.log('TSPROBE config-dir typescript -> ' + rootTs + ' [' + ver(rootTs) + ']');
    const load = (d) => { try { const m = require(d); return 'version=' + m.version + ' ModuleKind=' + (typeof m.ModuleKind) + ' keys=' + Object.keys(m).length; } catch (e) { return 'load error: ' + e.message; } };
    console.log('TSPROBE load fallback: ' + load(real(fallback)));
    console.log('TSPROBE load config-dir: ' + load(rootTs));
    console.log('TSPROBE cwd=' + process.cwd());
    console.log('TSPROBE store deps: ' + fs.readdirSync(storeNm).slice(0, 40).join(','));
  } catch (e) {
    console.log('TSPROBE failed: ' + e.message);
  }
})();
// TSPROBE-END
const {
  NOBLE_ESM_PACKAGES,
  esmOnlyTransform,
  esmOnlyTransformIgnorePattern,
} = require('../../scripts/jest-esm-only.cjs');

/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  moduleFileExtensions: ['ts', 'tsx', 'js', 'json'],
  moduleNameMapper: {
    '^#workload-identity$': '<rootDir>/src/server/workloadIdentity.ts',
    '^(\\.{1,2}/.*)\\.js$': '$1',
    // Resolve workspace deps from TypeScript SOURCE so core tests do not depend
    // on packages being built first (mirrors packages/api/jest.config.js).
    '^@oxy.so/contracts$': '<rootDir>/../contracts/src/index.ts',
    '^@oxy.so/contracts/client$': '<rootDir>/../contracts/src/client/index.ts',
    // Resolve @oxy.so/protocol from its TypeScript SOURCE so core tests do not
    // depend on the protocol package being built first, and so the
    // `jest.mock('@oxy.so/protocol', () => ({ ...jest.requireActual(...) }))`
    // overrides in the KeyManager suites resolve deterministically.
    '^@oxy.so/protocol$': '<rootDir>/../protocol/src/index.ts',
    '^@oxy.so/protocol/random$': '<rootDir>/../protocol/src/random.ts',
    '^@oxy.so/protocol/secp256k1$': '<rootDir>/../protocol/src/secp256k1.ts',
    '^@oxy.so/protocol/sign$': '<rootDir>/../protocol/src/sign.ts',
    '^@oxy.so/telemetry$': '<rootDir>/../telemetry/src/index.ts',
    '^@oxy.so/telemetry/collector$': '<rootDir>/../telemetry/src/collector.ts',
    '^@oxy.so/telemetry/socket$': '<rootDir>/../telemetry/src/socket.ts',
    '^@oxy.so/telemetry/browser$': '<rootDir>/../telemetry/src/browser.ts',
    // Jest on the Bun runtime only (Node — and so CI — is untouched): Express's
    // `depd` cannot read JavaScriptCore call sites and throws on require.
    ...(process.versions.bun ? { '^depd$': '<rootDir>/jest/depd-bun-stub.cjs' } : {}),
  },
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        diagnostics: false,
        tsconfig: {
          module: 'commonjs',
          moduleResolution: 'bundler',
          esModuleInterop: true,
          allowSyntheticDefaultImports: true,
          target: 'es2020',
          lib: ['es2020', 'dom'],
          skipLibCheck: true,
          isolatedModules: true,
        },
      },
    ],
    ...esmOnlyTransform(NOBLE_ESM_PACKAGES),
  },
  transformIgnorePatterns: [esmOnlyTransformIgnorePattern(NOBLE_ESM_PACKAGES)],
  testMatch: ['<rootDir>/src/**/__tests__/**/*.test.ts'],
  testTimeout: 10000,
};

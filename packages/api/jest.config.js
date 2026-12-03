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
const { computeMaxWorkers } = require('./jest.workerCount.cjs');
const { NOBLE_ESM_PACKAGES } = require('../../scripts/jest-esm-only.cjs');

// Keep this value shared with global setup: every Jest worker owns one isolated
// Postgres database. `jest.workerCount.cjs` documents the measured stability
// limit and is the only place where it may be changed.
const MAX_WORKERS = computeMaxWorkers();

/** jsdom's ESM-only dependency closure (found by loading it under Jest), lowered to CommonJS below. */
const JSDOM_ESM_PACKAGES = [
  '@exodus/bytes',
  'parse5',
  'entities',
  '@asamuzakjp/css-color',
  '@asamuzakjp/generational-cache',
  '@asamuzakjp/dom-selector',
  '@csstools/css-tokenizer',
  '@csstools/css-calc',
  '@csstools/css-parser-algorithms',
  '@csstools/css-color-parser',
  '@csstools/color-helpers',
  // jsdom 31: language-tag parsing for CSS `:lang()` (all pure ESM).
  'bcp-47',
  'bcp-47-match',
  'is-alphabetical',
  'is-alphanumerical',
  'is-decimal',
  // jsdom 31: streaming HTML parser entry (pure ESM, depends on parse5 above).
  'parse5-parser-stream',
];

/** The ESM-only packages the API's own code loads: `uuid` and the App Attest ASN.1 stack. */
const API_ESM_PACKAGES = [
  'uuid',
  'asn1js',
  '@peculiar/asn1-schema',
  '@peculiar/asn1-x509',
  '@peculiar/utils',
];

/** Every ESM-only package node_modules holds that the suites load, lowered to CommonJS below. */
const ESM_ONLY_PACKAGES = [...JSDOM_ESM_PACKAGES, ...NOBLE_ESM_PACKAGES, ...API_ESM_PACKAGES];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = {
  maxWorkers: MAX_WORKERS,
  preset: 'ts-jest',
  testEnvironment: 'node',
  // Provisions one throwaway, fully-migrated Postgres database per worker, then
  // drops them all. A reachable Postgres is a hard prerequisite of this suite —
  // see jest.globalSetup.ts and jest.setupWorkerDatabase.cjs.
  globalSetup: '<rootDir>/jest.globalSetup.ts',
  globalTeardown: '<rootDir>/jest.globalTeardown.ts',
  setupFiles: ['<rootDir>/jest.setupWorkerDatabase.cjs'],
  setupFilesAfterEnv: ['<rootDir>/jest.setup.cjs'],
  moduleFileExtensions: ['ts', 'js', 'mjs', 'json'],
  moduleNameMapper: {
    // Same rationale as @oxy.so/contracts and @oxy.so/protocol below: resolve
    // from SOURCE so the api-test job needs no prior build of this package.
    // Without it, `locationQueryService` fails to load with
    // `Cannot find module '@oxy.so/utils/sql'` and takes every test that
    // transitively imports a route with it — which is how seven `/v1 mount
    // order` assertions went red for a reason that had nothing to do with
    // mount order. The package is dependency-free, so its source needs nothing
    // from node_modules.
    '^@oxy.so/utils$': '<rootDir>/../utils/src/index.ts',
    // Every subpath, by its file name: one line per subpath went stale the
    // first time a subpath was added (`./image`) and failed every suite that
    // reached `variantService`.
    '^@oxy.so/utils/([a-z-]+)$': '<rootDir>/../utils/src/$1.ts',
    '^@oxy.so/telemetry$': '<rootDir>/../telemetry/src/index.ts',
    '^@oxy.so/telemetry/collector$': '<rootDir>/../telemetry/src/collector.ts',
    '^@oxy.so/telemetry/socket$': '<rootDir>/../telemetry/src/socket.ts',
    '^@oxy.so/telemetry/server$': '<rootDir>/../telemetry/src/server.ts',
    // Resolve @oxy.so/contracts from its TypeScript SOURCE so api tests do not
    // depend on the contracts package being built first (its dist is absent in
    // the CI `api-test` job). ts-jest transforms the source via the transform
    // regex below; the contracts source only imports `zod`, which resolves
    // normally from node_modules.
    '^@oxy.so/contracts$': '<rootDir>/../contracts/src/index.ts',
    '^@oxy.so/contracts/client$': '<rootDir>/../contracts/src/client/index.ts',
    // The protocol node subpath (NodeClient, used by nodeSync.service) — resolve
    // from source like the protocol root so the api-test job needs no prior build.
    '^@oxy.so/protocol/node$': '<rootDir>/../protocol/src/node/index.ts',
    // Same rationale for @oxy.so/protocol (canonicalize / signedRecordSigningInput /
    // computeRecordId, imported by the signed-record + civic + node-sync services):
    // resolve from source so the api-test job needs no prior protocol build.
    '^@oxy.so/protocol$': '<rootDir>/../protocol/src/index.ts',
    '^@oxy.so/protocol/random$': '<rootDir>/../protocol/src/random.ts',
    '^@oxy.so/protocol/secp256k1$': '<rootDir>/../protocol/src/secp256k1.ts',
    '^@oxy.so/protocol/sign$': '<rootDir>/../protocol/src/sign.ts',
    // Same rationale for @oxy.so/core (getNormalizedUserHandle in did.service.ts,
    // User model, etc.) and @oxy.so/core/server (safeFetch/SsrfRejection): resolve
    // from source so api tests do not depend on a prior core build.
    '^@oxy.so/core/server/aws$': '<rootDir>/../core/src/aws/index.ts',
    '^@oxy.so/core/server$': '<rootDir>/../core/src/server/index.ts',
    '^@oxy.so/core/session$': '<rootDir>/../core/src/session/index.ts',
    '^@oxy.so/core$': '<rootDir>/../core/src/index.ts',
    '^@oxy.so/federation$': '<rootDir>/../federation/src/index.ts',
    '^@oxy.so/federation/node$': '<rootDir>/../federation/src/node/index.ts',
    // @oxy.so/db is mapped to source for the same consistency reason — the
    // schema gates and every schema module reach it, and a failure should
    // point at the source under review rather than a build artefact.
    //
    // It is NOT, however, the same guarantee: unlike the four above, these
    // entries do not make the suite runnable without a build. `jest.globalSetup.ts`
    // provisions each worker's database by SPAWNING `bun run db:migrate`, a
    // separate process no `moduleNameMapper` reaches, and `src/db/migrate.ts`
    // imports `@oxy.so/db/migrate` — which resolves into `dist/`. So `ci.yml`'s
    // api-test job builds the package explicitly; see the comment on that step.
    // Do not delete the build believing this covers it.
    '^@oxy.so/db$': '<rootDir>/../db/src/index.ts',
    '^@oxy.so/db/migrate$': '<rootDir>/../db/src/migrate/index.ts',
    '^@oxy.so/db/expiry$': '<rootDir>/../db/src/expiry.ts',
    '^@oxy.so/db/testing$': '<rootDir>/../db/src/testing.ts',
    '^@oxy.so/db/assert$': '<rootDir>/../db/src/assert/index.ts',
    // NodeNext source uses `.js` extensions on relative imports of TS files
    // (e.g. `import { Topic } from '../models/Topic.js'`). ts-jest resolves
    // these inside source, but jest's own resolver (used by `jest.mock(...)`
    // string paths) does not strip the extension. Map relative `.js` imports
    // back to their extensionless form so both source loads and `jest.mock`
    // calls resolve to the `.ts` file.
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        // OFF, not `{ ignoreCodes: [...] }`. The two are not "the same setting
        // with a filter": `false` disables type-checking in the transform
        // entirely, while ANY object turns the full check ON and merely excludes
        // the listed codes. Narrowing it to silence the TS151002 config warning
        // therefore enabled type-checking across a suite that has never had it,
        // and 165 of 295 suites stopped running — TS2550 `Property 'cause' does
        // not exist on type 'Error'` (a `lib` question), TS2307 for
        // `@oxy.so/federation` (whose `dist` this job does not build), TS2339,
        // TS7006. None of them is a test failure; the suites never execute.
        //
        // `tsc --noEmit` is where this package's types are gated. Turning the
        // check on here as well is a defensible goal, but it is a real project —
        // those 165 suites have to be fixed first — not a side effect of quieting
        // a warning. The TS151002 line is noise on stderr and costs nothing.
        diagnostics: false,
        // TRANSPILE per file (`isolatedModules`) instead of standing up a
        // TypeScript LanguageService over the whole program. With `diagnostics`
        // off the LanguageService computed types nobody read, and it was the
        // single largest fixed cost of every CI shard: the first test file of
        // each shard spent ~70s (measured 46-95s on four runs, 2026-09-28/29)
        // compiling the import graph before a test ran, and the cost recurred
        // for every newly-imported module after that.
        //
        // The emitted code is the same. Measured on 1,198 files — packages/api
        // src and tests plus the contracts, core, db, federation, protocol,
        // utils and telemetry sources the mapper points at — every file's output
        // was byte-identical between the two modes (source maps aside). On one
        // workstation, 400 of the API's own files took 17.1s through the
        // LanguageService and 1.9s transpiled. `module: commonjs` is what makes it identical: under this
        // package's NodeNext the transpiler would keep a native `import()` (e.g.
        // routes/authLinking.ts), which Jest's CJS runtime cannot execute without
        // --experimental-vm-modules; the LanguageService path already lowered it
        // to `require`. `moduleResolution` has to follow `module` or TypeScript
        // rejects the pair; a single-file transpile resolves nothing either way.
        // This also silences the TS151002 warning every worker printed.
        tsconfig: { isolatedModules: true, module: 'commonjs', moduleResolution: 'bundler' },
      },
    ],
    // `@kaana.ai/contracts` (Kaana ADR 0002) is published ESM-only. Jest's CJS
    // runtime cannot load its `dist/*.js`, so they are lowered to CommonJS by
    // the same per-file transpile as the API's own sources.
    '^.+/@kaana\\.ai/contracts/dist/.+\\.js$': [
      'ts-jest',
      {
        diagnostics: false,
        tsconfig: {
          isolatedModules: true,
          module: 'commonjs',
          moduleResolution: 'bundler',
          allowJs: true,
        },
      },
    ],
    // jsdom (the DOM DOMPurify sanitizes SVG uploads in, `utils/svgSanitizer.ts`)
    // and its dependencies, `@noble/*` under core and protocol, and the API's
    // own packages above are published ESM-only; under bun, as the API runs,
    // `require` loads them natively, but Jest's CJS runtime cannot, so their
    // module syntax, and only that, is lowered to CommonJS. Babel, not ts-jest:
    // ts-jest keeps ONE compiler configuration per Jest project, whichever entry
    // creates it, so these files compiled at this package's ES6 target, whose
    // class-field rewrite reads `this` before `super()` in jsdom 30's CSS parser
    // (@csstools).
    [`^.+/node_modules/(${ESM_ONLY_PACKAGES.map(escapeRegExp).join('|')})/.+\\.m?js$`]: [
      'babel-jest',
      {
        babelrc: false,
        configFile: false,
        plugins: [
          '@babel/plugin-transform-export-namespace-from',
          '@babel/plugin-transform-modules-commonjs',
        ],
      },
    ],
  },
  // node_modules stays untransformed except @kaana.ai and the ESM-only packages
  // above, whose builds need the transforms above (bun's isolated linker
  // nests a package `@scope/name@x` under `node_modules/.bun/@scope+name@x/`).
  transformIgnorePatterns: [
    `/node_modules/(?!\\.bun/@kaana\\.ai\\+|@kaana\\.ai/|\\.bun/(${ESM_ONLY_PACKAGES.map((name) =>
      escapeRegExp(name.replace('/', '+')),
    ).join('|')})@|(${ESM_ONLY_PACKAGES.map(escapeRegExp).join('|')})/)`,
  ],
  // Balances `--shard=i/N` by measured duration; changes which runner runs a
  // file, never whether it runs. See jest.shardSequencer.cjs.
  testSequencer: '<rootDir>/jest.shardSequencer.cjs',
  testMatch: ['**/__tests__/**/*.ts', '**/*.test.ts'],
  coverageDirectory: 'coverage',
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/**/*.test.ts',
    '!src/**/__tests__/**',
  ],
  testTimeout: 10000,
};

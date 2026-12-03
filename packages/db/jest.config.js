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
/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/__tests__/**/*.test.ts'],
  // ts-jest resolves its own compiler options by reading the nearest
  // tsconfig.json (this package's, shared with the tsc build configs) and
  // layering this `tsconfig` override on top. tsconfig.json sets
  // `isolatedModules: true` so the tsc build configs stay safe for
  // single-file bundler transpilation downstream; ts-jest reads that same
  // flag as an instruction to skip creating a TypeScript LanguageService and
  // fall back to per-file `transpileModule` with zero type diagnostics, which
  // silently dropped type-checking for every file Jest transforms, tests
  // included. Overriding it back to `false` here (and only here) restores
  // the LanguageService — and with it real diagnostics on test files — without
  // touching the tsconfig.json the tsc builds depend on. `types` adds Jest's
  // globals, which the build configs (node only) do not load.
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: { isolatedModules: false, types: ['node', 'jest'] } }],
  },
};

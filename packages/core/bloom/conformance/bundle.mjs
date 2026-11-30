// Bundles harness.ts with every `.bloom` module compiled by a Bloom checkout's compiler addon
// (BLOOM=<checkout>): the TypeScript backend's run of the conformance program. esbuild comes from
// BLOOM_NODE_MODULES (default: the checkout's node_modules).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, '..');
const bloom = process.env.BLOOM;
const modules = process.env.BLOOM_NODE_MODULES ?? join(bloom, 'node_modules');
const { build } = createRequire(join(modules, 'noop.js'))('esbuild');
const compiler = createRequire(join(bloom, 'package.json'))(
  join(bloom, 'packages/bloom-language-compiler/js/compile.js'),
);
await build({
  entryPoints: [join(here, 'harness.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: process.argv[2],
  resolveExtensions: ['.web.ts', '.ts', '.js'],
  nodePaths: [modules],
  logLevel: 'error',
  plugins: [
    {
      name: 'bloom',
      setup(b) {
        // The std runtime still imports React for Localization's hook (bloomc G1); this program
        // never reaches it.
        b.onResolve({ filter: /^react(-native)?$/ }, (a) => ({ path: a.path, namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents:
            'const no = () => { throw new Error("no React here"); }; export const useSyncExternalStore = no, Platform = { OS: "web" }, TurboModuleRegistry = { get: no };',
          loader: 'js',
        }));
        b.onLoad({ filter: /\.bloom$/ }, (a) => ({
          contents: compiler.compileBloomModule(readFileSync(a.path, 'utf8'), a.path, { root: pkg })
            .code,
          loader: 'ts',
          resolveDir: dirname(a.path),
        }));
      },
    },
  ],
});

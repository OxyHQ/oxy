/**
 * Post-build: `@oxy.so/contracts/client` becomes ONE module in each format.
 *
 * tsc emits the client entry as a barrel of ~35 modules. A bundler that turns
 * ES modules into CommonJS (Metro, for every Expo app on web and native)
 * compiles each `export { x } from './y'` into a property getter, and every
 * call to an imported function into `(0, _y.x)(...)`, so the barrel's glue
 * weighed as much as the checks: 86 KB of Mention's web startup was this
 * entry. Bundled flat, the modules share one scope and call each other
 * directly. Nothing else changes: the same exports, the same code, the same
 * `exports` map; the per-module files stay for the root entry, which imports
 * some of them.
 *
 * Run with bun after tsc (`bun run build`): it reads the source barrel itself
 * to check that both flat files export exactly what it does.
 */
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const entry = `${root}src/client/index.ts`;
const outputs = {
  esm: `${root}dist/esm/client/index.js`,
  cjs: `${root}dist/cjs/client/index.js`,
};

const banner =
  '// @oxy.so/contracts/client, bundled into one module (scripts/bundle-client-entry.mjs).';
for (const [format, outfile] of Object.entries(outputs)) {
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format,
    platform: 'neutral',
    // No syntax lowering: the same language level tsc emitted.
    target: 'esnext',
    // Bundling turns `class X` into `var X = class _X`; this keeps every `.name` as it was.
    keepNames: true,
    banner: { js: banner },
    legalComments: 'none',
    logLevel: 'warning',
  });
}

// The flat files export exactly what the source barrel does, value for value.
const source = await import(entry);
const flat = {
  esm: await import(`${pathToFileURL(outputs.esm).href}?flat`),
  cjs: createRequire(import.meta.url)(outputs.cjs),
};
const expected = Object.keys(source).sort();
for (const [format, module] of Object.entries(flat)) {
  const names = Object.keys(module)
    .filter((name) => name !== '__esModule' && name !== 'default')
    .sort();
  if (JSON.stringify(names) !== JSON.stringify(expected))
    throw new Error(`client ${format}: exports differ from src/client/index.ts`);
  for (const name of expected) {
    const a = source[name];
    const b = module[name];
    const same =
      typeof a === 'function'
        ? typeof b === 'function' && a.name === b.name && a.length === b.length
        : Bun.deepEquals(a, b, true);
    if (!same) throw new Error(`client ${format}: ${name} differs from the source`);
  }
}
if (/\brequire\(/.test(await Bun.file(outputs.esm).text()))
  throw new Error('client esm: a require() in the ESM build');
console.log(`client entry bundled flat: ${expected.length} exports, esm and cjs`);

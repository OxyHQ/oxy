/**
 * `loadAccountSettings` (from `ui/client`) must load the settings body through the screen
 * registry's own chunk: the same `import('./screenComponents')` that `loadScreens()` makes.
 * A different specifier, or a static import, would make a second async chunk share the
 * settings, and the bundler would hoist them into the app's boot (Mention's web boot, 12-02).
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const NAV = resolve(__dirname, '../../src/ui/navigation');
// Code only: a doc comment may name the specifier too.
const read = (file: string) =>
  readFileSync(join(NAV, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
const dynamicSpecifiers = (source: string) =>
  [...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map((match) => match[1]);
const staticRuntimeImports = (source: string) =>
  [...source.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s+['"]([^'"]+)['"]/gm)].map(
    (match) => match[1],
  );

describe('loadAccountSettings', () => {
  const loader = read('loadAccountSettings.ts');

  it('uses the registry chunk loadScreens() loads', () => {
    expect(dynamicSpecifiers(read('routes.ts'))).toContain('./screenComponents');
    expect(dynamicSpecifiers(loader)).toEqual(['./screenComponents']);
  });

  it('imports nothing at runtime outside that chunk', () => {
    expect(staticRuntimeImports(loader)).toEqual([]);
  });

  it('finds AccountSettings re-exported by the chunk', () => {
    expect(read('screenComponents.ts')).toMatch(
      /export \{ AccountSettings \} from '\.\.\/components\/accountSettings\/AccountSettings';/,
    );
  });
});

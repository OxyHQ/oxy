/**
 * An app that installs `@oxy.so/core` gets ONE `@noble/hashes`.
 *
 * ## The failure this exists for, which happened
 *
 * `@noble/curves` and `@scure/bip39` each pin `@noble/hashes` to one exact version. Core declared
 * `@noble/hashes ^2.5.0`, `@noble/curves ^2.5.0` and `@scure/bip39 ^2.4.0`, and those ranges do not
 * resolve to one family: Homiio's lockfile took curves 2.5.1 (hashes 2.5.1) beside bip39 2.4.0
 * (hashes 2.4.0), so its web export bundled `@noble/hashes` twice, about 8 KB gzip (Homiio #882,
 * 2026-12-18). A root override in the app cannot fix it, because Bun's overrides are global and
 * also move the other packages that use `@noble/hashes` 1.x.
 *
 * So core pins the three exactly, from one release family, and this test fails when a bump moves
 * one without the others: the `@noble/hashes` version that the installed `@noble/curves` and
 * `@scure/bip39` declare must be the version core pins.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

const packageRoot = path.resolve(__dirname, '../..');
const repoRoot = path.resolve(packageRoot, '../..');

type Manifest = {
  version: string;
  dependencies?: Record<string, string>;
  catalog?: Record<string, string>;
  workspaces?: { catalog?: Record<string, string> };
};

const readManifest = (file: string): Manifest => JSON.parse(readFileSync(file, 'utf8')) as Manifest;

const core = readManifest(path.join(packageRoot, 'package.json'));
const root = readManifest(path.join(repoRoot, 'package.json'));
const catalog = { ...(root.catalog ?? {}), ...(root.workspaces?.catalog ?? {}) };

/** The spec core declares for `name`, read through the root catalog when it says `catalog:`. */
function declared(name: string): string {
  const spec = core.dependencies?.[name];
  if (spec === undefined) throw new Error(`core does not depend on ${name}`);
  return spec === 'catalog:' ? (catalog[name] ?? spec) : spec;
}

/** The manifest of `name` as core resolves it (Bun's isolated install links it under core's own node_modules). */
function installed(name: string): Manifest {
  return readManifest(path.join(packageRoot, 'node_modules', name, 'package.json'));
}

const EXACT = /^\d+\.\d+\.\d+$/;

describe('one @noble/hashes for every app that installs core', () => {
  it.each(['@noble/hashes', '@noble/curves', '@scure/bip39'])('core pins %s exactly', (name) => {
    expect(declared(name)).toMatch(EXACT);
  });

  it.each(['@noble/curves', '@scure/bip39'])(
    'the installed %s depends on the @noble/hashes core pins',
    (name) => {
      expect(installed(name).version).toBe(declared(name));
      expect(installed(name).dependencies?.['@noble/hashes']).toBe(declared('@noble/hashes'));
    },
  );
});

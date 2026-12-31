import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./oxy-autobump.mjs', import.meta.url));
const doctor = fileURLToPath(new URL('../../packages/doctor/src/checks.mjs', import.meta.url));

// A registry the script asks through `npm view`: `latest` is each package's
// newest release, `versions` every release it has.
const REGISTRY = {
  '@oxy.so/services': {
    latest: '17.4.1',
    versions: ['15.3.0', '15.4.0', '16.0.0', '16.1.0', '17.0.0', '17.4.1'],
  },
  '@oxy.so/core': { latest: '8.0.0', versions: ['7.95.0', '8.0.0'] },
};

// Runs the script in a throwaway repository whose package.json holds `deps`,
// with a fake `npm` first on PATH, and returns the manifest it left.
function bump(deps) {
  const dir = mkdtempSync(join(tmpdir(), 'oxy-autobump-'));
  const bin = join(dir, '.bin');
  mkdirSync(bin);
  const npm = join(bin, 'npm');
  writeFileSync(
    npm,
    `#!/usr/bin/env node
const registry = ${JSON.stringify(REGISTRY)};
const [, spec, field, json] = process.argv.slice(2);
const at = spec.indexOf('@', 1);
const name = at === -1 ? spec : spec.slice(0, at);
const range = at === -1 ? '' : spec.slice(at + 1);
const entry = registry[name];
if (range === '') console.log(entry.latest);
else {
  const major = Number(range.match(/\\d+/)[0]);
  console.log(JSON.stringify(entry.versions.filter((v) => Number(v.split('.')[0]) === major)));
}
`,
  );
  chmodSync(npm, 0o755);
  const manifest = join(dir, 'package.json');
  writeFileSync(manifest, `${JSON.stringify({ name: 'app', dependencies: deps }, null, 2)}\n`);
  const git = (...args) => execFileSync('git', args, { cwd: dir });
  git('init', '-q');
  git('add', 'package.json');
  execFileSync(
    process.execPath,
    [script, '--packages', '@oxy.so/services @oxy.so/core', '--root', dir],
    { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_OUTPUT: '' } },
  );
  return JSON.parse(readFileSync(manifest, 'utf8')).dependencies;
}

test('a React app on services 15.x moves to the newest 15.x, never to 16 or 17', () => {
  assert.equal(bump({ '@oxy.so/services': '15.0.0' })['@oxy.so/services'], '15.4.0');
  assert.equal(bump({ '@oxy.so/services': '^15.3.0' })['@oxy.so/services'], '^15.4.0');
});

test('a pin on 16.x stays in 16', () => {
  assert.equal(bump({ '@oxy.so/services': '16.0.0' })['@oxy.so/services'], '16.1.0');
});

test('a pin on the Bloom package (17 and later) follows the newest release', () => {
  assert.equal(bump({ '@oxy.so/services': '17.0.0' })['@oxy.so/services'], '17.4.1');
  REGISTRY['@oxy.so/services'].latest = '18.0.0';
  try {
    assert.equal(bump({ '@oxy.so/services': '17.4.1' })['@oxy.so/services'], '18.0.0');
  } finally {
    REGISTRY['@oxy.so/services'].latest = '17.4.1';
  }
});

test('a package without a held line crosses majors', () => {
  assert.equal(bump({ '@oxy.so/core': '7.95.0' })['@oxy.so/core'], '8.0.0');
});

test('autobump holds the same lines the doctor does', () => {
  const source = readFileSync(script, 'utf8');
  const declaration = source.match(/const HELD_BELOW_MAJOR = new Map\(\[(.*)\]\);/)?.[1];
  assert.ok(declaration, 'oxy-autobump.mjs declares HELD_BELOW_MAJOR');
  const held = Object.fromEntries(
    [...declaration.matchAll(/\['([^']+)',\s*(\d+)\]/g)].map(([, name, major]) => [
      name,
      Number(major),
    ]),
  );
  // Read from source: this job installs no workspace, so the doctor's imports do not resolve.
  const doctorDeclaration = readFileSync(doctor, 'utf8').match(
    /export const HELD_BELOW_MAJOR = \{(.*)\};/,
  )?.[1];
  assert.ok(doctorDeclaration, 'checks.mjs declares HELD_BELOW_MAJOR');
  const doctorHeld = Object.fromEntries(
    [...doctorDeclaration.matchAll(/'([^']+)':\s*(\d+)/g)].map(([, name, major]) => [
      name,
      Number(major),
    ]),
  );
  assert.ok(Object.keys(held).length > 0);
  assert.deepEqual(held, doctorHeld);
});

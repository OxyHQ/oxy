import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BIOME_BASE,
  BIOME_VERSION,
  BUN_VERSION,
  STANDARD_SCRIPTS,
  inspectRepository,
  standardsFindings,
} from '../src/checks.mjs';

const scripts = Object.fromEntries(STANDARD_SCRIPTS.map((name) => [name, 'true']));
const conforming = {
  name: 'app',
  packageManager: `bun@${BUN_VERSION}`,
  scripts,
  devDependencies: { '@biomejs/biome': BIOME_VERSION },
};

async function repo({ manifest = conforming, biome, workflow } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'oxy-doctor-standards-'));
  await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
  if (biome !== undefined) await writeFile(join(root, 'biome.jsonc'), biome);
  if (workflow !== undefined) {
    await mkdir(join(root, '.github', 'workflows'), { recursive: true });
    await writeFile(join(root, '.github', 'workflows', 'ci.yml'), workflow);
  }
  return root;
}

const extendsBase = `{\n  // shared base\n  "extends": ["${BIOME_BASE}"]\n}\n`;
const codes = (findings) => findings.map((finding) => finding.code).sort();

describe('standard developer commands', () => {
  test('a repository that does not extend the shared base is not judged yet', async () => {
    const root = await repo({ manifest: { name: 'app' }, biome: '{}' });
    try {
      expect(standardsFindings(root, { name: 'app' })).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a conforming repository has no findings', async () => {
    const root = await repo({
      biome: extendsBase,
      workflow:
        '      - uses: oven-sh/setup-bun@v2\n        with:\n          bun-version-file: package.json\n',
    });
    try {
      expect(standardsFindings(root, conforming)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('drift from the contract is an error once the base is extended', async () => {
    const manifest = {
      name: 'app',
      packageManager: 'bun@1.4.3',
      scripts: { lint: 'biome check .', format: 'biome format --write .' },
      devDependencies: { '@biomejs/biome': '2.5.15' },
    };
    const root = await repo({
      manifest,
      biome: `{ "extends": "${BIOME_BASE}" }`,
      workflow: "        with:\n          bun-version: '1.4.3'\n",
    });
    try {
      const findings = standardsFindings(root, manifest, [
        {
          path: 'packages/app/package.json',
          manifest: { devDependencies: { '@biomejs/biome': '^2.6.0' } },
        },
      ]);
      expect(findings.every((finding) => finding.severity === 'error')).toBe(true);
      expect(codes(findings)).toEqual([
        'biome-pin',
        'biome-pin',
        'bun-pin',
        'bun-pin',
        'standard-scripts',
      ]);
      expect(findings.find((finding) => finding.code === 'standard-scripts').message).toContain(
        '`typecheck`, `test`, `check`',
      );
      expect(findings.some((finding) => finding.message.includes('ci.yml:2'))).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('inspectRepository reports the contract with the dependency checks', async () => {
    const manifest = { ...conforming, packageManager: 'bun@1.4.4' };
    const root = await repo({ manifest, biome: extendsBase });
    await writeFile(join(root, 'bun.lock'), '{\n"packages": {\n}\n}\n');
    try {
      const report = await inspectRepository(root, async () => {
        throw new Error('no first-party dependencies to look up');
      });
      expect(codes(report.findings)).toEqual(['bun-pin']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the shipped base config is written for the pinned Biome', async () => {
    const base = JSON.parse(await readFile(new URL('../biome-base.json', import.meta.url), 'utf8'));
    expect(base.$schema).toBe(`https://biomejs.dev/schemas/${BIOME_VERSION}/schema.json`);
    const manifest = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    );
    expect(manifest.exports['./biome']).toBe('./biome-base.json');
    expect(manifest.files).toContain('biome-base.json');
  });
});

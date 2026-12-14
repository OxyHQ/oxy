import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The developer-command contract every OxyHQ repository exposes at its root
 * (oxy docs/engineering/standards.md). One Bun and one Biome for every
 * repository: a bump is a release of this package, then each repository's
 * pin follows it.
 */
export const STANDARD_SCRIPTS = ['lint', 'format', 'typecheck', 'test', 'check'];
export const BUN_VERSION = '1.4.5';
export const BIOME_VERSION = '2.6.11';
export const BIOME_BASE = '@oxy.so/doctor/biome';

const BIOME_CONFIGS = ['biome.json', 'biome.jsonc'];
const EXTENDS_BASE =
  /"extends"\s*:\s*(?:"@oxy\.so\/doctor\/biome"|\[[^\]]*"@oxy\.so\/doctor\/biome")/;
const LITERAL_BUN_VERSION = /^\s*bun-version:\s*['"]?(\d+\.\d+\.\d+)['"]?\s*(?:#.*)?$/;

/** The root Biome config's file name and text, or null when the root has none. */
export function rootBiomeConfig(root) {
  for (const name of BIOME_CONFIGS) {
    const path = join(root, name);
    if (existsSync(path)) return { name, text: readFileSync(path, 'utf8') };
  }
  return null;
}

/**
 * A repository opts in to the contract by extending the shared Biome base;
 * from then on drifting from it is an error. A repository that has not
 * converged yet gets no finding here (the standards document tracks it).
 */
export function standardsFindings(root, rootManifest, manifests = []) {
  const config = rootBiomeConfig(root);
  if (!config || !EXTENDS_BASE.test(config.text)) return [];
  const findings = [];
  const error = (code, message) => findings.push({ severity: 'error', code, message });
  const scripts = rootManifest.scripts ?? {};
  const missing = STANDARD_SCRIPTS.filter((name) => typeof scripts[name] !== 'string');
  if (missing.length > 0)
    error(
      'standard-scripts',
      `package.json lacks the standard root scripts ${missing.map((name) => `\`${name}\``).join(', ')}: every repository exposes ${STANDARD_SCRIPTS.map((name) => `\`bun run ${name}\``).join(', ')} (oxy docs/engineering/standards.md)`,
    );
  if (rootManifest.packageManager !== `bun@${BUN_VERSION}`)
    error(
      'bun-pin',
      `package.json packageManager is ${JSON.stringify(rootManifest.packageManager ?? null)}; every repository pins "bun@${BUN_VERSION}"`,
    );
  for (const { path, manifest } of [
    { path: 'package.json', manifest: rootManifest },
    ...manifests,
  ]) {
    for (const section of ['dependencies', 'devDependencies']) {
      const range = manifest[section]?.['@biomejs/biome'];
      if (range !== undefined && range !== BIOME_VERSION)
        error(
          'biome-pin',
          `${path} ${section} pins @biomejs/biome ${range}; every repository pins exactly ${BIOME_VERSION}, the version ${BIOME_BASE} is written for`,
        );
    }
  }
  if (rootManifest.devDependencies?.['@biomejs/biome'] === undefined)
    error('biome-pin', `package.json devDependencies lacks @biomejs/biome ${BIOME_VERSION}`);
  const workflows = join(root, '.github', 'workflows');
  if (existsSync(workflows))
    for (const file of readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name))) {
      const lines = readFileSync(join(workflows, file), 'utf8').split('\n');
      lines.forEach((line, index) => {
        const version = line.match(LITERAL_BUN_VERSION)?.[1];
        if (version && version !== BUN_VERSION)
          error(
            'bun-pin',
            `.github/workflows/${file}:${index + 1} sets up Bun ${version}; use \`bun-version-file: package.json\` so CI runs the pinned bun@${BUN_VERSION}`,
          );
      });
    }
  return findings;
}

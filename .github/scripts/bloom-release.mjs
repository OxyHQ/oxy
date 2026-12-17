// Prepare the published Bloom update outside the checkout, so switching to the existing
// migration branch cannot discard a person's edits. Only the manifest and lock are staged.
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

const compiler = '@oxy.so/bloom-language-compiler';
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

function version(v) {
  if (typeof v !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v))
    throw new Error(`Expected an exact stable Bloom version, received ${v}`);
  return v.split('.').map(Number);
}

export function newer(from, to) {
  const a = version(from);
  const b = version(to);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return b[i] > a[i];
  return false;
}

export function review(from, to, history) {
  const reasons = [];
  let current = to;
  // Follow every intermediate release. A missing or inconsistent link cannot
  // certify that a skipped release preserved behaviour.
  if (version(from)[0] !== version(to)[0]) reasons.push('Major version change.');
  while (current !== from) {
    const entry = history?.releases?.[current];
    if (
      !entry ||
      !Array.isArray(entry.changes) ||
      !Number.isSafeInteger(entry.unclassified) ||
      entry.unclassified < 0 ||
      !entry.previous ||
      !newer(entry.previous, current) ||
      newer(entry.previous, from)
    ) {
      reasons.push(`Incomplete release history at ${current}.`);
      break;
    }
    if (entry.unclassified)
      reasons.push(`${current} includes ${entry.unclassified} unclassified change(s).`);
    for (const change of entry.changes) {
      const note = [change.body, change.optIn, change.approved].filter(Boolean).join(' ').trim();
      reasons.push(`${current} · ${note || 'Changed existing behaviour'}`);
    }
    current = entry.previous;
  }
  return reasons;
}

function hasIntegrity(value) {
  if (typeof value !== 'string' || !value.startsWith('sha512-')) return false;
  const digest = Buffer.from(value.slice(7), 'base64');
  return digest.length === 64 && value === `sha512-${digest.toString('base64')}`;
}

// A frozen install on the runner only needs its own binary. Check every target in the published
// manifest, even if Bun omitted it from the lock while the platform packages were propagating.
export function unresolvedPlatforms(release, lockfile) {
  const platforms = Object.keys(release.optionalDependencies ?? {}).filter((name) =>
    name.startsWith(`${compiler}-`),
  );
  if (!platforms.length) throw new Error(`Bloom ${release.version} declares no platform packages`);
  // Both update scripts run under Node. Let the same Bun that installed the release read its JSONC.
  const packages = JSON.parse(
    execFileSync(
      'bun',
      ['-e', 'console.log(JSON.stringify(Bun.JSONC.parse(await Bun.stdin.text()).packages))'],
      {
        input: lockfile,
        encoding: 'utf8',
      },
    ),
  );
  const locked = packages[compiler];
  if (locked?.[0] !== `${compiler}@${release.version}`)
    throw new Error(`Expected ${compiler}@${release.version} in bun.lock`);
  return platforms.filter((name) => {
    const entry = packages[`${compiler}/${name}`] ?? packages[name];
    return (
      release.optionalDependencies[name] !== release.version ||
      locked[2]?.optionalDependencies?.[name] !== release.version ||
      entry?.[0] !== `${name}@${release.version}` ||
      !hasIntegrity(entry?.[3])
    );
  });
}

/**
 * The toolchain at `dir` (its package.json and bun.lock) moved to the published compiler `to`, staged in a new directory under
 * `runnerTemp`, installed and checked (the release, its native CLI, BloomUI and BloomSocial). Returns the directory and what the
 * releases between ask a person to review (`review`). Shared with dep-pin.mjs, whose pin bump moves the toolchain to the release
 * that carries the SDK's Bloom.
 */
export function stageToolchain({ dir, to, runnerTemp }) {
  const manifest = json(join(dir, 'package.json'));
  const from = manifest.dependencies?.[compiler];
  const work = mkdtempSync(join(runnerTemp, 'bloom-release-'));
  manifest.dependencies[compiler] = to;
  writeFileSync(join(work, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const install = (args) =>
    execFileSync('bun', ['install', '--ignore-scripts', '--minimum-release-age=0', ...args], {
      cwd: work,
      stdio: 'inherit',
    });
  const installed = join(work, 'node_modules', compiler);
  const lock = join(work, 'bun.lock');
  for (const retry of [false, true]) {
    copyFileSync(join(dir, 'bun.lock'), lock);
    install(retry ? ['--no-cache'] : []);
    const release = json(join(installed, 'package.json'));
    if (release.version !== to) throw new Error('Incorrect Bloom release installed');
    const missing = unresolvedPlatforms(release, readFileSync(lock));
    if (!missing.length) break;
    const error = `bun.lock needs ${to} with integrity for: ${missing.join(', ')}.`;
    if (retry) throw new Error(`${error} Retry once all Bloom packages are available on npm.`);
    console.warn(`${error} Retrying from the original lock without the manifest cache.`);
    rmSync(join(work, 'node_modules'), { recursive: true, force: true });
  }
  install(['--frozen-lockfile']);
  const cli = join(work, 'node_modules', '.bin', 'bloom');
  const reported = execFileSync(cli, ['--version'], { cwd: work, encoding: 'utf8' }).trim();
  if (reported !== `bloom ${to}`) throw new Error('Incorrect native Bloom executable');
  for (const module of ['ui', 'ui/social']) readFileSync(join(installed, module, 'Package.bloom'));
  const reasons = review(from, to, json(join(installed, 'compatibility.json')));
  return { work, reasons, from };
}

export const COMPILER = compiler;

export function main(env) {
  const dir = resolve('app', env.BLOOM_TOOLCHAIN);
  const path = relative(resolve('app'), dir);
  if (!path || path.startsWith('..') || isAbsolute(path))
    throw new Error('Toolchain outside the application');
  const manifest = json(join(dir, 'package.json'));
  const from = manifest.dependencies?.[compiler];
  const to = JSON.parse(
    execFileSync('npm', ['view', compiler, 'dist-tags.latest', '--json'], { encoding: 'utf8' }),
  );
  const out = (key, value) => appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
  if (!newer(from, to)) {
    if (from !== to)
      throw new Error('Registry latest is older than the installed release. Refusing a downgrade.');
    out('changed', 'false');
    return;
  }
  const { work, reasons } = stageToolchain({ dir, to, runnerTemp: env.RUNNER_TEMP });
  const title = `Update Bloom from ${from} to ${to}`;
  const body = [
    `${title} using the [published compiler and BloomUI](https://www.npmjs.com/package/${compiler}/v/${to}).`,
    reasons.length
      ? 'Review these changes before merging.'
      : 'CI must pass before this update can merge.',
    ...reasons.map((reason) => `- ${reason}`),
  ]
    .join('\n\n')
    .slice(0, 60000);
  const file = join(work, 'body.md');
  writeFileSync(file, body);
  out('changed', 'true');
  out('automerge', reasons.length ? 'false' : 'true');
  out('title', title);
  out('to', to);
  out('body_file', file);
  out('staged', work);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${body}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(process.env);

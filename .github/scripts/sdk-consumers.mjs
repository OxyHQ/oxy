#!/usr/bin/env node
// The SDK consumer guard's tool (.github/workflows/sdk-consumers.yml, docs/engineering/build-and-deploy.md#the-sdk-consumer-guard).
// An SDK repository (oxy, Allo, Gemies, Clarity) commits a `consumers.json` naming every app that reads it by path (bloom.json's
// `"path"`). On its pull request the guard lays out each consumer as the owner's tree, the SDK at the pull request's head in place of
// the consumer's pin, and runs the consumer's own `bloom check` and `bloom test` (and its Android Kotlin): a change that breaks an app
// fails on the SDK's pull request, not later on the app's pin bump.
//
//   node sdk-consumers.mjs scope    --config <sdk>/consumers.json [--file consumers.json] < changed files   run=true|false: an SDK path or the guard changed
//   node sdk-consumers.mjs matrix   --config <sdk>/consumers.json                    matrix=<json>, sdk_dir=<the SDK's place in the tree>
//   node sdk-consumers.mjs honesty  --config <sdk>/consumers.json --sdk-dir <sdk>    warns when an app reads the SDK by path unlisted
//   node sdk-consumers.mjs listed   --repo <Repo> --line <branch> --default <branch> [--dir .]   the consumer's side: fails when an SDK this
//                                   repository reads by path does not list it, printing the entry to add (sdk-listed.yml)
//   node sdk-consumers.mjs layout   --config <tree>/<sdk>/consumers.json --consumer <n> --root <tree>
//                                   clones consumer n and the repositories it reads (its pins, else their line's head); prints outputs
//
// consumers.json:
//   { "sdk": "Allo", "paths": ["packages/sdk/bloom", "packages/engine"],
//     "consumers": [ { "repo": "Mention", "line": "main", "app": "packages/frontend",
//                      "pin": "packages/frontend/pins/Allo.pin", "platforms": ["web", "android"] } ] }
// (`$comment` is free text.) `paths` are what the consumers compile of this repository: a pull request touching none of them (nor
// consumers.json, nor the guard) passes at once. `pin` is the consumer's pin of this SDK, which the pull request's head replaces (it
// may not exist yet; an app of the SDK's own repository has none). Every consumer whose `platforms` include `android` also runs
// `bloom build android --check-only` (`compilesKotlin`): `bloom check` runs no kotlinc and has passed Kotlin that does not compile.
// There is no flag to opt out of it; a `kotlin` field is an error.
// `pendingPlatforms` (optional) is the one tracked exception: `{ "android": "<issue or pull request URL>" }` names a platform the
// consumer targets but does not build yet, and the issue that fixes it. The guard prints it on every run, still builds that platform
// (`bloom check`, and for android the Kotlin) without failing on it, and fails once it builds: the exception cannot outlive its
// cause, and the platform moves back into `platforms`.
// `bloomPin` (optional) is the file in this repository naming the Bloom commit the SDK is written against (Allo's
// `packages/frontend/pins/Bloom.pin`). With it every consumer is checked with the compiler, BloomUI and BloomSocial of that Bloom
// commit, or of the consumer's own Bloom (its Bloom pin, or the release its toolchain installs) when that one is newer, so a
// lagging SDK pin never checks an app against an older Bloom than it uses (built from source, `BLOOM_SDK_ROOT`), not the
// consumer's published toolchain: an SDK that adopts a new Bloom piece passes
// before a Bloom release carries it. Whether the consumer's own toolchain carries that Bloom yet is a warning, not a failure: the
// consumer adopts this SDK through its pin bump (dep-pin.yml), which moves its toolchain in the same change.

import { execFile } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const posix = path.posix;

export const ORG = 'OxyHQ';
// Where a repository sits in the owner's tree when it is not `<root>/<Repo>`, and the links beside it (Mention's CI, deploy-web.yml).
export const TREE = { Mention: 'Mention/.worktrees/app' };
export const LINKS = { Mention: [['Mention/.worktrees/oxy', '../../oxy']] };
// The line a repository's Bloom packages live on, when a consumer has no pin of it yet (Gemies' SDK is on `bloom`).
export const LINES = { Gemies: 'bloom' };
// The lines the honesty check reads in every repository: its default branch and `bloom` (the Bloom migrations' line).
export const SCAN_LINES = ['bloom'];

export const treeDir = (repo) => TREE[repo] ?? repo;

// bloom.json is JSON with comments and trailing commas.
export function parseJsonc(text) {
  let out = '';
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') {
        out += text[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (c === '"') inString = false;
      i += 1;
    } else if (c === '"') {
      inString = true;
      out += c;
      i += 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i += 1;
    }
  }
  let json = '';
  inString = false;
  for (let j = 0; j < out.length; j += 1) {
    const c = out[j];
    if (inString) {
      json += c;
      if (c === '\\') {
        json += out[j + 1] ?? '';
        j += 1;
      } else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      json += c;
    } else if (c === ',' && /^\s*[}\]]/.test(out.slice(j + 1))) {
      // a trailing comma
    } else json += c;
  }
  return JSON.parse(json);
}

// The dependencies a bloom.json reads by path, in order.
export function pathDeps(bloomJson) {
  return Object.entries(bloomJson?.dependencies ?? {})
    .filter(([, dep]) => dep && typeof dep === 'object' && typeof dep.path === 'string')
    .map(([name, dep]) => ({ name, path: dep.path }));
}

// Which repository a path of the tree (relative to its root) is in, and where inside it; null outside the tree.
export function repoAt(rel) {
  let p = posix.normalize(rel);
  for (const links of Object.values(LINKS)) {
    for (const [link, target] of links) {
      if (p === link || p.startsWith(`${link}/`))
        p = posix.normalize(posix.join(posix.dirname(link), target, p.slice(link.length)));
    }
  }
  if (p === '..' || p.startsWith('../') || p === '.' || path.isAbsolute(p)) return null;
  for (const [repo, dir] of Object.entries(TREE)) {
    if (p === dir || p.startsWith(`${dir}/`)) return { repo, sub: posix.relative(dir, p) || '.' };
  }
  const [repo, ...rest] = p.split('/');
  return { repo, sub: rest.join('/') || '.' };
}

// Where a bloom.json's path dependency lands: `file` is the bloom.json's path inside `repo`.
export function reach(repo, file, depPath) {
  return repoAt(posix.join(treeDir(repo), posix.dirname(file), depPath));
}

// Every bloom.json of `files` ({ repo, line, file, json }) that reads `sdk` by path: { repo, line, app, reads }.
export function readersOf(sdk, files) {
  const found = [];
  for (const { repo, line, file, json } of files) {
    for (const dep of pathDeps(json)) {
      const at = reach(repo, file, dep.path);
      if (at?.repo === sdk)
        found.push({ repo, line, app: posix.dirname(file), reads: at.sub, json });
    }
  }
  return found;
}

const key = (c) => `${c.repo}@${c.line} ${posix.normalize(c.app)}`;

// The consumer's side of the honesty check (sdk-listed.yml): every SDK this repository's bloom.json files read by path, with the
// apps that read it. `files` are this repository's { file, json }; an SDK is another repository of the tree.
export function sdksRead(repo, line, files) {
  const bySdk = new Map();
  for (const { file, json } of files) {
    for (const dep of pathDeps(json)) {
      const at = reach(repo, file, dep.path);
      if (!at || at.repo === repo) continue;
      const app = posix.dirname(file);
      const apps = bySdk.get(at.repo) ?? new Map();
      if (!apps.has(app)) apps.set(app, { repo, line, app, reads: at.sub, json });
      bySdk.set(at.repo, apps);
    }
  }
  return new Map([...bySdk].map(([sdk, apps]) => [sdk, [...apps.values()]]));
}

// The consumers.json entry an unlisted app adds to the SDK it reads: its pin of the SDK, and the platforms its bloom.json builds
// (`app.platforms`, the web and Android the guard checks).
export function entryFor(sdk, reader) {
  const declared = reader.json?.app?.platforms ?? reader.json?.platforms;
  const platforms = ['web', 'android'].filter((p) =>
    declared && typeof declared === 'object' && !Array.isArray(declared)
      ? declared[p]
      : p === 'web',
  );
  return {
    repo: reader.repo,
    line: reader.line,
    app: reader.app,
    pin: posix.join(reader.app, 'pins', `${sdk}.pin`),
    platforms: platforms.length > 0 ? platforms : ['web'],
  };
}

// The readers `config` (the SDK's consumers.json) does not list.
export function unlisted(config, readers) {
  const listed = new Set(config.consumers.map(key));
  return readers.filter((r) => !listed.has(key(r)));
}

// What consumers.json misses (another repository's bloom.json reads the SDK and is not listed) and what it lists that reads nothing
// of it (stale). The SDK's own packages reading each other are not consumers; one of its apps may be listed (oxy's accounts).
export function honesty(config, found) {
  const listed = new Set(config.consumers.map(key));
  const own = (c) => c.repo === config.sdk;
  const ownKey = (c) => `${c.repo} ${posix.normalize(c.app)}`;
  const foundKeys = new Set(found.map(key));
  const foundOwn = new Set(found.filter(own).map(ownKey));
  const missing = [];
  const seen = new Set();
  for (const f of found) {
    if (own(f) || listed.has(key(f)) || seen.has(key(f))) continue;
    seen.add(key(f));
    missing.push(f);
  }
  const stale = config.consumers.filter((c) =>
    own(c) ? !foundOwn.has(ownKey(c)) : !foundKeys.has(key(c)),
  );
  return { missing, stale };
}

// Every Android consumer compiles its Kotlin: `bloom check --platform android` runs no kotlinc (Mention's android-kotlin-bloom.yml).
export const compilesKotlin = (consumer) => consumer.platforms.includes('android');

// A consumer's pending platforms and the issue each waits on: [[platform, url]].
export const pendingOf = (consumer) => Object.entries(consumer.pendingPlatforms ?? {});

const ISSUE_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(issues|pull)\/\d+$/;

export function validateConfig(config, repoName) {
  const errors = [];
  if (config?.bloomPin !== undefined && (typeof config.bloomPin !== 'string' || !config.bloomPin))
    errors.push('`bloomPin` names the file holding the Bloom commit this SDK is written against');
  if (typeof config?.sdk !== 'string' || !config.sdk) errors.push('`sdk` names this repository');
  else if (repoName && config.sdk !== repoName)
    errors.push(`\`sdk\` is ${config.sdk}, but this is ${repoName}`);
  if (!Array.isArray(config?.paths) || config.paths.length === 0)
    errors.push('`paths` lists what the consumers compile of it');
  if (!Array.isArray(config?.consumers)) errors.push('`consumers` is a list');
  for (const [i, c] of (config?.consumers ?? []).entries()) {
    // An app of the SDK's own repository (oxy's accounts) reads it in place: it has no pin of it.
    for (const field of ['repo', 'line', 'app', ...(c?.repo === config?.sdk ? [] : ['pin'])]) {
      if (typeof c?.[field] !== 'string' || !c[field])
        errors.push(`consumers[${i}].${field} is missing`);
    }
    if (
      !Array.isArray(c?.platforms) ||
      c.platforms.length === 0 ||
      c.platforms.some((p) => !['web', 'android', 'ios'].includes(p))
    )
      errors.push(`consumers[${i}].platforms lists web, android or ios`);
    if (c?.pendingPlatforms !== undefined) {
      const pending = c.pendingPlatforms;
      if (!pending || typeof pending !== 'object' || Array.isArray(pending))
        errors.push(`consumers[${i}].pendingPlatforms maps a platform to the issue that fixes it`);
      else
        for (const [p, url] of Object.entries(pending)) {
          if (!['web', 'android', 'ios'].includes(p))
            errors.push(`consumers[${i}].pendingPlatforms.${p} is not web, android or ios`);
          else if (c.platforms?.includes?.(p))
            errors.push(`consumers[${i}].pendingPlatforms.${p} is also in platforms`);
          if (typeof url !== 'string' || !ISSUE_URL.test(url))
            errors.push(
              `consumers[${i}].pendingPlatforms.${p} is the URL of the GitHub issue or pull request that fixes it`,
            );
        }
    }
    if (c && Object.hasOwn(c, 'kotlin'))
      errors.push(
        `consumers[${i}].kotlin is not a field: every consumer whose platforms include android compiles its Kotlin`,
      );
  }
  const keys = (config?.consumers ?? []).map(key);
  for (const k of keys.filter((k, i) => keys.indexOf(k) !== i)) errors.push(`${k} is listed twice`);
  return errors;
}

// Whether a change reaches the consumers: an SDK path, consumers.json, or the guard (its caller; in oxy, itself).
export function inScope(files, config, configFile = 'consumers.json') {
  const under = (f, p) => {
    const d = p.replace(/\/+$/, '');
    return f === d || f.startsWith(`${d}/`);
  };
  return files.some(
    (f) =>
      f === configFile ||
      /^\.github\/(workflows\/sdk-consumers[^/]*\.ya?ml|scripts\/sdk-consumers\.mjs)$/.test(f) ||
      config.paths.some((p) => under(f, p)),
  );
}

export function matrix(config) {
  return {
    include: config.consumers.map((c, index) => ({
      index,
      name: `${c.repo} ${c.app}${c.line === 'main' ? '' : ` (${c.line})`}`,
    })),
  };
}

// --- git, with retries (GitHub's proxy answers 504 now and then) ---

async function git(args, opts = {}) {
  const { stdout } = await run('git', args, { maxBuffer: 256 * 1024 * 1024, ...opts });
  return stdout;
}

async function retry(what, fn, attempts = 4) {
  for (let i = 1; ; i += 1) {
    try {
      return await fn();
    } catch (error) {
      if (i >= attempts) throw new Error(`${what}: ${error.stderr?.trim() || error.message}`);
      await new Promise((r) => setTimeout(r, 2000 * 2 ** i));
    }
  }
}

const url = (repo) => `https://github.com/${ORG}/${repo}.git`;

// A shallow checkout of `ref` (a branch or a commit) at `dir`; returns its commit.
async function checkout(repo, ref, dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await git(['init', '-q', dir]);
  await git(['-C', dir, 'remote', 'add', 'origin', url(repo)]);
  const want = /^[0-9a-f]{40}$/.test(ref) ? ref : `refs/heads/${ref}`;
  await retry(`fetching ${repo} ${ref}`, () =>
    git(['-C', dir, 'fetch', '-q', '--depth', '1', 'origin', want]),
  );
  await git(['-C', dir, 'checkout', '-q', '--detach', 'FETCH_HEAD']);
  return (await git(['-C', dir, 'rev-parse', 'HEAD'])).trim();
}

function readPin(file) {
  if (!existsSync(file)) return null;
  const sha = readFileSync(file, 'utf8').trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`${file} holds no commit (40 hex characters)`);
  return sha;
}

// Lays out consumer `index` under `root` (the SDK is already at its place there, at the pull request's head) and returns the job's
// outputs. The consumer's bloom.json is followed transitively; a dependency's name already met (the app's own BloomUI) is not
// followed again, as the compiler resolves it.
export async function layout({ config, index, root, log = () => {} }) {
  const c = config.consumers[index];
  if (!c) throw new Error(`consumers.json has no consumer ${index}`);
  const sdk = config.sdk;
  const laid = new Map();
  const sdkDir = path.join(root, treeDir(sdk));
  laid.set(sdk, {
    sha: (await git(['-C', sdkDir, 'rev-parse', 'HEAD'])).trim(),
    from: 'this change',
  });
  // The Bloom this SDK is written against (laid below, once the consumer is, so every repository that reads Bloom by path
  // reads that commit too).
  const sdkBloom = config.bloomPin ? readPin(path.join(sdkDir, config.bloomPin)) : null;
  if (config.bloomPin && !sdkBloom) throw new Error(`${sdk} has no ${config.bloomPin}`);
  const links = (repo) => {
    for (const [link, target] of LINKS[repo] ?? []) {
      const at = path.join(root, link);
      if (!existsSync(at)) {
        mkdirSync(path.dirname(at), { recursive: true });
        symlinkSync(target, at);
      }
    }
  };
  const app = path.join(root, treeDir(c.repo), c.app);
  const pinOf = (repo) => {
    for (const rel of [`pins/${repo}.pin`, ...(repo === 'Bloom' ? ['bloom.pin'] : [])]) {
      const sha = readPin(path.join(app, rel));
      if (sha) return { sha, file: posix.join(c.app, rel) };
    }
    return null;
  };
  const ensure = async (repo) => {
    if (laid.has(repo)) return;
    const pin = pinOf(repo);
    // Consumers with an explicit pin still decide their own compiler. A legacy consumer
    // without one needs a source tree that contains the compiler.
    const line =
      (repo === c.repo ? c.line : LINES[repo]) ??
      (repo === 'Bloom' ? '6459cbb7cd2482bd95f67c55e42700c294c4889e' : 'main');
    log(`${repo}: ${pin ? `${pin.file} (${pin.sha.slice(0, 12)})` : `${line}'s head`}`);
    const sha = await checkout(repo, pin?.sha ?? line, path.join(root, treeDir(repo)));
    laid.set(repo, { sha, from: pin ? `${c.repo}'s ${pin.file}` : `${line}'s head (no pin)` });
    links(repo);
  };
  if (c.repo !== sdk) {
    log(`${c.repo}: ${c.line}'s head`);
    const sha = await checkout(c.repo, c.line, path.join(root, treeDir(c.repo)));
    laid.set(c.repo, { sha, from: `${c.line}'s head` });
  }
  links(c.repo);
  links(sdk);
  // The SDK's Bloom, unless the consumer's own is newer (its Bloom pin, or the release its toolchain installs): an SDK whose pin
  // lags must not check an app that already uses a newer Bloom against an older one. The newer is the one the other is an ancestor of.
  let checkBloom = null;
  if (sdkBloom && sdk !== 'Bloom') {
    checkBloom = { sha: sdkBloom, from: `${sdk}'s ${config.bloomPin} (this change)` };
    const own = await consumerBloom(app, pinOf, log);
    if (own && own.sha !== sdkBloom && (await bloomNewer(own.sha, sdkBloom, log))) {
      checkBloom = {
        sha: own.sha,
        own: true,
        from: `${c.repo}'s ${own.from}, newer than ${sdk}'s ${config.bloomPin} (${sdkBloom.slice(0, 12)})`,
      };
    }
    log(`Bloom: ${checkBloom.from} (${checkBloom.sha.slice(0, 12)})`);
    const sha = await checkout('Bloom', checkBloom.sha, path.join(root, treeDir('Bloom')));
    laid.set('Bloom', { sha, from: checkBloom.from });
  }
  if (!existsSync(path.join(app, 'bloom.json')))
    throw new Error(`${c.repo}@${c.line} has no ${c.app}/bloom.json`);

  const sdkPin = pinOf(sdk);
  const reached = [];
  const names = new Set();
  const queue = [app];
  while (queue.length > 0) {
    const dir = queue.shift();
    const json = parseJsonc(readFileSync(path.join(dir, 'bloom.json'), 'utf8'));
    for (const dep of pathDeps(json)) {
      if (names.has(dep.name)) continue;
      names.add(dep.name);
      const rel = posix.normalize(
        path.relative(root, path.resolve(dir, dep.path)).split(path.sep).join('/'),
      );
      const at = repoAt(rel);
      if (!at) throw new Error(`${dep.name} (${dep.path}) is outside the tree`);
      await ensure(at.repo);
      reached.push({ name: dep.name, repo: at.repo, sub: at.sub });
      const depDir = path.join(root, treeDir(at.repo), at.sub);
      if (existsSync(path.join(depDir, 'bloom.json'))) queue.push(depDir);
    }
  }
  if (!reached.some((r) => r.repo === sdk) && c.repo !== sdk)
    throw new Error(`${c.repo} ${c.app} reads nothing of ${sdk} by path`);

  const hasToolchain = existsSync(path.join(app, 'toolchain', 'package.json'));
  // With the SDK's Bloom, the compiler is that commit's, whatever the consumer installs; otherwise its toolchain, else its Bloom pin.
  const toolchain = hasToolchain && !checkBloom;
  if (!toolchain) await ensure('Bloom');
  const bloomDir = path.join(root, treeDir('Bloom'));
  // The consumer's own Bloom carries itself: no lag to report.
  const lag = checkBloom && !checkBloom.own && hasToolchain ? toolchainLag(app, bloomDir) : null;
  const engine = reached.some(
    (r) =>
      r.repo === 'Allo' && (r.sub === 'packages/engine' || r.sub.startsWith('packages/engine/')),
  );
  const relRoot = (p) => path.relative(process.cwd(), p) || '.';

  const rows = [...laid.entries()].map(
    ([repo, { sha, from }]) => `| ${ORG}/${repo} | \`${sha}\` | ${from} |`,
  );
  const summary = [
    `### ${c.repo} ${c.app} against this ${sdk}`,
    '',
    c.repo === sdk
      ? `Line \`${c.line}\`, at this change.`
      : `Line \`${c.line}\`; ${sdk} at this change in place of \`${c.pin}\`${sdkPin ? ` (${sdkPin.sha.slice(0, 12)})` : ' (no pin yet)'}.`,
    `Compiler: ${toolchain ? `the published toolchain (${c.app}/toolchain)` : `built from Bloom \`${laid.get('Bloom').sha}\``}.`,
    ...(lag ? ['', `> ${lag}`] : []),
    ...pendingOf(c).map(
      ([p, url]) =>
        `\n> Pending: ${p} is not built yet (${url}); tried on every run, and fails once it builds.`,
    ),
    '',
    '| repository | commit | from |',
    '| --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
  return {
    outputs: {
      app: relRoot(app),
      bun_file: relRoot(path.join(root, treeDir(c.repo), 'package.json')),
      compiler: toolchain ? 'toolchain' : 'source',
      bloom_sha: toolchain ? '' : laid.get('Bloom').sha,
      bloom_dir: toolchain ? '' : relRoot(bloomDir),
      // BloomUI and BloomSocial from that Bloom too (a consumer with a toolchain reads them from its installed package).
      bloom_sdk_root: checkBloom ? path.resolve(bloomDir) : '',
      toolchain_lag: lag ?? '',
      allo_engine: engine ? relRoot(path.join(root, treeDir('Allo'), 'packages/engine')) : '',
      platforms: c.platforms.join(','),
      kotlin: compilesKotlin(c) ? 'true' : 'false',
      pending: pendingOf(c)
        .map(([p]) => p)
        .join(','),
      // The JDK, Android SDK and Gradle: for the Kotlin, or for a pending android tried on every run.
      android_toolchain:
        compilesKotlin(c) || pendingOf(c).some(([p]) => p === 'android') ? 'true' : 'false',
    },
    summary,
  };
}

/**
 * Whether the consumer's published toolchain lacks the Bloom laid at `bloomDir`: that commit's compiler version is newer than the
 * toolchain's, or the same with changelog fragments still unreleased. A sentence for the summary, or null when it has it.
 */
export function toolchainLag(
  app,
  bloomDir,
  read = (f) => readFileSync(f, 'utf8'),
  pending = pendingFragments,
) {
  const pkg = JSON.parse(read(path.join(app, 'toolchain', 'package.json')));
  const installed = pkg.dependencies?.['@oxy.so/bloom-language-compiler'];
  const bloom = JSON.parse(read(path.join(bloomDir, 'compiler', 'package.json'))).version;
  if (!installed || !/^\d+\.\d+\.\d+$/.test(installed)) return null;
  const order = compareVersions(bloom, installed);
  const unreleased = pending(bloomDir);
  if (order < 0 || (order === 0 && unreleased === 0)) return null;
  const needs =
    order > 0
      ? `${bloom}`
      : `the release after ${bloom} (${unreleased} change(s) not released yet)`;
  return `Its toolchain (${installed}) does not carry this Bloom yet: it needs ${needs}, which its pin bump of this SDK moves it to.`;
}

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  return 0;
}

function pendingFragments(bloomDir) {
  const dir = path.join(bloomDir, 'changes');
  if (!existsSync(dir)) return 0;
  return readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md').length;
}

/** The consumer's own Bloom: its Bloom pin, else the commit of the compiler release its toolchain installs (the release's tag). */
async function consumerBloom(app, pinOf, log) {
  const pin = pinOf('Bloom');
  if (pin) return { sha: pin.sha, from: pin.file };
  const manifest = path.join(app, 'toolchain', 'package.json');
  if (!existsSync(manifest)) return null;
  const version = JSON.parse(readFileSync(manifest, 'utf8')).dependencies?.[
    '@oxy.so/bloom-language-compiler'
  ];
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) return null;
  const tag = `refs/tags/@oxy.so/bloom-language-compiler@${version}`;
  try {
    const out = await git(['ls-remote', url('Bloom'), tag, `${tag}^{}`]);
    const lines = out.trim().split('\n').filter(Boolean);
    const peeled = lines.find((l) => l.endsWith('^{}')) ?? lines[0];
    const sha = peeled?.split(/\s+/)[0];
    return sha ? { sha, from: `toolchain (Bloom ${version})` } : null;
  } catch (error) {
    log(`Bloom: cannot read the tag of ${version}: ${error.message}`);
    return null;
  }
}

/** Whether Bloom commit `a` is newer than `b` (b is an ancestor of a), from GitHub's compare; false when it cannot tell. */
async function bloomNewer(a, b, log) {
  try {
    const r = await fetch(`https://api.github.com/repos/${ORG}/Bloom/compare/${b}...${a}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        ...(process.env.GITHUB_TOKEN
          ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
          : {}),
      },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { status } = await r.json();
    return status === 'ahead';
  } catch (error) {
    log(
      `Bloom: cannot compare ${a.slice(0, 12)} with ${b.slice(0, 12)} (${error.message}); the SDK's is used`,
    );
    return false;
  }
}

// --- the honesty check's scan ---

async function pool(items, size, fn) {
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    }),
  );
  return results;
}

async function orgRepos(token) {
  const repos = [];
  for (let page = 1; ; page += 1) {
    const res = await retry('listing the organization', async () => {
      const r = await fetch(
        `https://api.github.com/orgs/${ORG}/repos?type=public&per_page=100&page=${page}`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        },
      );
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    });
    repos.push(...res.filter((r) => !r.archived && !r.private).map((r) => r.name));
    if (res.length < 100) return repos;
  }
}

async function cloneLine(repo, line, work) {
  const dir = mkdtempSync(path.join(work, `${repo}-`));
  await retry(`cloning ${repo} ${line}`, async () => {
    rmSync(dir, { recursive: true, force: true });
    await git([
      'clone',
      '-q',
      '--depth',
      '1',
      '--filter=blob:none',
      '--no-checkout',
      '--single-branch',
      '--branch',
      line,
      url(repo),
      dir,
    ]);
  });
  return dir;
}

// One sparse checkout of the repository's Expo manifests and sources. No remote
// installation or execution is needed to compare imports with local declarations.
export async function readExpoClients({ repo, line, apps }, read) {
  const root = mkdtempSync(path.join(tmpdir(), 'oxy-expo-imports-'));
  try {
    const dir = await cloneLine(repo, line, root);
    const files = apps.flatMap((app) => [
      `/${app}/package.json`,
      `/${app}/**/*.ts`,
      `/${app}/**/*.tsx`,
      `/${app}/**/*.js`,
      `/${app}/**/*.jsx`,
    ]);
    await git(['-C', dir, 'sparse-checkout', 'set', '--no-cone', ...files]);
    await retry(`reading ${repo}@${line}`, () =>
      git(['-C', dir, 'checkout', '-q', '--detach', 'HEAD']),
    );
    const sha = (await git(['-C', dir, 'rev-parse', 'HEAD'])).trim();
    for (const app of apps) {
      const source = path.join(dir, app);
      const manifest = path.join(source, 'package.json');
      if (realpathSync(manifest) !== path.join(realpathSync(dir), app, 'package.json'))
        throw new Error(`${app}/package.json must be a regular file in the consumer`);
      await read(source, sha, app);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Every bloom.json on each public repository's default branch and `bloom`, read from blobless shallow clones.
async function scanLine(repo, line, work) {
  const dir = await cloneLine(repo, line, work);
  const files = (await git(['-C', dir, 'ls-tree', '-r', '--name-only', 'HEAD']))
    .split('\n')
    .filter((f) => /(^|\/)bloom\.json$/.test(f) && !f.includes('node_modules/'));
  const out = [];
  for (const file of files) {
    const text = await retry(`reading ${repo}@${line}:${file}`, () =>
      git(['-C', dir, 'cat-file', 'blob', `HEAD:${file}`]),
    );
    try {
      out.push({ repo, line, file, json: parseJsonc(text) });
    } catch (error) {
      console.error(
        `::warning::${repo}@${line}:${file} is not readable JSONC (${error.message}); skipped`,
      );
    }
  }
  rmSync(dir, { recursive: true, force: true });
  return out;
}

async function linesOf(repo) {
  const refs = await retry(`listing ${repo}'s branches`, () =>
    git(['ls-remote', '--symref', url(repo), 'HEAD', ...SCAN_LINES.map((l) => `refs/heads/${l}`)]),
  );
  const head = refs.match(/^ref: refs\/heads\/(\S+)\s+HEAD$/m)?.[1];
  const lines = head ? [head] : [];
  for (const l of SCAN_LINES) if (new RegExp(`\\trefs/heads/${l}$`, 'm').test(refs)) lines.push(l);
  return [...new Set(lines)];
}

export async function scan({ sdk, sdkDir, token, log = () => {} }) {
  const work = mkdtempSync(path.join(tmpdir(), 'sdk-consumers-'));
  try {
    const repos = (await orgRepos(token)).filter((r) => r !== sdk);
    const lines = (
      await pool(repos, 8, async (repo) => (await linesOf(repo)).map((line) => ({ repo, line })))
    ).flat();
    log(`reading bloom.json on ${lines.length} lines of ${repos.length} repositories`);
    const files = (await pool(lines, 8, ({ repo, line }) => scanLine(repo, line, work))).flat();
    // The SDK itself, as this change has it.
    const own = (await git(['-C', sdkDir, 'ls-files']))
      .split('\n')
      .filter((f) => /(^|\/)bloom\.json$/.test(f) && !f.includes('node_modules/'));
    for (const file of own)
      files.push({
        repo: sdk,
        line: '(this change)',
        file,
        json: parseJsonc(readFileSync(path.join(sdkDir, file), 'utf8')),
      });
    return files;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// --- the command line ---

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
    else out._.push(argv[i]);
  }
  return out;
}

function loadConfig(file) {
  const config = parseJsonc(readFileSync(file, 'utf8'));
  const errors = validateConfig(config, process.env.GITHUB_REPOSITORY?.split('/')[1]);
  if (errors.length > 0) {
    for (const e of errors) console.error(`::error file=${file}::${e}`);
    process.exit(1);
  }
  return config;
}

function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

// The SDK's consumers.json on its line (Gemies' SDK is on `bloom`, the rest on their default branch); null where it has none,
// which is an SDK no guard checks yet.
async function consumersOf(sdk, token) {
  const ref = LINES[sdk] ? `?ref=${LINES[sdk]}` : '';
  return retry(`reading ${sdk}'s consumers.json`, async () => {
    const r = await fetch(
      `https://api.github.com/repos/${ORG}/${sdk}/contents/consumers.json${ref}`,
      {
        headers: {
          Accept: 'application/vnd.github.raw+json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
    );
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return parseJsonc(await r.text());
  });
}

async function listed(opts, log) {
  const repo = opts.repo;
  const line = opts.line;
  const dir = opts.dir ?? '.';
  if (!repo || !line) {
    console.error(
      'usage: sdk-consumers.mjs listed --repo <Repo> --line <branch> --default <branch> [--dir .]',
    );
    process.exit(2);
  }
  // The lines an SDK's consumers.json lists: the default branch and `bloom` (SCAN_LINES), as the SDK's own scan reads.
  const lines = [opts.default, ...SCAN_LINES].filter(Boolean);
  if (!lines.includes(line)) {
    log(`${repo}@${line} is no line an SDK lists (${lines.join(', ')}): nothing to check`);
    return;
  }
  const files = [];
  for (const file of (await git(['-C', dir, 'ls-files'])).split('\n')) {
    if (!/(^|\/)bloom\.json$/.test(file) || file.includes('node_modules/')) continue;
    try {
      files.push({ file, json: parseJsonc(readFileSync(path.join(dir, file), 'utf8')) });
    } catch (error) {
      console.error(`::warning file=${file}::not readable JSONC (${error.message}); skipped`);
    }
  }
  const read = sdksRead(repo, line, files);
  const failures = [];
  const rows = [];
  for (const [sdk, readers] of [...read].sort(([a], [b]) => a.localeCompare(b))) {
    const config = await consumersOf(sdk, process.env.GITHUB_TOKEN);
    if (!config) {
      rows.push(`- ${sdk}: no consumers.json (no SDK consumer guard), nothing to be listed in`);
      continue;
    }
    const missing = unlisted(config, readers);
    for (const r of readers)
      rows.push(
        `- ${sdk}: \`${r.app}\` reads \`${r.reads}\`, ${missing.includes(r) ? '**not listed**' : 'listed'}`,
      );
    for (const m of missing) {
      const entry = JSON.stringify(entryFor(sdk, m), null, 2);
      failures.push(
        `${m.app}/bloom.json reads ${sdk}/${m.reads} by path, and ${ORG}/${sdk}'s consumers.json${LINES[sdk] ? ` (on ${LINES[sdk]})` : ''} does not list ${repo}@${line} ${m.app}, so ${sdk}'s pull requests are not checked against it. Add this entry to its "consumers" in a pull request to ${ORG}/${sdk}:\n${entry}`,
      );
    }
  }
  summary([`### What ${repo}@${line} reads by path`, '', ...rows, ''].join('\n'));
  for (const f of failures) console.error(`::error::${f.replace(/\n/g, '%0A')}`);
  if (failures.length > 0) {
    summary(failures.map((f) => `> ${f.replace(/\n/g, '\n> ')}\n`).join('\n'));
    process.exit(1);
  }
  log(`every SDK ${repo}@${line} reads by path lists it`);
}

async function main() {
  const [command] = process.argv.slice(2);
  const opts = args(process.argv.slice(3));
  const log = (m) => console.error(`sdk-consumers: ${m}`);
  if (command === 'listed') return listed(opts, log);
  const config = loadConfig(opts.config ?? 'consumers.json');
  if (command === 'scope') {
    const files = readFileSync(0, 'utf8').split('\n').filter(Boolean);
    console.log(`run=${inScope(files, config, opts.file ?? 'consumers.json')}`);
  } else if (command === 'matrix') {
    for (const c of config.consumers)
      for (const [p, url] of pendingOf(c)) {
        const note = `${c.repo} ${c.app} (${c.line}): ${p} is a pending platform, not built yet (${url}). The guard tries it on every run and fails once it builds; then move ${p} into its platforms and remove the exception.`;
        console.error(`::warning::${note}`);
        summary(`> ${note}\n`);
      }
    console.log(`matrix=${JSON.stringify(matrix(config))}`);
    console.log(`sdk_dir=${treeDir(config.sdk)}`);
  } else if (command === 'honesty') {
    const files = await scan({
      sdk: config.sdk,
      sdkDir: opts['sdk-dir'] ?? '.',
      token: process.env.GITHUB_TOKEN,
      log,
    });
    const found = readersOf(config.sdk, files);
    const { missing, stale } = honesty(config, found);
    for (const f of found) log(`${f.repo}@${f.line} ${f.app} reads ${config.sdk}/${f.reads}`);
    // A warning, never a failure: an app that starts reading this SDK must not block this SDK's unrelated pull requests. The
    // consumer's own CI fails instead (sdk-listed.yml, `listed`), where the change that started reading it is.
    const notes = [
      ...missing.map(
        (m) =>
          `${m.repo}@${m.line} ${m.app}/bloom.json reads ${config.sdk}/${m.reads} by path, and consumers.json does not list it: add ${JSON.stringify(entryFor(config.sdk, m))} (its own CI's sdk-listed check fails until it is listed).`,
      ),
      ...stale.map(
        (s) =>
          `consumers.json lists ${s.repo}@${s.line} ${s.app}, which reads nothing of ${config.sdk} by path: remove it.`,
      ),
    ];
    for (const n of notes) console.error(`::warning::${n}`);
    summary(
      [
        `### Who reads ${config.sdk} by path`,
        '',
        ...found.map((f) => `- ${f.repo}@${f.line} \`${f.app}\` → \`${f.reads}\``),
        '',
        ...notes.map((n) => `> ${n}\n`),
      ].join('\n'),
    );
    if (notes.length === 0) log(`consumers.json lists every app that reads ${config.sdk} by path`);
  } else if (command === 'layout') {
    const { outputs, summary: text } = await layout({
      config,
      index: Number(opts.consumer),
      root: path.resolve(opts.root ?? '.'),
      log,
    });
    for (const [k, v] of Object.entries(outputs)) console.log(`${k}=${v}`);
    summary(text);
  } else {
    console.error(
      'usage: sdk-consumers.mjs scope|matrix|honesty|layout --config <consumers.json> [...], or listed --repo <Repo> --line <branch>',
    );
    process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}

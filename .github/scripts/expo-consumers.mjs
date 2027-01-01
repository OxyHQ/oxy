// Compare the imports in real Expo applications with this build, without installing
// or executing code from any of the consumers. The separate Expo fixture exercises
// the package at runtime. Run from the repository root after building Core and Services.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { readExpoClients } from './sdk-consumers.mjs';

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const sdk = /^@oxy\.so\/(?:core|services)(?:\/|$)/;

// A monorepo’s clients must be checked at the same commit, even if main advances mid-run.
export function repositoriesOf(config) {
  const clients = config.expoConsumers;
  if (!Array.isArray(clients) || !clients.length) throw new Error('Missing Expo consumers');
  const repos = new Map();
  for (const c of clients) {
    if (
      typeof c?.repo !== 'string' ||
      !/^[A-Za-z0-9][\w-]*$/.test(c.repo) ||
      c?.line !== 'main' ||
      typeof c.app !== 'string' ||
      !/^packages\/[\w-]+$/.test(c.app)
    ) {
      throw new Error(`Invalid Expo consumer ${JSON.stringify(c)}`);
    }
    const { repo, line, app } = c;
    if (!repos.has(repo)) repos.set(repo, { repo, line, apps: [] });
    const { apps } = repos.get(repo);
    if (apps.includes(app)) throw new Error(`Duplicate Expo consumer ${repo}/${app}`);
    apps.push(app);
  }
  return [...repos.values()];
}

// Imports and re-exports use the original binding even when the consumer aliases it.
export function importsOf(file, text) {
  if (!text.includes('@oxy.so/')) return [];
  const entries = [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
    const spec = node.moduleSpecifier;
    if (!spec || !ts.isStringLiteral(spec) || !sdk.test(spec.text)) continue;
    const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
    const bindings = ts.isExportDeclaration(node) ? node.exportClause : clause?.namedBindings;
    const names = clause?.name ? ['default'] : [];
    for (const binding of bindings?.elements ?? []) {
      names.push((binding.propertyName ?? binding.name).text);
    }
    entries.push({ file, module: spec.text, names });
  }
  return entries;
}

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        !['node_modules', '__tests__', '__mocks__', 'tests', 'dist', '.expo'].includes(entry.name)
      )
        yield* sources(file);
    } else if (
      entry.isFile() &&
      /\.[jt]sx?$/.test(file) &&
      !/\.(?:d|test|spec)\.[jt]sx?$/.test(file)
    ) {
      yield file;
    }
  }
}

export function appImports(dir) {
  const { dependencies } = json(path.join(dir, 'package.json'));
  if (!dependencies?.expo || !dependencies['@oxy.so/services'])
    throw new Error(`${dir} no longer declares Expo and Services`);
  const imports = [];
  for (const file of sources(dir)) {
    imports.push(...importsOf(path.relative(dir, file), readFileSync(file, 'utf8')));
  }
  if (!imports.some((item) => item.module.startsWith('@oxy.so/services')))
    throw new Error(`No Services imports in ${dir}`);
  return imports;
}

// Read the build outputs directly. Resolving by package name from the repository
// root could silently check a published 15.x dependency of a different workspace.
export function builtExports(root) {
  const files = new Map();
  for (const pkg of ['core', 'services']) {
    const dir = path.resolve(root, 'packages', pkg);
    const manifest = json(path.join(dir, 'package.json'));
    for (const [key, entry] of Object.entries(manifest.exports)) {
      const types = entry.import?.types;
      if (!types) continue;
      const name = key === '.' ? manifest.name : manifest.name + key.slice(1);
      for (const target of [
        types,
        entry.import.default,
        entry.require?.default,
        entry['react-native'],
      ].filter(Boolean)) {
        if (!existsSync(path.join(dir, target))) throw new Error(`${name} is missing ${target}`);
      }
      files.set(name, path.join(dir, types));
    }
  }
  const program = ts.createProgram([...files.values()], {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
    noEmit: true,
  });
  const checker = program.getTypeChecker();
  const exports = new Map();
  for (const [name, file] of files) {
    const source = program.getSourceFile(file);
    const symbol = source && checker.getSymbolAtLocation(source);
    if (!symbol) throw new Error(`Cannot read ${file}`);
    exports.set(name, new Set(checker.getExportsOfModule(symbol).map((item) => item.getName())));
  }
  return exports;
}

export function checkImports(imports, exports) {
  const failures = [];
  for (const { file, module, names } of imports) {
    const available = exports.get(module);
    if (!available) failures.push(`${file}: missing entry ${module}`);
    else
      for (const name of names) {
        if (!available.has(name)) failures.push(`${file}: missing ${name} from ${module}`);
      }
  }
  if (failures.length) throw new Error(failures.join('\n'));
}

async function main() {
  const repositories = repositoriesOf(json('consumers.json'));
  const exports = builtExports('.');
  for (const repository of repositories) {
    await readExpoClients(repository, (dir, sha, app) => {
      console.log(`${repository.repo}@${sha} ${app}`);
      const imports = appImports(dir);
      checkImports(imports, exports);
      console.log(`${imports.length} import and re-export declarations resolved`);
    });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

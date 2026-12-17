#!/usr/bin/env bun

/**
 * Refuse a direct `drizzle-orm` import anywhere but `@oxy.so/db`: every other package
 * imports drizzle through `@oxy.so/db/drizzle` (and its `/pg-core` and `/postgres-js`
 * subpaths), which re-export the one copy @oxy.so/db is built on.
 *
 * ## WHY
 *
 * Bun's isolated linker links a package once per context of its optional peers. drizzle-orm
 * has thirty optional peers, and the API, @oxy.so/db and the root see different ones (the
 * API has @opentelemetry/api and @babel/core, which changes the whole expo-sqlite -> expo ->
 * babel chain), so Bun 1.4.5 linked three copies of drizzle-orm 0.45.4 where 1.4.3 linked
 * one. bun.lock was the same; only the install differed. Two copies are two sets of classes
 * and types: `getDb()` (built by @oxy.so/db's copy) stopped type-checking against the API's
 * tables (API Build failed with dozens of TS2345/TS2322), and a test's spy on the API's
 * `PgDatabase.prototype` saw no call. Nothing in bun.lock or bunfig can merge the copies
 * (packageExtensions only adds peers; a patch changes no peer hash). Importing drizzle from
 * one owner makes the number of copies irrelevant.
 *
 * ## WHAT COUNTS
 *
 * A module specifier `drizzle-orm` or `drizzle-orm/<anything>` in: an import or export
 * declaration (types included), `import x = require(...)`, a type `import('...')`, a dynamic
 * `import(...)`, `require(...)`, and the module argument of `jest.mock` / `doMock` / `unmock` /
 * `requireActual` / `requireMock` / `createMockFromModule` and Bun's `mock.module`. Comments
 * and other strings never count: files are parsed with the TypeScript compiler, and a file
 * that does not parse is a failure.
 *
 * ## WHERE
 *
 * Every tracked JS/TS file (`git ls-files`), except `packages/db/**` (the owner) and
 * `packages/create-oxy-app/templates/**` (apps it scaffolds, outside this repository's
 * install) and `docs/**` (frozen audit records, never run). Floors on files read and on `@oxy.so/db/drizzle` imports seen keep a corpus that
 * did not resolve from passing as clean.
 *
 * `scripts/test-check-drizzle-owner.mjs` plants every counted shape and requires each to fail.
 *
 * Usage:  bun scripts/check-drizzle-owner.mjs   (from the repository root)
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const CODE = /\.(?:[cm]?[jt]s|tsx|jsx)$/;
const EXEMPT = [/^packages\/db\//, /^packages\/create-oxy-app\/templates\//, /^docs\//];
const DRIZZLE = /^drizzle-orm(?:\/|$)/;
const OWNER = /^@oxy\.so\/db\/drizzle(?:\/|$)/;
const MOCK_CALLS = new Set([
  'mock',
  'doMock',
  'unmock',
  'requireActual',
  'requireMock',
  'createMockFromModule',
]);

/** The module specifiers a source file names, with their line numbers. */
export function moduleSpecifiers(fileName, text) {
  const kind = /\.[cm]?tsx?$/.test(fileName)
    ? fileName.endsWith('x')
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS
    : fileName.endsWith('x')
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.JS;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  if (source.parseDiagnostics?.length) {
    const first = source.parseDiagnostics[0];
    throw new Error(
      `${fileName} does not parse: ${ts.flattenDiagnosticMessageText(first.messageText, ' ')}`,
    );
  }
  const found = [];
  const add = (node) => {
    if (node && ts.isStringLiteralLike(node)) {
      found.push({
        specifier: node.text,
        line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      });
    }
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      add(node.moduleReference.expression);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      add(node.argument.literal);
    else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const first = node.arguments[0];
      if (callee.kind === ts.SyntaxKind.ImportKeyword) add(first);
      else if (ts.isIdentifier(callee) && callee.text === 'require') add(first);
      else if (ts.isPropertyAccessExpression(callee)) {
        const owner = callee.expression;
        const name = callee.name.text;
        if (ts.isIdentifier(owner) && owner.text === 'jest' && MOCK_CALLS.has(name)) add(first);
        else if (ts.isIdentifier(owner) && owner.text === 'require' && name === 'resolve')
          add(first);
        else if (ts.isIdentifier(owner) && owner.text === 'mock' && name === 'module') add(first);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Offences and counts for `files` (paths relative to `root`). */
export function checkFiles(root, files) {
  const offences = [];
  let read = 0;
  let ownerImports = 0;
  for (const file of files) {
    if (!CODE.test(file) || EXEMPT.some((pattern) => pattern.test(file))) continue;
    if (file.endsWith('.d.ts')) continue;
    read += 1;
    for (const { specifier, line } of moduleSpecifiers(
      file,
      readFileSync(join(root, file), 'utf8'),
    )) {
      if (DRIZZLE.test(specifier)) offences.push(`${file}:${line}: '${specifier}'`);
      else if (OWNER.test(specifier)) ownerImports += 1;
    }
  }
  return { offences, read, ownerImports };
}

export const FLOORS = { read: 3000, ownerImports: 1000 };

function main() {
  const root = process.cwd();
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const { offences, read, ownerImports } = checkFiles(root, files);
  if (read < FLOORS.read || ownerImports < FLOORS.ownerImports) {
    console.error(
      `check-drizzle-owner: read ${read} files and saw ${ownerImports} @oxy.so/db/drizzle imports, below the floors (${FLOORS.read}, ${FLOORS.ownerImports}): the corpus did not resolve.`,
    );
    process.exit(1);
  }
  if (offences.length > 0) {
    console.error('check-drizzle-owner: drizzle-orm is imported directly outside @oxy.so/db:');
    for (const offence of offences) console.error(`  ${offence}`);
    console.error(
      "Import it from '@oxy.so/db/drizzle' ('@oxy.so/db/drizzle/pg-core', '@oxy.so/db/drizzle/postgres-js'): one copy of drizzle, the one @oxy.so/db is built on (packages/db/src/drizzle/index.ts says why).",
    );
    process.exit(1);
  }
  console.log(
    `check-drizzle-owner: ${read} files, ${ownerImports} imports of drizzle through @oxy.so/db, none of drizzle-orm outside it.`,
  );
}

if (import.meta.main ?? process.argv[1] === new URL(import.meta.url).pathname) main();

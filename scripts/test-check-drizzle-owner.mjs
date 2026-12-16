#!/usr/bin/env bun

/**
 * Positive control for scripts/check-drizzle-owner.mjs: every counted shape of a direct
 * `drizzle-orm` import fails, the owner's subpaths and look-alikes pass, the exempt trees are
 * exempt, and a file that does not parse is an error rather than a quiet zero.
 *
 * Usage:  bun scripts/test-check-drizzle-owner.mjs
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkFiles } from './check-drizzle-owner.mjs';

const root = mkdtempSync(join(tmpdir(), 'drizzle-owner-'));
const write = (file, text) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
  return file;
};

let cases = 0;
const offences = (file, text) => {
  cases += 1;
  return checkFiles(root, [write(file, text)]).offences.length;
};

try {
  const counted = {
    'import declaration': "import { eq } from 'drizzle-orm';",
    'type-only import': "import type { SQL } from 'drizzle-orm';",
    'subpath import': "import { pgTable } from 'drizzle-orm/pg-core';",
    'any subpath': "import { CasingCache } from 'drizzle-orm/casing';",
    're-export': "export { sql } from 'drizzle-orm';",
    'star re-export': "export * from 'drizzle-orm/pg-core';",
    'import = require': "import orm = require('drizzle-orm');",
    'type import()': "type T = import('drizzle-orm').SQL;",
    'dynamic import': "const orm = await import('drizzle-orm');",
    require: "const { sql } = require('drizzle-orm');",
    'require.resolve': "const where = require.resolve('drizzle-orm');",
    'jest.mock': "jest.mock('drizzle-orm', () => ({}));",
    'jest.requireActual': "const real = jest.requireActual('drizzle-orm');",
    'jest.doMock': "jest.doMock('drizzle-orm/pg-core', () => ({}));",
    "Bun's mock.module": "mock.module('drizzle-orm', () => ({}));",
    'double quotes': 'import { eq } from "drizzle-orm";',
  };
  for (const [name, text] of Object.entries(counted)) {
    assert.equal(
      offences(`packages/api/src/${name.replace(/\W+/g, '-')}.ts`, text),
      1,
      `${name} must fail`,
    );
  }
  assert.equal(
    offences('packages/api/src/plain.mjs', "import { eq } from 'drizzle-orm';"),
    1,
    'a .mjs file',
  );
  assert.equal(
    offences('scripts/tool.cjs', "const { eq } = require('drizzle-orm');"),
    1,
    'a root script',
  );

  const notCounted = {
    'the owner subpath': "import { eq } from '@oxy.so/db/drizzle';",
    'the owner pg-core': "import { pgTable } from '@oxy.so/db/drizzle/pg-core';",
    'drizzle-kit': "import { defineConfig } from 'drizzle-kit';",
    'a look-alike name': "import x from 'drizzle-orm-extra';",
    'a comment': "// import { eq } from 'drizzle-orm';\nexport const a = 1;",
    'a string': "export const name = 'drizzle-orm';",
    'a member named mock': "registry.mock('drizzle-orm');",
  };
  for (const [name, text] of Object.entries(notCounted)) {
    assert.equal(
      offences(`packages/api/src/no-${name.replace(/\W+/g, '-')}.ts`, text),
      0,
      `${name} must pass`,
    );
  }

  for (const exempt of [
    'packages/db/src/casing.ts',
    'packages/create-oxy-app/templates/backend/src/db.ts',
    'docs/audits/frozen.ts',
  ]) {
    assert.equal(offences(exempt, "import { sql } from 'drizzle-orm';"), 0, `${exempt} is exempt`);
  }

  const counts = checkFiles(root, [
    write(
      'packages/api/src/owner.ts',
      "import { eq } from '@oxy.so/db/drizzle';\nimport { pgTable } from '@oxy.so/db/drizzle/pg-core';",
    ),
  ]);
  assert.deepEqual(
    [counts.read, counts.ownerImports],
    [1, 2],
    'files read and owner imports are counted',
  );
  cases += 1;

  cases += 1;
  assert.throws(
    () => checkFiles(root, [write('packages/api/src/broken.ts', "import { from 'drizzle-orm';")]),
    /does not parse/,
  );

  console.log(`check-drizzle-owner: ${cases} cases passed.`);
} finally {
  rmSync(root, { recursive: true, force: true });
}

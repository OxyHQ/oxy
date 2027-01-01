import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appImports, builtExports, checkImports, clientsOf, importsOf } from './expo-consumers.mjs';

test('the Expo inventory must identify unique apps in public main checkouts', () => {
  const allo = { repo: 'Allo', line: 'main', app: 'packages/frontend' };
  const check = (...expoConsumers) => clientsOf({ expoConsumers });
  assert.deepEqual(check(allo), [allo]);
  assert.throws(() => check(), /Missing/);
  assert.throws(() => check(allo, allo), /Duplicate/);
  assert.throws(() => check({ ...allo, app: '../frontend' }), /Invalid/);
  assert.throws(() => check({ ...allo, repo: '../../sdk' }), /Invalid/);
});

test('the app must consume Services outside of tests or mocks', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'expo-consumer-test-'));
  try {
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        dependencies: { expo: '^58.0.0', '@oxy.so/services': '15.4.0' },
      }),
    );
    writeFileSync(path.join(dir, 'auth.test.ts'), "import { mock } from '@oxy.so/services';");
    assert.throws(() => appImports(dir), /No Services imports/);
    writeFileSync(
      path.join(dir, 'login.tsx'),
      "import { useOxy } from '@oxy.so/services/ui/client';",
    );
    assert.deepEqual(appImports(dir), [
      { file: 'login.tsx', module: '@oxy.so/services/ui/client', names: ['useOxy'] },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('renamed bindings, type imports and re-exports resolve against the built packages', () => {
  const declared = builtExports('.');
  const imports = importsOf(
    'login.tsx',
    `
    // import { deleted } from '@oxy.so/services';
    import { useOxy as useAccount, OxyProvider } from '@oxy.so/services/ui/client';
    import type { SignInFlowState } from '@oxy.so/core/session';
    export { OxyServices as Client } from '@oxy.so/core';
    import { unrelated } from './module';
  `,
  );
  assert.deepEqual(
    imports.map((item) => item.names),
    [['useOxy', 'OxyProvider'], ['SignInFlowState'], ['OxyServices']],
  );
  checkImports(imports, declared);
  assert.throws(
    () =>
      checkImports(
        importsOf('login.tsx', "import { Missing as Old } from '@oxy.so/services/ui';"),
        declared,
      ),
    /missing Missing/,
  );
  assert.throws(
    () => checkImports(importsOf('login.tsx', "export * from '@oxy.so/core/deleted';"), declared),
    /missing entry/,
  );
});

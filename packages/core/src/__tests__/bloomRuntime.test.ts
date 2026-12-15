import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

// The app compiles Core and Services together. A successful build alone cannot catch
// stale requirements for the old React kit because the compiler embeds its runtime.
it.each([
  'packages/core/bloom.json',
  'packages/services/bloom.json',
  'docs/auth/examples/oxy-host-app/bloom.json',
])('%s declares the Bloom language runtime from 3.0.0', (file) => {
  const path = resolve(__dirname, '../../../..', file);
  const { config, error } = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8'));
  expect(error).toBeUndefined();
  expect(config.dependencies.Bloom).toBe('3.0.0');
});

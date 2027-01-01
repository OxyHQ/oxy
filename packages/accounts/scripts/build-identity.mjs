/**
 * Build two isolated entries for the sensitive routes. Both load a script
 * from this release. Neither needs the Expo shell, its inline scripts or
 * the sources allowed only on the management pages.
 */
import { resolve } from 'node:path';
import { build, loadConfigFromFile } from 'vite';

const accounts = resolve(import.meta.dirname, '..');
const auth = resolve(accounts, '../auth');
const config = await loadConfigFromFile(
  { command: 'build', mode: 'production' },
  resolve(auth, 'vite.config.ts'),
  auth,
);
if (!config) throw new Error('Missing Auth web build configuration');
const base = config.config;

await build({
  ...base,
  root: accounts,
  configFile: false,
  publicDir: false,
  envDir: false,
  css: { postcss: auth },
  resolve: {
    ...base.resolve,
    // Both entry and screens must see the very same theme and account provider.
    dedupe: [
      'react',
      'react-dom',
      'react-router-dom',
      'react-native-web',
      '@oxy.so/core',
      '@oxy.so/services',
      '@oxy.so/bloom',
      '@oxy.so/bloom-data',
    ],
  },
  build: {
    outDir: resolve(accounts, 'dist'),
    emptyOutDir: false,
    assetsDir: '_identity',
    rollupOptions: {
      input: {
        account: resolve(accounts, 'web/identity/index.html'),
        bridge: resolve(accounts, 'web/bridge/index.html'),
      },
      output: {
        hashCharacters: 'hex',
        entryFileNames: '_identity/chunk-[hash:16].js',
      },
    },
  },
});

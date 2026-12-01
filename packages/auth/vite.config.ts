import { resolve } from 'path';
import { createRequire } from 'node:module';
import { defineConfig, type Plugin } from 'vite';
import babel from '@rolldown/plugin-babel';
import react from '@vitejs/plugin-react';
import reactNativeWeb from 'vite-plugin-react-native-web';

const emptyModule = resolve(import.meta.dirname, 'src/empty-module.js');
const require = createRequire(import.meta.url);
const reactNativeCssBabel = require('react-native-css/babel');

// The IdP runs on Vite 8 (Rolldown) so the
// `@oxy.so/services` React Native graph bundles through the maintained
// `vite-plugin-react-native-web` plugin instead of hand-rolled empty-module
// stubs: it aliases react-native→react-native-web, applies `.web.*` platform
// extension priority in dev AND build, treats RN packages' JSX-in-.js via
// rolldown moduleTypes, strips Flow types, keeps expo-modules-core's
// side-effectful web polyfill (`globalThis.expo`) from being tree-shaken, and
// defines the RN globals.
/**
 * Cloudflare Pages serves the dedicated bridge and public login HTML at
 * extensionless URLs. Give Vite's dev and preview servers the same routes.
 */
function htmlEntryPages(): Plugin {
  const rewrite = (req: { url?: string }, _res: unknown, next: () => void) => {
    const url = req.url;
    const pathname = url?.split('?', 1)[0];
    if (url && (pathname === '/bridge' || pathname === '/login')) {
      req.url = `${pathname}.html${url.slice(pathname.length)}`;
    }
    next();
  };
  return {
    name: 'oxy-html-entry-pages',
    configureServer(server) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    htmlEntryPages(),
    reactNativeWeb(),
    react(),
    // react-native-css rewrites `react-native` imports to its className-aware
    // components; plugin-react 6 no longer runs Babel itself. Only Auth's own
    // sources: the `@oxy.so/services` workspace build (like Bloom in
    // node_modules) passes no className and does not depend on react-native-css,
    // so a rewritten import there would not resolve.
    babel({
      presets: [reactNativeCssBabel],
      exclude: [/[\\/]node_modules[\\/]/, /[\\/]packages[\\/]services[\\/]/],
    }),
  ],
  resolve: {
    alias: [
      // Auth's `@/*` maps to the package ROOT (see tsconfig `paths`), not src.
      { find: '@', replacement: resolve(import.meta.dirname, '.') },
      // Deep native-only internals that monorepo hoisting can pull in
      // transitively and that have no web implementation.
      { find: /^react-native\/Libraries\/.*/, replacement: emptyModule },
      // react-native-svg asset resolution reaches for RN's Flow-typed CJS asset
      // registry; on web the one true registry is react-native-web's (ESM, same
      // registerAsset/getAssetByID API).
      {
        find: '@react-native/assets-registry/registry',
        replacement: 'react-native-web/dist/modules/AssetRegistry',
      },
    ],
  },
  define: {
    // vite-plugin-react-native-web pins __DEV__=false and NODE_ENV=production
    // unconditionally; re-assert the mode-aware values (user config wins over
    // plugin config in Vite's merge).
    __DEV__: JSON.stringify(mode !== 'production'),
    'process.env.NODE_ENV': JSON.stringify(mode),
  },
  server: {
    port: 8105,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        bridge: resolve(import.meta.dirname, 'bridge.html'),
        login: resolve(import.meta.dirname, 'login.html'),
      },
    },
  },
}));

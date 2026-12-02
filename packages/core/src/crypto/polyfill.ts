/**
 * Crypto Polyfills
 *
 * Ensures Buffer and crypto.getRandomValues are available
 * across all platforms (Node.js, Browser, React Native).
 *
 * The `getRandomValues` shim is `./randomPolyfill` (its guard order is there);
 * this module adds the global `Buffer`. `./session` imports only the shim, so a
 * page with no React that reads the session loads no `buffer`; the root,
 * `./crypto` and `./civic` import this whole module.
 *
 * # Evaluation order — this module must import NOTHING that reaches a crypto library
 *
 * ES imports are evaluated before the importing module's body, so every module
 * this file imports runs BEFORE the shim below is installed. This file used to
 * import `@oxy.so/protocol`'s root entry, which reaches `@noble/curves` →
 * `@noble/hashes` through the envelope signer, and `@noble/hashes` 1.x read
 * `globalThis.crypto` once, at evaluation: on Hermes (no `globalThis.crypto` at
 * startup) it captured `undefined` before the shim existed, and every identity
 * creation on Android failed with `crypto.getRandomValues must be defined`.
 * Noble 2.x reads the global on every call, so that capture is gone, but the
 * shim still has to exist before any module body that reads it runs. Its
 * imports are therefore limited to `./randomPolyfill` (which imports only
 * `@oxy.so/protocol/random`) and `buffer`, all free of crypto libraries, and
 * `index.ts` imports this file first. `__tests__/polyfillOrder.test.ts` guards
 * both halves.
 *
 */

import './randomPolyfill';
import { Buffer } from 'buffer';

const getGlobalObject = (): typeof globalThis => {
  if (typeof globalThis !== 'undefined') return globalThis;
  if (typeof global !== 'undefined') return global;
  if (typeof window !== 'undefined') return window as unknown as typeof globalThis;
  if (typeof self !== 'undefined') return self as unknown as typeof globalThis;
  return {} as typeof globalThis;
};

const globalObject = getGlobalObject();

// Make Buffer available globally for libraries that depend on it
if (!globalObject.Buffer) {
  (globalObject as unknown as { Buffer: typeof Buffer }).Buffer = Buffer;
}

export { Buffer };

/**
 * The `crypto.getRandomValues` shim, on its own.
 *
 * `./polyfill` is this plus a global `Buffer`. The root, `./crypto` and `./civic`
 * import `./polyfill`; `./session` imports only this file, so a page drawn with no
 * React that reads the session (`peekWebSession`) does not load `buffer` (~10 KiB
 * gzip) up front. A browser has `crypto.getRandomValues` and nothing the session
 * loads reads a global `Buffer`. React Native still gets both before anything
 * else: `@oxy.so/services` imports core's root first (`registerPlatform`).
 *
 * Guard order when installing the shim:
 *
 *   1. A REAL `globalThis.crypto.getRandomValues` is used as-is (browsers, Node
 *      >= 20, modern Hermes). The shim is installed only when the host lacks it.
 *   2. React Native: `expo-crypto.getRandomBytes`, through the dependency-free
 *      `@oxy.so/protocol/random` entry.
 *
 * There is deliberately no `node:crypto` branch: every supported Node has a
 * global WebCrypto, and a `require('node:crypto')` here made web bundlers ship
 * Node's crypto, stream and buffer polyfills (~600 KB) to every browser.
 *
 * Like `./polyfill`, this module must import nothing that reaches a crypto
 * library (see the evaluation-order note there); `__tests__/polyfillOrder.test.ts`
 * guards it.
 */

import { getRandomBytesRN } from '@oxy.so/protocol/random';

const getGlobalObject = (): typeof globalThis => {
  if (typeof globalThis !== 'undefined') return globalThis;
  if (typeof global !== 'undefined') return global;
  if (typeof window !== 'undefined') return window as unknown as typeof globalThis;
  if (typeof self !== 'undefined') return self as unknown as typeof globalThis;
  return {} as typeof globalThis;
};

const globalObject = getGlobalObject();

type CryptoLike = {
  getRandomValues: <T extends ArrayBufferView>(array: T) => T;
};

const cryptoPolyfill: CryptoLike = {
  getRandomValues<T extends ArrayBufferView>(array: T): T {
    // React Native / Hermes (the one supported host without WebCrypto):
    // synchronous expo-crypto via @oxy.so/protocol's RN `platform/random`.
    const bytes = getRandomBytesRN(array.byteLength);
    const uint8View = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    uint8View.set(bytes);
    return array;
  },
};

// Only polyfill if crypto or crypto.getRandomValues is not available
if (typeof globalObject.crypto === 'undefined') {
  (globalObject as unknown as { crypto: CryptoLike }).crypto = cryptoPolyfill;
} else if (typeof globalObject.crypto.getRandomValues !== 'function') {
  (globalObject.crypto as CryptoLike).getRandomValues = cryptoPolyfill.getRandomValues;
}

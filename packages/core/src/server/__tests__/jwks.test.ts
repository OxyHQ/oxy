/**
 * The Oxy JWKS resolver: what it caches, how often it refreshes, what it refuses, and what it says when the key set
 * cannot be read (the last-known-good set for a bounded time, then "cannot say", never "no such key").
 */

import { generateKeyPairSync } from 'node:crypto';
import { createOxyJwksKeyResolver, JWKS_MAX_STALE_MS, OxyJwksUnavailableError } from '../jwks';

const KEY = generateKeyPairSync('ed25519');
const KEY_ID = 'cap-test-1';

describe('JWKS key resolver', () => {
  const jwk = { ...KEY.publicKey.export({ format: 'jwk' }), use: 'sig', alg: 'EdDSA', kid: KEY_ID };

  function fetchReturning(body: unknown) {
    return jest.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
  }

  it('resolves and caches a published Ed25519 key', async () => {
    const fetchImpl = fetchReturning({ keys: [jwk] });
    const resolve = createOxyJwksKeyResolver({
      jwksUrl: 'https://api.oxy.so/jwks',
      fetch: fetchImpl as never,
    });
    const key = await resolve(KEY_ID);
    expect(key?.asymmetricKeyType).toBe('ed25519');
    expect(key?.export({ format: 'jwk' })).toEqual(KEY.publicKey.export({ format: 'jwk' }));
    await resolve(KEY_ID);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rate-limits refreshes caused by unknown key ids', async () => {
    let clock = 0;
    const fetchImpl = fetchReturning({ keys: [jwk] });
    const resolve = createOxyJwksKeyResolver({
      jwksUrl: 'https://api.oxy.so/jwks',
      fetch: fetchImpl as never,
      clock: () => clock,
    });
    for (let i = 0; i < 10; i += 1) expect(await resolve(`forged-${i}`)).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    clock += 61_000;
    await resolve('forged-late');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('never accepts a key set that publishes private material', async () => {
    const privateJwk = {
      ...KEY.privateKey.export({ format: 'jwk' }),
      use: 'sig',
      alg: 'EdDSA',
      kid: KEY_ID,
    };
    const resolve = createOxyJwksKeyResolver({
      jwksUrl: 'https://api.oxy.so/jwks',
      fetch: fetchReturning({ keys: [privateJwk] }) as never,
    });
    await expect(resolve(KEY_ID)).rejects.toBeInstanceOf(OxyJwksUnavailableError);
  });

  describe('when the key set cannot be read', () => {
    const MINUTE = 60_000;

    /** A JWKS that answers until `down` is set, then fails as an outage does. */
    function flakyJwks() {
      const state = { down: false };
      const fetchImpl = jest.fn(async () => {
        if (state.down) throw new Error('connect ECONNREFUSED');
        return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
      });
      return { state, fetchImpl };
    }

    it('is "cannot say" (OxyJwksUnavailableError) before any set was read, never "no such key"', async () => {
      const { state, fetchImpl } = flakyJwks();
      state.down = true;
      const resolve = createOxyJwksKeyResolver({
        jwksUrl: 'https://api.oxy.so/jwks',
        fetch: fetchImpl as never,
      });
      await expect(resolve(KEY_ID)).rejects.toBeInstanceOf(OxyJwksUnavailableError);
      await expect(resolve(KEY_ID)).rejects.toThrow('cannot be read');
    });

    it('serves the last-known-good key past the cache window, up to its bound, then is "cannot say"', async () => {
      let clock = 0;
      const { state, fetchImpl } = flakyJwks();
      const resolve = createOxyJwksKeyResolver({
        jwksUrl: 'https://api.oxy.so/jwks',
        fetch: fetchImpl as never,
        clock: () => clock,
      });
      expect(await resolve(KEY_ID)).toBeDefined();
      state.down = true;
      clock += 10 * MINUTE;
      expect(await resolve(KEY_ID)).toBeDefined();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      clock = JWKS_MAX_STALE_MS - 1;
      expect(await resolve(KEY_ID)).toBeDefined();
      clock = JWKS_MAX_STALE_MS + 1;
      await expect(resolve(KEY_ID)).rejects.toBeInstanceOf(OxyJwksUnavailableError);
      // The set comes back: served again, and the bound starts over.
      state.down = false;
      clock += 10_000;
      expect(await resolve(KEY_ID)).toBeDefined();
    });

    it('a key id the last-known-good set lacks is "cannot say" during an outage (a rotated key), not invalid', async () => {
      let clock = 0;
      const { state, fetchImpl } = flakyJwks();
      const resolve = createOxyJwksKeyResolver({
        jwksUrl: 'https://api.oxy.so/jwks',
        fetch: fetchImpl as never,
        clock: () => clock,
      });
      await resolve(KEY_ID);
      // A fresh set answers for unknown ids: no such key.
      expect(await resolve('rotated-in')).toBeUndefined();
      state.down = true;
      clock += 10 * MINUTE;
      await expect(resolve('rotated-in')).rejects.toBeInstanceOf(OxyJwksUnavailableError);
    });

    it('retries a failed read at most every five seconds, not once per request', async () => {
      let clock = 0;
      const { state, fetchImpl } = flakyJwks();
      const resolve = createOxyJwksKeyResolver({
        jwksUrl: 'https://api.oxy.so/jwks',
        fetch: fetchImpl as never,
        clock: () => clock,
      });
      await resolve(KEY_ID);
      state.down = true;
      clock += 10 * MINUTE;
      for (let i = 0; i < 20; i += 1) expect(await resolve(KEY_ID)).toBeDefined();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      clock += 5_000;
      await resolve(KEY_ID);
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    });
  });
});

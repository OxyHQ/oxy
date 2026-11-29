import crypto from 'node:crypto';
import { signRequest, verifyHttpSignature } from '../httpSignature';
import {
  createMemoryPublicKeyCache,
  createPublicKeyReader,
  type PublicKeyCache,
  type PublicKeyReaderConfig,
} from '../node/publicKeyReader';
import { createSignedFetch } from '../node/signedFetch';

/** Reading a signer's key for verification: ownership checked, nothing stored. */

const pair = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), privateKey };
};
const CURRENT = pair();
const ROTATED = pair();

const ACTOR = 'https://remote.example/users/alice';
const KEY_ID = `${ACTOR}#main-key`;

function actorDocument(
  id = ACTOR,
  keyId = `${id}#main-key`,
  pem = CURRENT.pem,
): Record<string, unknown> {
  return {
    id,
    type: 'Person',
    inbox: `${id}/inbox`,
    publicKey: { id: keyId, owner: id, publicKeyPem: pem },
  };
}

type Served = Record<string, unknown> | (() => Response | Promise<Response>);

function ap(document: unknown, contentType = 'application/activity+json'): Response {
  return new Response(JSON.stringify(document), {
    status: 200,
    headers: { 'content-type': contentType },
  });
}

function redirect(location: string): () => Response {
  return () => new Response(null, { status: 302, headers: { location } });
}

function makeReader(
  documents: Record<string, Served>,
  config: Partial<PublicKeyReaderConfig> = {},
) {
  const fetched: string[] = [];
  const reader = createPublicKeyReader({
    // The real signed fetch over a fake single hop, so redirect handling is the one shipped.
    signedFetch: createSignedFetch({
      sign: async () => 'signature',
      getInstanceKeyId: async () => 'https://local.example/ap/users/instance#main-key',
      userAgent: 'test',
      fetchSingleHop: async (url) => {
        fetched.push(url);
        const served = documents[url];
        if (!served) return new Response('not found', { status: 404 });
        return typeof served === 'function' ? served() : ap(served);
      },
    }),
    isBlockedDomain: (host) => host === 'blocked.example',
    ...config,
  });
  return { reader, fetched };
}

afterEach(() => {
  jest.useRealTimers();
});

describe('createPublicKeyReader — ownership', () => {
  it('reads a fragment keyId from the actor document, once', async () => {
    const { reader, fetched } = makeReader({ [ACTOR]: actorDocument() });
    await expect(reader.fetchPublicKey(KEY_ID)).resolves.toEqual({
      publicKeyPem: CURRENT.pem,
      actorUri: ACTOR,
    });
    expect(fetched).toEqual([ACTOR]);
  });

  it('GoToSocial: reads the key document, then its owner', async () => {
    const keyId = `${ACTOR}/main-key`;
    const stub = { id: ACTOR, type: 'Person', publicKey: actorDocument(ACTOR, keyId).publicKey };
    const { reader, fetched } = makeReader({
      [keyId]: stub,
      [ACTOR]: actorDocument(ACTOR, keyId),
    });
    await expect(reader.fetchPublicKey(keyId)).resolves.toMatchObject({ actorUri: ACTOR });
    expect(fetched).toEqual([keyId, ACTOR]);
  });

  it('takes the actor URI itself as a keyId', async () => {
    const { reader } = makeReader({ [ACTOR]: actorDocument() });
    await expect(reader.fetchPublicKey(ACTOR)).resolves.toMatchObject({ actorUri: ACTOR });
  });

  it('picks the named key out of a list', async () => {
    const document = {
      ...actorDocument(),
      publicKey: [
        { id: `${ACTOR}#old`, owner: ACTOR, publicKeyPem: ROTATED.pem },
        { id: KEY_ID, owner: ACTOR, publicKeyPem: CURRENT.pem },
      ],
    };
    const { reader } = makeReader({ [ACTOR]: document });
    await expect(reader.fetchPublicKey(KEY_ID)).resolves.toMatchObject({
      publicKeyPem: CURRENT.pem,
    });
  });

  it('picks the named key out of a list when the actor URI is the keyId', async () => {
    const document = {
      ...actorDocument(),
      publicKey: [
        { id: `${ACTOR}#main-key`, owner: ACTOR, publicKeyPem: CURRENT.pem },
        { id: `${ACTOR}#other`, owner: ACTOR, publicKeyPem: ROTATED.pem },
      ],
    };
    const { reader } = makeReader({ [ACTOR]: document });
    await expect(reader.fetchPublicKey(ACTOR)).resolves.toEqual({
      publicKeyPem: CURRENT.pem,
      actorUri: ACTOR,
    });
  });

  it('reads a key document that lists its keys', async () => {
    const keyId = `${ACTOR}/main-key`;
    const listed = { ...actorDocument(), publicKey: [actorDocument(ACTOR, keyId).publicKey] };
    const { reader } = makeReader({ [keyId]: listed, [ACTOR]: listed });
    await expect(reader.fetchPublicKey(keyId)).resolves.toMatchObject({ actorUri: ACTOR });
  });

  it('follows a redirect within the origin to the actor that identifies itself there', async () => {
    const old = 'https://remote.example/@alice';
    const { reader } = makeReader({
      [old]: redirect(ACTOR),
      [ACTOR]: actorDocument(ACTOR, `${old}#main-key`),
    });
    await expect(reader.fetchPublicKey(`${old}#main-key`)).resolves.toMatchObject({
      actorUri: ACTOR,
    });
  });

  const OTHER = 'https://remote.example/users/bob';
  const COPY = 'https://remote.example/media/copy.json';
  const AWAY = 'https://other.example/users/alice';
  const WWW = 'https://www.remote.example/users/alice';

  it.each<[string, Record<string, Served>]>([
    ['the actor publishes another keyId', { [ACTOR]: actorDocument(ACTOR, `${ACTOR}#other`) }],
    ['the actor publishes no key', { [ACTOR]: { id: ACTOR, type: 'Person' } }],
    [
      'the key names another owner',
      {
        [ACTOR]: {
          id: ACTOR,
          publicKey: { id: KEY_ID, owner: OTHER, publicKeyPem: CURRENT.pem },
        },
      },
    ],
    ['the PEM does not parse', { [ACTOR]: actorDocument(ACTOR, KEY_ID, 'not a key') }],
    ['the actor is on another origin', { [ACTOR]: actorDocument(AWAY, KEY_ID) }],
    [
      'a redirect leaves the origin',
      { [ACTOR]: redirect(AWAY), [AWAY]: actorDocument(ACTOR, KEY_ID) },
    ],
    [
      'a redirect moves to the www host',
      { [ACTOR]: redirect(WWW), [WWW]: actorDocument(WWW, KEY_ID) },
    ],
    [
      'the served document claims an id that does not serve it back',
      { [ACTOR]: actorDocument(OTHER, KEY_ID) },
    ],
    [
      'a redirect serves a copy under another URL',
      { [ACTOR]: redirect(COPY), [COPY]: actorDocument(ACTOR, KEY_ID) },
    ],
    [
      'the response is not an ActivityPub media type',
      { [ACTOR]: () => ap(actorDocument(), 'application/json') },
    ],
    ['the document is too large', { [ACTOR]: { ...actorDocument(), summary: 'x'.repeat(2048) } }],
    ['the actor is gone', { [ACTOR]: () => new Response(null, { status: 410 }) }],
  ])('returns no key when %s', async (_name, documents) => {
    const { reader } = makeReader(documents, { maxDocumentBytes: 1500 });
    await expect(reader.fetchPublicKey(KEY_ID)).resolves.toBeNull();
  });

  it('does not request another origin', async () => {
    const { reader, fetched } = makeReader({ [ACTOR]: redirect(AWAY) });
    await reader.fetchPublicKey(KEY_ID);
    expect(fetched).toEqual([ACTOR]);
  });

  it('refuses a key document naming an owner on another origin', async () => {
    const keyId = `${ACTOR}/main-key`;
    const { reader, fetched } = makeReader({
      [keyId]: { id: keyId, owner: AWAY, publicKeyPem: CURRENT.pem },
    });
    await expect(reader.fetchPublicKey(keyId)).resolves.toBeNull();
    expect(fetched).toEqual([keyId]);
  });

  it.each([
    'https://blocked.example/users/x#main-key',
    'https://user:secret@remote.example/users/alice#main-key',
    'ftp://remote.example/key',
    'acct:alice@remote.example',
    'not a url',
    `https://remote.example/${'x'.repeat(3000)}`,
  ])('requests nothing for %s', async (keyId) => {
    const { reader, fetched } = makeReader({});
    await expect(reader.fetchPublicKey(keyId)).resolves.toBeNull();
    expect(fetched).toEqual([]);
  });

  it('gives up at the deadline on a transport that never answers', async () => {
    const reader = createPublicKeyReader({
      signedFetch: () => new Promise<Response>(() => {}),
      isBlockedDomain: () => false,
      timeoutMs: 20,
    });
    await expect(reader.fetchPublicKey(KEY_ID)).resolves.toBeNull();
  });

  it('gives up at the deadline on a body that never ends', async () => {
    const { reader } = makeReader(
      {
        [ACTOR]: () =>
          new Response(new ReadableStream({ start() {} }), {
            status: 200,
            headers: { 'content-type': 'application/activity+json' },
          }),
      },
      { timeoutMs: 20 },
    );
    await expect(reader.fetchPublicKey(KEY_ID)).resolves.toBeNull();
  });
});

describe('createPublicKeyReader — cache', () => {
  it('never returns a replaced key again, even once the newer read has expired', async () => {
    jest.useFakeTimers({ now: Date.now(), doNotFake: ['nextTick', 'setImmediate'] });
    const documents: Record<string, Served> = {
      [ACTOR]: actorDocument(ACTOR, KEY_ID, ROTATED.pem),
    };
    const { reader } = makeReader(documents);
    await reader.fetchPublicKey(KEY_ID);

    documents[ACTOR] = actorDocument();
    jest.setSystemTime(Date.now() + 61_000);
    await reader.fetchPublicKey(KEY_ID, { refresh: true });

    jest.setSystemTime(Date.now() + 2 * 60 * 60 * 1000);
    await expect(reader.fetchPublicKey(KEY_ID)).resolves.toMatchObject({
      publicKeyPem: CURRENT.pem,
    });

    delete documents[ACTOR];
    jest.setSystemTime(Date.now() + 2 * 60 * 60 * 1000);
    await expect(reader.fetchPublicKey(KEY_ID)).resolves.toBeNull();
  });

  it('does not restore a key replaced while a failing re-read was under way', async () => {
    const cache = createMemoryPublicKeyCache();
    const entry = (publicKeyPem: string, checkedAt: number) => ({
      key: { publicKeyPem, actorUri: ACTOR },
      checkedAt,
      expiresAt: Date.now() + 3_600_000,
    });
    await cache.set(KEY_ID, entry(ROTATED.pem, Date.now() - 120_000));
    const { reader } = makeReader(
      {
        [ACTOR]: async () => {
          // Another task sharing the cache reads the new key first.
          await cache.set(KEY_ID, entry(CURRENT.pem, Date.now()));
          return new Response(null, { status: 503 });
        },
      },
      { cache },
    );
    await reader.fetchPublicKey(KEY_ID, { refresh: true });
    await expect(reader.fetchPublicKey(KEY_ID)).resolves.toMatchObject({
      publicKeyPem: CURRENT.pem,
    });
  });

  it('shares one lookup between concurrent signatures and remembers it', async () => {
    const { reader, fetched } = makeReader({ [ACTOR]: actorDocument() });
    await Promise.all([reader.fetchPublicKey(KEY_ID), reader.fetchPublicKey(KEY_ID)]);
    await reader.fetchPublicKey(KEY_ID);
    expect(fetched).toEqual([ACTOR]);
  });

  it('remembers a failure for a minute', async () => {
    jest.useFakeTimers({ now: Date.now(), doNotFake: ['nextTick', 'setImmediate'] });
    const { reader, fetched } = makeReader({});
    await reader.fetchPublicKey(KEY_ID);
    await reader.fetchPublicKey(KEY_ID);
    await reader.fetchPublicKey(KEY_ID, { refresh: true });
    expect(fetched).toHaveLength(1);
    jest.setSystemTime(Date.now() + 61_000);
    await reader.fetchPublicKey(KEY_ID);
    expect(fetched).toHaveLength(2);
  });

  it('re-reads a rotated key at most once a minute, and keeps it when a re-read fails', async () => {
    jest.useFakeTimers({ now: Date.now(), doNotFake: ['nextTick', 'setImmediate'] });
    const documents: Record<string, Served> = { [ACTOR]: actorDocument() };
    const { reader, fetched } = makeReader(documents);
    await reader.fetchPublicKey(KEY_ID);

    documents[ACTOR] = actorDocument(ACTOR, KEY_ID, ROTATED.pem);
    await expect(reader.fetchPublicKey(KEY_ID, { refresh: true })).resolves.toMatchObject({
      publicKeyPem: CURRENT.pem,
    });
    expect(fetched).toHaveLength(1);

    jest.setSystemTime(Date.now() + 61_000);
    await expect(reader.fetchPublicKey(KEY_ID, { refresh: true })).resolves.toMatchObject({
      publicKeyPem: ROTATED.pem,
    });

    delete documents[ACTOR];
    jest.setSystemTime(Date.now() + 61_000);
    await expect(reader.fetchPublicKey(KEY_ID, { refresh: true })).resolves.toBeNull();
    await expect(reader.fetchPublicKey(KEY_ID)).resolves.toMatchObject({
      publicKeyPem: ROTATED.pem,
    });
    expect(fetched).toHaveLength(3);
  });

  it("uses the caller's cache", async () => {
    const memory = createMemoryPublicKeyCache();
    const writes: string[] = [];
    const cache: PublicKeyCache = {
      get: async (keyId) => memory.get(keyId),
      set: async (keyId, entry) => {
        writes.push(keyId);
        await memory.set(keyId, entry);
      },
    };
    const first = makeReader({ [ACTOR]: actorDocument() }, { cache });
    await first.reader.fetchPublicKey(KEY_ID);
    const second = makeReader({}, { cache });
    await expect(second.reader.fetchPublicKey(KEY_ID)).resolves.toMatchObject({ actorUri: ACTOR });
    expect(second.fetched).toEqual([]);
    expect(writes).toEqual([KEY_ID]);
  });

  it('works through a cache that throws', async () => {
    const { reader } = makeReader(
      { [ACTOR]: actorDocument() },
      {
        cache: {
          get: () => {
            throw new Error('down');
          },
          set: async () => {
            throw new Error('down');
          },
        },
      },
    );
    await expect(reader.fetchPublicKey(KEY_ID)).resolves.toMatchObject({ actorUri: ACTOR });
  });

  it('bounds the in-memory cache, dropping the oldest and the expired', async () => {
    const cache = createMemoryPublicKeyCache(2);
    const entry = { key: null, checkedAt: Date.now(), expiresAt: Date.now() + 1000 };
    cache.set('a', entry);
    cache.set('b', entry);
    cache.set('c', entry);
    cache.set('d', { ...entry, expiresAt: Date.now() - 1 });
    expect([cache.get('a'), cache.get('b'), cache.get('c'), cache.get('d')]).toEqual([
      undefined,
      undefined,
      entry,
      undefined,
    ]);
  });
});

describe('createPublicKeyReader — with verifyHttpSignature', () => {
  it('verifies a delivery from an actor nobody has stored', async () => {
    const { reader } = makeReader({ [ACTOR]: actorDocument() });
    const body = JSON.stringify({ type: 'Like', actor: ACTOR });
    const headers = await signRequest(
      async (_keyId, signingString) =>
        crypto.sign('sha256', Buffer.from(signingString), CURRENT.privateKey).toString('base64'),
      KEY_ID,
      'POST',
      'https://local.example/ap/inbox',
      body,
    );
    const lowered = Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
    );
    await expect(
      verifyHttpSignature(
        {
          method: 'POST',
          path: '/ap/inbox',
          headers: { ...lowered, 'content-type': 'application/activity+json' },
          body,
        },
        reader.fetchPublicKey,
        { signaturePolicy: { mode: 'enforce', expectedHosts: ['local.example'] } },
      ),
    ).resolves.toEqual({ verified: true, actorUri: ACTOR, violations: [] });
  });
});

import crypto from 'node:crypto';
import { signRequest, verifyHttpSignature } from '../httpSignature';
import {
  createActorResolver,
  type FederatedActorRecordBase,
  type FederatedActorUpsert,
} from '../node/actorResolver';

/**
 * Which actor owns a keyId (OxyHQ/oxy#2366).
 *
 * The resolver used to take the keyId minus its `#fragment` as the actor. That is
 * Mastodon's shape and most servers copy it, but GoToSocial's keyId is a PATH,
 * `<actor>/main-key`: the "actor" fetched was the key document, a stub with no
 * inbox, so every GoToSocial activity was refused with a 401. The key document
 * is now read for its owner, and the owner is believed only when its own actor
 * document publishes the key.
 *
 * Each fixture is the shape the server really serves (keyId + documents).
 */

interface TestActor extends FederatedActorRecordBase {
  uri: string;
}

interface Rig {
  resolver: ReturnType<typeof createActorResolver<TestActor>>;
  fetched: string[];
  actors: Map<string, TestActor>;
}

function actorDocument(id: string, keyId: string, pem: string): Record<string, unknown> {
  return {
    '@context': ['https://www.w3.org/ns/activitystreams', 'https://w3id.org/security/v1'],
    id,
    type: 'Person',
    preferredUsername: id.split('/').filter(Boolean).pop(),
    inbox: `${id.replace(/\/$/, '')}/inbox`,
    publicKey: { id: keyId, owner: id, publicKeyPem: pem },
  };
}

function makeRig(documents: Record<string, Record<string, unknown>>): Rig {
  const fetched: string[] = [];
  const actors = new Map<string, TestActor>();
  const resolver = createActorResolver<TestActor>({
    federationEnabled: true,
    signedFetch: async (url) => {
      fetched.push(url);
      // A fragment never reaches the wire.
      const document = documents[url.replace(/#.*$/, '')];
      return document
        ? new Response(JSON.stringify(document), { status: 200 })
        : new Response('not found', { status: 404 });
    },
    fetchWebFinger: async () => null,
    isBlockedDomain: (host) => host === 'blocked.example',
    normalizeFederatedAcct: (acct) => acct,
    domainFromAcct: (acct) => acct.split('@')[1],
    firstStringUrl: () => undefined,
    store: {
      findActorByUri: async (uri) => actors.get(uri) ?? null,
      upsertActor: async (uri, update: FederatedActorUpsert) => {
        const row: TestActor = {
          uri,
          acct: update.acct,
          publicKeyPem: update.publicKeyPem,
          publicKeyId: update.publicKeyId,
          lastFetchedAt: update.lastFetchedAt,
        };
        actors.set(uri, row);
        return row;
      },
      findActorByPublicKeyId: async (keyId) =>
        [...actors.values()].find((actor) => actor.publicKeyId === keyId) ?? null,
      setActorOxyUserId: async () => {},
      tombstoneActor: async () => null,
    },
    identity: { resolveExternalUser: async () => null, reportActorGone: async () => 'archived' },
    text: {
      inlineField: (value) => (typeof value === 'string' ? value : ''),
      inlineDisplayName: (raw) => raw,
      sanitizeFieldValue: (html) => html,
      htmlToPlainText: (html) => html,
    },
    logger: { info: () => {}, warn: () => {} },
  });
  return { resolver, fetched, actors };
}

/** Servers whose keyId is `<actor>#<fragment>`: the actor is read, nothing else. */
const FRAGMENT_SHAPES: Array<{ server: string; actor: string; keyId: string }> = [
  {
    server: 'Mastodon',
    actor: 'https://mastodon.example/users/alice',
    keyId: 'https://mastodon.example/users/alice#main-key',
  },
  {
    server: 'Misskey / Sharkey',
    actor: 'https://misskey.example/users/9x2k7q1abc',
    keyId: 'https://misskey.example/users/9x2k7q1abc#main-key',
  },
  {
    server: 'Pleroma / Akkoma',
    actor: 'https://akkoma.example/users/alice',
    keyId: 'https://akkoma.example/users/alice#main-key',
  },
  {
    server: 'PeerTube',
    actor: 'https://peertube.example/accounts/alice',
    keyId: 'https://peertube.example/accounts/alice#main-key',
  },
  {
    server: 'Lemmy',
    actor: 'https://lemmy.example/u/alice',
    keyId: 'https://lemmy.example/u/alice#main-key',
  },
  {
    server: 'Threads',
    actor: 'https://threads.example/ap/users/17841400000000000/',
    keyId: 'https://threads.example/ap/users/17841400000000000/#main-key',
  },
];

describe('fetchPublicKey — the owner of every real keyId shape', () => {
  it.each(FRAGMENT_SHAPES)(
    '$server: the keyId is a fragment of the actor, which is read directly',
    async ({ actor, keyId }) => {
      const rig = makeRig({ [actor]: actorDocument(actor, keyId, `PEM ${actor}`) });
      await expect(rig.resolver.fetchPublicKey(keyId)).resolves.toEqual({
        publicKeyPem: `PEM ${actor}`,
        actorUri: actor,
      });
      expect(rig.fetched).toEqual([actor]);
    },
  );

  it('GoToSocial: the keyId is a path, so the key document names the owner', async () => {
    const actor = 'https://gts.example/users/fedqa';
    const keyId = `${actor}/main-key`;
    const rig = makeRig({
      // What GoToSocial serves at the keyId: a stub `Person` with the key and no inbox.
      [keyId]: {
        '@context': ['https://w3id.org/security/v1', 'https://www.w3.org/ns/activitystreams'],
        id: actor,
        type: 'Person',
        preferredUsername: 'fedqa',
        publicKey: { id: keyId, owner: actor, publicKeyPem: 'STUB PEM' },
      },
      [actor]: actorDocument(actor, keyId, 'GTS PEM'),
    });

    await expect(rig.resolver.fetchPublicKey(keyId)).resolves.toEqual({
      publicKeyPem: 'GTS PEM',
      actorUri: actor,
    });
    expect(rig.fetched).toEqual([keyId, actor]);

    // The stored actor now answers for the keyId: nothing is fetched again.
    rig.fetched.length = 0;
    await expect(rig.resolver.fetchPublicKey(keyId)).resolves.toEqual({
      publicKeyPem: 'GTS PEM',
      actorUri: actor,
    });
    expect(rig.fetched).toEqual([]);
  });

  it('a bare Key document names its owner', async () => {
    const actor = 'https://keys.example/people/alice';
    const keyId = 'https://keys.example/keys/alice-1';
    const rig = makeRig({
      [keyId]: { id: keyId, type: 'CryptographicKey', owner: actor, publicKeyPem: 'KEY PEM' },
      [actor]: actorDocument(actor, keyId, 'ACTOR PEM'),
    });
    await expect(rig.resolver.fetchPublicKey(keyId)).resolves.toEqual({
      publicKeyPem: 'ACTOR PEM',
      actorUri: actor,
    });
  });

  it('a keyId that is the actor URI itself is that actor', async () => {
    const actor = 'https://plain.example/accounts/alice';
    const rig = makeRig({ [actor]: actorDocument(actor, `${actor}#main-key`, 'PEM') });
    await expect(rig.resolver.fetchPublicKey(actor)).resolves.toEqual({
      publicKeyPem: 'PEM',
      actorUri: actor,
    });
  });

  it('concurrent signatures with one keyId fetch its key document once', async () => {
    const actor = 'https://gts.example/users/busy';
    const keyId = `${actor}/main-key`;
    const rig = makeRig({
      [keyId]: { id: actor, type: 'Person', publicKey: { id: keyId, owner: actor } },
      [actor]: actorDocument(actor, keyId, 'PEM'),
    });
    await Promise.all([rig.resolver.fetchPublicKey(keyId), rig.resolver.fetchPublicKey(keyId)]);
    expect(rig.fetched.filter((url) => url === keyId)).toHaveLength(1);
  });
});

describe('fetchPublicKey — a key is never believed without its owner', () => {
  it('refuses a key whose named owner publishes a different key (forged owner)', async () => {
    const victim = 'https://gts.example/users/alice';
    const keyId = 'https://gts.example/users/mallory/main-key';
    const rig = makeRig({
      // Mallory's key document claims Alice as its owner...
      [keyId]: {
        id: 'https://gts.example/users/mallory',
        type: 'Person',
        publicKey: { id: keyId, owner: victim, publicKeyPem: 'MALLORY PEM' },
      },
      // ...but Alice publishes her own key, not Mallory's.
      [victim]: actorDocument(victim, `${victim}/main-key`, 'ALICE PEM'),
    });
    await expect(rig.resolver.fetchPublicKey(keyId)).resolves.toBeNull();
  });

  it('refuses an owner on another origin without fetching it', async () => {
    const victim = 'https://victim.example/users/alice';
    const keyId = 'https://evil.example/users/x/main-key';
    const rig = makeRig({
      [keyId]: { id: 'https://evil.example/users/x', publicKey: { id: keyId, owner: victim } },
      [victim]: actorDocument(victim, keyId, 'ALICE PEM'),
    });
    await expect(rig.resolver.fetchPublicKey(keyId)).resolves.toBeNull();
    expect(rig.fetched).toEqual([keyId]);
  });

  it('refuses a key document that describes some other key', async () => {
    const actor = 'https://gts.example/users/alice';
    const keyId = `${actor}/main-key`;
    const rig = makeRig({
      [keyId]: { id: actor, publicKey: { id: `${actor}/other-key`, owner: actor } },
      [actor]: actorDocument(actor, keyId, 'PEM'),
    });
    await expect(rig.resolver.fetchPublicKey(keyId)).resolves.toBeNull();
    expect(rig.fetched).toEqual([keyId]);
  });

  it('refuses a key document that cannot be fetched, and does not ask again at once', async () => {
    const keyId = 'https://gone.example/users/alice/main-key';
    const rig = makeRig({});
    await expect(rig.resolver.fetchPublicKey(keyId)).resolves.toBeNull();
    await expect(rig.resolver.fetchPublicKey(keyId)).resolves.toBeNull();
    expect(rig.fetched).toEqual([keyId]);
  });

  it('does not fetch a key document on a blocked host', async () => {
    const rig = makeRig({});
    await expect(
      rig.resolver.fetchPublicKey('https://blocked.example/users/x/main-key'),
    ).resolves.toBeNull();
    expect(rig.fetched).toEqual([]);
  });

  it('on refresh, refuses an owner that no longer publishes the key', async () => {
    const actor = 'https://gts.example/users/rotated';
    const keyId = `${actor}/main-key`;
    const documents: Record<string, Record<string, unknown>> = {
      [keyId]: { id: actor, publicKey: { id: keyId, owner: actor } },
      [actor]: actorDocument(actor, keyId, 'OLD PEM'),
    };
    const rig = makeRig(documents);
    await expect(rig.resolver.fetchPublicKey(keyId)).resolves.toMatchObject({
      publicKeyPem: 'OLD PEM',
    });
    // The actor moves to a new keyId; the old one must stop verifying.
    documents[actor] = actorDocument(actor, `${actor}/main-key-2`, 'NEW PEM');
    const stored = rig.actors.get(actor);
    if (stored) stored.lastFetchedAt = new Date(0);
    await expect(rig.resolver.fetchPublicKey(keyId, { refresh: true })).resolves.toBeNull();
  });
});

describe('verifyHttpSignature — a GoToSocial delivery end to end', () => {
  it('accepts a POST signed with a path keyId and attributes it to the owner', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const actor = 'https://gts.example/users/fedqa';
    const keyId = `${actor}/main-key`;
    const rig = makeRig({
      [keyId]: {
        id: actor,
        type: 'Person',
        publicKey: { id: keyId, owner: actor, publicKeyPem: pem },
      },
      [actor]: actorDocument(actor, keyId, pem),
    });

    const body = JSON.stringify({
      type: 'Follow',
      actor,
      object: 'https://mention.earth/ap/users/qa',
    });
    const headers = await signRequest(
      async (_keyId, signingString) =>
        crypto.createSign('sha256').update(signingString).sign(privateKey, 'base64'),
      keyId,
      'POST',
      'https://mention.earth/ap/inbox',
      body,
    );
    const request = {
      method: 'POST',
      path: '/ap/inbox',
      headers: {
        ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
        'content-type': 'application/activity+json',
      },
      body,
    };

    await expect(
      verifyHttpSignature(request, (id, options) => rig.resolver.fetchPublicKey(id, options)),
    ).resolves.toEqual({ verified: true, actorUri: actor });

    // The date and digest checks still apply to it.
    await expect(
      verifyHttpSignature({ ...request, body: `${body} ` }, (id) =>
        rig.resolver.fetchPublicKey(id),
      ),
    ).resolves.toMatchObject({ verified: false, reason: 'digest-mismatch' });
  });
});

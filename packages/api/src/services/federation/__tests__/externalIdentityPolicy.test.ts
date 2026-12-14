import {
  deriveExternalActorProfile,
  fieldLink,
  identityLinks,
  normalizeExternalBio,
  pronounsFromFields,
  uniqueLinks,
} from '../externalIdentityPolicy';
import { federationBridges, identityDomainOfHost } from '../../../config/federationBridgePolicy';
import { BRIDGED_ACTOR_FIXTURES } from '../__fixtures__/bridgedActors';

const notice =
  "This account is a replica from Twitter. Its author can't see your replies. If you find this service useful, please consider supporting us via our Patreon.";
const actorUri = 'https://bird.makeup/users/jordievole';
const actor = {
  id: actorUri,
  preferredUsername: 'jordievole',
  type: 'Service',
  name: 'Jordi Évole',
  summary: `<p>Uno @delbarriotv@bird.makeup y de @lodeevole@bird.makeup</p><p>${notice}</p>`,
  attachment: [
    { name: 'Official', value: '<a href="https://twitter.com/jordievole" rel="me">Official</a>' },
  ],
};

describe('Oxy external identity policy', () => {
  it('normalizes the first-discovery regression while retaining transport provenance', () => {
    expect(deriveExternalActorProfile(actor, actorUri, 'jordievole@bird.makeup')).toMatchObject({
      username: 'jordievole@x.com',
      domain: 'x.com',
      transportAcct: 'jordievole@bird.makeup',
      actorUri,
      bio: 'Uno @delbarriotv@x.com y de @lodeevole@x.com',
    });
  });

  it('uses the same reviewed mechanism for every captured enabled bridge', () => {
    for (const fixture of BRIDGED_ACTOR_FIXTURES) {
      const result = deriveExternalActorProfile(
        {
          id: fixture.actorUri,
          preferredUsername: fixture.preferredUsername,
          name: fixture.preferredUsername,
          type: fixture.actorType,
          summary: fixture.bio,
          attachment: fixture.fields,
          alsoKnownAs: fixture.alsoKnownAs,
        },
        fixture.actorUri,
      );
      const expected = federationBridges.deriveNetworkIdentity(fixture);
      expect(result?.username).toBe(expected?.federatedUsername ?? fixture.acct.toLowerCase());
      expect(result?.domain).toBe(expected?.instanceDomain ?? fixture.host);
    }
  });

  it('reads a Bridgy Fed handle from its bsky.app url when the Web site field is absent', () => {
    const did = 'did:plc:s4olzoz523kbnoneduxwalrk';
    const uri = `https://bsky.brid.gy/ap/${did}`;
    const bridgy = {
      id: uri,
      type: 'Person',
      preferredUsername: 'canis55lupus.bsky.social',
      alsoKnownAs: [did],
      url: 'https://bsky.brid.gy/r/https://bsky.app/profile/canis55lupus.bsky.social',
    };
    expect(deriveExternalActorProfile(bridgy, uri)).toMatchObject({
      username: 'canis55lupus@bsky.social',
      domain: 'bsky.social',
      stableId: did,
    });
    // The url must name the actor itself, and the DID rule still binds.
    expect(
      deriveExternalActorProfile(
        { ...bridgy, url: 'https://bsky.brid.gy/r/https://bsky.app/profile/someone.else' },
        uri,
      ),
    ).toMatchObject({ domain: 'bsky.brid.gy' });
    expect(deriveExternalActorProfile({ ...bridgy, alsoKnownAs: [] }, uri)).toMatchObject({
      domain: 'bsky.brid.gy',
    });
  });

  it.each([
    ['Alice.BSKY.Social', 'alice@bsky.social'],
    ['Alice.Example.COM', 'alice.example.com@bsky.social'],
    ['SkyLee1.bsky.social', 'skylee1@bsky.social'],
  ])('derives a lowercase username for the Bridgy Fed Bluesky handle %s', (handle, expected) => {
    const did = 'did:plc:z72i7hdynmk6r22z27h6tvur';
    const uri = `https://bsky.brid.gy/ap/${did}`;
    const link = `<a href="https://bsky.app/profile/${handle}" rel="me">https://bsky.app/profile/${handle}</a>`;
    const profile = deriveExternalActorProfile(
      {
        id: uri,
        type: 'Person',
        preferredUsername: handle.toLowerCase(),
        alsoKnownAs: [did],
        attachment: [{ type: 'PropertyValue', name: 'Web site', value: link }],
      },
      uri,
    );
    expect(profile?.username).toBe(expected);
    expect(profile?.username).toBe(profile?.username.toLowerCase());
    expect(profile?.domain).toBe('bsky.social');
  });

  it('does not invent an X identity for the bridge administrator', () => {
    expect(
      deriveExternalActorProfile(
        { ...actor, attachment: [], type: 'Person', summary: 'Bridge administrator' },
        actorUri,
      ),
    ).toMatchObject({ username: 'jordievole@bird.makeup', bio: 'Bridge administrator' });
  });

  it('does not accept a caller-provided same-host username for another actor', () => {
    const uri = 'https://social.example/users/bob';
    expect(
      deriveExternalActorProfile(
        { id: uri, preferredUsername: 'bob' },
        uri,
        'alice@social.example',
      ),
    ).toMatchObject({ username: 'bob@social.example', transportAcct: 'bob@social.example' });
  });

  it('preserves prose and third-party mentions while qualifying bare and bridge mentions', () => {
    expect(
      normalizeExternalBio(
        'Mail nate@oxy.so; https://x.com/@name; ping @one and @two@bird.makeup or @three@other.example',
        'x.com',
        'bird.makeup',
      ),
    ).toBe(
      'Mail nate@oxy.so; https://x.com/@name; ping @one@x.com and @two@x.com or @three@other.example',
    );
  });

  it('does not strip similar author-written notices', () => {
    expect(
      deriveExternalActorProfile(
        { ...actor, summary: 'This account is a replica from Twitter. My own commentary.' },
        actorUri,
      )?.bio,
    ).toBe('This account is a replica from Twitter. My own commentary.');
  });

  it('canonicalizes native Threads domains while retaining immutable actor provenance', () => {
    const uri = 'https://www.threads.com/ap/users/123456789';
    expect(
      deriveExternalActorProfile(
        { id: uri, preferredUsername: 'alice', summary: 'Hello @bob' },
        uri,
      ),
    ).toMatchObject({
      username: 'alice@threads.net',
      domain: 'threads.net',
      transportAcct: 'alice@threads.com',
      actorUri: uri,
      stableId: uri,
      bio: 'Hello @bob@threads.net',
    });
  });

  it.each([
    'https://www.threads.net/ap/users/mosseri/',
    'https://threads.com/ap/users/name.with_1/',
  ])('retains the exact native AP URI %s as its source ID', (uri) => {
    expect(
      deriveExternalActorProfile({ id: uri, preferredUsername: 'mosseri' }, uri),
    ).toMatchObject({ actorUri: uri, stableId: uri, domain: 'threads.net' });
  });

  it.each([
    'https://threads.net.evil.test/ap/users/mosseri/',
    'https://threads.net/@mosseri',
    'https://threads.net/ap/users/mosseri/extra',
    'https://threads.net/ap/users/mosseri%2Fother',
    'https://threads.net/ap/users/mosseri/?owner=1',
    'https://threads.net/ap/users/mosseri/#owner',
    'https://threads.net:8443/ap/users/mosseri/',
  ])('does not assign native lineage to an unreviewed URI %s', (uri) => {
    expect(
      deriveExternalActorProfile({ id: uri, preferredUsername: 'mosseri' }, uri)?.stableId,
    ).toBeUndefined();
  });

  it.each([
    'http://threads.net/ap/users/mosseri/',
    'https://user:pass@threads.net/ap/users/mosseri/',
  ])('rejects an unsafe actor URI %s', (uri) => {
    expect(deriveExternalActorProfile({ id: uri, preferredUsername: 'mosseri' }, uri)).toBeNull();
  });

  it('rejects actor ID mismatch instead of promoting a requested native handle URI', () => {
    expect(
      deriveExternalActorProfile(
        { id: 'https://www.threads.net/ap/users/other/', preferredUsername: 'mosseri' },
        'https://www.threads.net/ap/users/mosseri/',
      ),
    ).toBeNull();
  });

  it('reads a single profile field, a single alias and an icon list', () => {
    const profile = deriveExternalActorProfile(
      {
        ...actor,
        attachment: actor.attachment[0],
        alsoKnownAs: 'https://old.example/users/jordievole',
        icon: [{ type: 'Image', url: { type: 'Link', href: 'https://bird.makeup/a.png' } }],
      },
      actorUri,
    );
    expect(profile).toMatchObject({
      username: 'jordievole@x.com',
      avatarUrl: 'https://bird.makeup/a.png',
    });
    expect(profile?.evidenceLinks).toContain('https://old.example/users/jordievole');
  });

  it('reads explicit rel=me claims, never ordinary links', () => {
    expect(
      identityLinks(
        "<a href='https://instagram.com/alice' rel='nofollow me'>one</a><a href='https://threads.net/@bob'>two</a>",
      ),
    ).toEqual(['https://instagram.com/alice']);
  });
});

describe('identityDomainOfHost', () => {
  it('names the network behind a bridge host, and nothing else', () => {
    expect(identityDomainOfHost('bird.makeup')).toBe('x.com');
    expect(identityDomainOfHost('KILOGRAM.makeup')).toBe('instagram.com');
    expect(identityDomainOfHost('bsky.brid.gy')).toBeUndefined();
    expect(identityDomainOfHost('mastodon.social')).toBeUndefined();
  });
});

describe('profile links of a source actor', () => {
  it('reads a link field as a link titled by the field name, the href of its anchor', () => {
    expect(
      fieldLink({ name: 'YouTube', value: '<a href="https://youtube.com/@x" rel="me">x</a>' }),
    ).toEqual({ title: 'YouTube', url: 'https://youtube.com/@x' });
  });

  it('reads a bare URL value, and refuses a link that is not https', () => {
    expect(fieldLink({ name: 'Site', value: 'https://example.test' })).toEqual({
      title: 'Site',
      url: 'https://example.test/',
    });
    expect(fieldLink({ name: 'Old', value: 'http://example.test' })).toBeNull();
    expect(fieldLink({ name: 'Pronouns', value: 'they/them' })).toBeNull();
  });

  it('reads a Pronouns field as the closed pair it names, and free text as unspecified', () => {
    expect(pronounsFromFields([{ name: 'Pronouns', value: 'They/Them' }])).toBe('they_them');
    expect(pronounsFromFields([{ name: 'pronouns:', value: ' she / her ' }])).toBe('she_her');
    expect(pronounsFromFields([{ name: 'Pronouns', value: 'whatever I like' }])).toBe(
      'unspecified',
    );
    expect(pronounsFromFields([{ name: 'Pronouns', value: 'constructor' }])).toBe('unspecified');
    expect(pronounsFromFields([{ name: 'Web', value: 'https://example.test' }])).toBeUndefined();
  });

  it('keeps one link per address, in the author’s order, up to the limit', () => {
    const many = Array.from({ length: 12 }, (_, index) => ({
      title: `L${index}`,
      url: `https://example.test/${index}`,
    }));
    const kept = uniqueLinks([many[0], many[0], ...many]);
    expect(kept).toHaveLength(10);
    expect(kept[0]).toEqual(many[0]);
  });

  it('carries the link fields of a profile as its links', () => {
    const profile = deriveExternalActorProfile(
      {
        ...actor,
        attachment: [
          { name: 'Web', value: '<a href="https://example.test/me">example.test/me</a>' },
          { name: 'Pronouns', value: 'they/them' },
        ],
      },
      actorUri,
    );
    expect(profile?.links).toEqual([{ title: 'Web', url: 'https://example.test/me' }]);
  });
});

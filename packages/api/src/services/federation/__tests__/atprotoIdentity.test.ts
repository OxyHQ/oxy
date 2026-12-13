import crypto from 'node:crypto';
import { generateSecp256k1KeyPair } from '@oxy.so/protocol/secp256k1';
import {
  isMentionHandle,
  MENTION_PDS_ENDPOINT,
  plcDataMatches,
  secp256k1DidKey,
} from '../atprotoIdentity.service';
import { atprotoKeyBoxReady, openRotationKey, sealRotationKey } from '../../../utils/atprotoKeyBox';

describe('secp256k1DidKey', () => {
  it('encodes a secp256k1 key as a did:key', () => {
    const { publicKey } = generateSecp256k1KeyPair();
    expect(secp256k1DidKey(publicKey)).toMatch(/^did:key:zQ3s[1-9A-HJ-NP-Za-km-z]+$/);
  });
});

describe('isMentionHandle', () => {
  it('accepts one label under mention.earth', () => {
    expect(isMentionHandle('nate.mention.earth')).toBe(true);
    expect(isMentionHandle('a-b-2.mention.earth')).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isMentionHandle('mention.earth')).toBe(false);
    expect(isMentionHandle('a.b.mention.earth')).toBe(false);
    expect(isMentionHandle('nate.bsky.social')).toBe(false);
    expect(isMentionHandle('-nate.mention.earth')).toBe(false);
  });
});

describe('plcDataMatches', () => {
  const rotationKey = 'did:key:zQ3shOxy';
  const data = {
    rotationKeys: [rotationKey, 'did:key:zQ3shPds'],
    alsoKnownAs: ['at://nate.mention.earth'],
    services: {
      atproto_pds: { type: 'AtprotoPersonalDataServer', endpoint: MENTION_PDS_ENDPOINT },
    },
  };

  it("accepts Oxy's key first, Mention's PDS and the handle", () => {
    expect(plcDataMatches(data, rotationKey, 'nate.mention.earth')).toBe(true);
  });

  it("refuses when Oxy's key is not first", () => {
    const swapped = { ...data, rotationKeys: ['did:key:zQ3shPds', rotationKey] };
    expect(plcDataMatches(swapped, rotationKey, 'nate.mention.earth')).toBe(false);
  });

  it('refuses another PDS or another handle', () => {
    const elsewhere = {
      ...data,
      services: {
        atproto_pds: { type: 'AtprotoPersonalDataServer', endpoint: 'https://bsky.social' },
      },
    };
    expect(plcDataMatches(elsewhere, rotationKey, 'nate.mention.earth')).toBe(false);
    expect(plcDataMatches(data, rotationKey, 'other.mention.earth')).toBe(false);
    expect(plcDataMatches({}, rotationKey, 'nate.mention.earth')).toBe(false);
  });
});

describe('atprotoKeyBox', () => {
  const original = process.env.ATPROTO_KEY_ENCRYPTION_KEY;
  afterEach(() => {
    if (original === undefined) delete process.env.ATPROTO_KEY_ENCRYPTION_KEY;
    else process.env.ATPROTO_KEY_ENCRYPTION_KEY = original;
  });

  it('is closed without a 32-byte key', () => {
    delete process.env.ATPROTO_KEY_ENCRYPTION_KEY;
    expect(atprotoKeyBoxReady()).toBe(false);
    expect(() => sealRotationKey('u1', 'ab')).toThrow(/ATPROTO_KEY_ENCRYPTION_KEY/);
    process.env.ATPROTO_KEY_ENCRYPTION_KEY = crypto.randomBytes(16).toString('base64');
    expect(atprotoKeyBoxReady()).toBe(false);
  });

  it("seals a key that opens only on the same account's row", () => {
    process.env.ATPROTO_KEY_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
    const { privateKey } = generateSecp256k1KeyPair();
    const sealed = sealRotationKey('u1', privateKey);
    expect(sealed).not.toContain(privateKey);
    expect(openRotationKey('u1', sealed)).toBe(privateKey);
    expect(() => openRotationKey('u2', sealed)).toThrow();
  });
});

/**
 * Company inbox address aliases: legal@ and support@ deliver to the oxy mailbox.
 */
import { RESERVED_USERNAMES } from '@oxy.so/contracts/client';
import {
  EMAIL_DOMAIN,
  extractAliasTag,
  extractUsername,
  INBOX_ADDRESS_ALIASES,
  resolveInboxUsername,
  SUPPORT_ADDRESS_LOCAL_PARTS,
  supportAddressOf,
} from '../email.config';

describe('INBOX_ADDRESS_ALIASES', () => {
  it('routes legal and support to the oxy mailbox', () => {
    expect(INBOX_ADDRESS_ALIASES).toEqual({ legal: 'oxy', support: 'oxy' });
  });

  it('keeps every alias local-part reserved, so a signup cannot take it', () => {
    for (const local of Object.keys(INBOX_ADDRESS_ALIASES)) {
      expect(RESERVED_USERNAMES.has(local)).toBe(true);
    }
  });
});

describe('supportAddressOf', () => {
  it('is the support address, whatever its plus-tag or case', () => {
    expect(supportAddressOf(`support@${EMAIL_DOMAIN}`)).toBe(`support@${EMAIL_DOMAIN}`);
    expect(supportAddressOf(`Support+Billing@${EMAIL_DOMAIN}`)).toBe(`support@${EMAIL_DOMAIN}`);
  });

  it('is null for every other address', () => {
    for (const address of [
      `legal@${EMAIL_DOMAIN}`,
      `oxy@${EMAIL_DOMAIN}`,
      `supports@${EMAIL_DOMAIN}`,
      'support@example.com',
      '',
    ]) {
      expect(supportAddressOf(address)).toBeNull();
    }
  });

  it('only forwards addresses a human mailbox also receives', () => {
    for (const local of SUPPORT_ADDRESS_LOCAL_PARTS) {
      expect(Object.keys(INBOX_ADDRESS_ALIASES)).toContain(local);
    }
  });
});

describe('resolveInboxUsername', () => {
  it('rewrites legal@ and support@ to oxy, including plus-tags and case', () => {
    expect(resolveInboxUsername(`legal@${EMAIL_DOMAIN}`)).toBe('oxy');
    expect(resolveInboxUsername(`support@${EMAIL_DOMAIN}`)).toBe('oxy');
    expect(resolveInboxUsername(`LEGAL@${EMAIL_DOMAIN.toUpperCase()}`)).toBe('oxy');
    expect(resolveInboxUsername(`legal+oss@${EMAIL_DOMAIN}`)).toBe('oxy');
    expect(resolveInboxUsername(`support+billing@${EMAIL_DOMAIN}`)).toBe('oxy');
  });

  it('leaves a regular username unchanged, including plus-tags', () => {
    expect(resolveInboxUsername(`nate@${EMAIL_DOMAIN}`)).toBe('nate');
    expect(resolveInboxUsername(`nate+shopping@${EMAIL_DOMAIN}`)).toBe('nate');
  });

  it('returns null for another domain or a malformed address', () => {
    expect(resolveInboxUsername('legal@example.com')).toBeNull();
    expect(resolveInboxUsername('not-an-address')).toBeNull();
    expect(resolveInboxUsername('')).toBeNull();
    expect(resolveInboxUsername(`@${EMAIL_DOMAIN}`)).toBeNull();
  });

  it('keeps the plus-tag on the original address, not the rewritten username', () => {
    expect(extractUsername(`legal+oss@${EMAIL_DOMAIN}`)).toBe('legal');
    expect(extractAliasTag(`legal+oss@${EMAIL_DOMAIN}`)).toBe('oss');
    expect(resolveInboxUsername(`legal+oss@${EMAIL_DOMAIN}`)).toBe('oxy');
  });
});

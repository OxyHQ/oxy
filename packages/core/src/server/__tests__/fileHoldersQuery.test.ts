/**
 * `verifyFileHoldersQuery`: the synchronous request Oxy sends a file-events
 * endpoint before its retention pass removes a cache file, signed exactly like
 * a file event.
 */
import { createHmac } from 'node:crypto';
import {
  FILE_HOLDERS_QUERY_EVENT_TYPE,
  FILE_HOLDERS_QUERY_MAX_IDS,
  FileHoldersQueryVerificationError,
  verifyFileHoldersQuery,
} from '../index';

const secret = 'whsec_test_secret';
const now = new Date('2026-12-02T02:00:00.000Z');
const t = Math.floor(now.getTime() / 1000);

const query = {
  id: 'fhq_1',
  type: FILE_HOLDERS_QUERY_EVENT_TYPE,
  occurredAt: now.toISOString(),
  namespace: '__federation_media_cache__',
  fileIds: ['file-1', 'file-2'],
};

function sign(body: string, timestamp = t, key = secret): string {
  return `t=${timestamp},v1=${createHmac('sha256', key).update(`${timestamp}.${body}`).digest('hex')}`;
}

describe('verifyFileHoldersQuery', () => {
  const body = JSON.stringify(query);

  it('returns the query for a valid signature (string, bytes, fetch Headers)', () => {
    expect(verifyFileHoldersQuery(body, { 'oxy-signature': sign(body) }, secret, { now })).toEqual(
      query,
    );
    expect(
      verifyFileHoldersQuery(
        new TextEncoder().encode(body),
        new Headers({ 'Oxy-Signature': sign(body) }),
        secret,
        { now },
      ).fileIds,
    ).toEqual(['file-1', 'file-2']);
  });

  it('drops duplicate ids', () => {
    const twice = JSON.stringify({ ...query, fileIds: ['a', 'a', 'b'] });
    expect(
      verifyFileHoldersQuery(twice, { 'oxy-signature': sign(twice) }, secret, { now }).fileIds,
    ).toEqual(['a', 'b']);
  });

  it.each([
    ['a wrong secret', (b: string) => sign(b, t, 'whsec_other')],
    ['a stale timestamp', (b: string) => sign(b, t - 301)],
    ['no signature', () => undefined],
  ])('refuses %s', (_label, header) => {
    const value = header(body);
    expect(() =>
      verifyFileHoldersQuery(body, value ? { 'oxy-signature': value } : {}, secret, { now }),
    ).toThrow(FileHoldersQueryVerificationError);
  });

  it('refuses an empty secret, even for a signed body', () => {
    expect(() =>
      verifyFileHoldersQuery(body, { 'oxy-signature': sign(body) }, '', { now }),
    ).toThrow('No signing secret configured');
  });

  it.each([
    ['another type', { ...query, type: 'file.deleted' }],
    ['another namespace', { ...query, namespace: '__federation_avatars__' }],
    ['no ids', { ...query, fileIds: [] }],
    ['a non-string id', { ...query, fileIds: ['a', 7] }],
    [
      'too many ids',
      {
        ...query,
        fileIds: Array.from({ length: FILE_HOLDERS_QUERY_MAX_IDS + 1 }, (_, i) => `f${i}`),
      },
    ],
  ])('refuses a signed body with %s', (_label, shape) => {
    const signed = JSON.stringify(shape);
    expect(() =>
      verifyFileHoldersQuery(signed, { 'oxy-signature': sign(signed) }, secret, { now }),
    ).toThrow('The body is not a holders query');
  });
});

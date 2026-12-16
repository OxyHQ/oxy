/**
 * The holders query (`federationCacheHolders.service.ts`): signed like a file
 * event, sent to each declared holder's verified file-events endpoint, the
 * answer the union of theirs, and closed on every failure. The receiving
 * side's verifier is core's own (`verifyFileHoldersQuery`), so the two halves
 * are checked against each other here.
 */
import { randomBytes } from 'node:crypto';
import { eq } from '@oxy.so/db/drizzle';
import { verifyFileHoldersQuery } from '@oxy.so/core/server';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { applications, users } from '../../db/schema';
import { sealFileWebhookSecret } from '../fileEvents.service';
import {
  askFederationCacheHolders,
  FILE_HOLDERS_QUERY_MAX_IDS,
  type FileHoldersTransport,
  setFederationCacheHolderApplications,
  setFileHoldersTransport,
} from '../federationCacheHolders.service';

const SECRET = 'whsec_holders_test';

async function holder(verified = true): Promise<string> {
  const [owner] = await getDb().insert(users).values({ color: 'teal' }).returning({ id: users.id });
  const [row] = await getDb()
    .insert(applications)
    .values({
      name: `holder-${randomBytes(4).toString('hex')}`,
      ownerAccountId: owner.id,
      type: 'first_party',
    })
    .returning({ id: applications.id });
  if (verified) {
    await getDb()
      .update(applications)
      .set({
        filesWebhookUrl: 'https://holder.example/webhooks/oxy/files',
        filesWebhookSecretCiphertext: sealFileWebhookSecret(row.id, SECRET),
        filesWebhookVerifiedAt: new Date(),
      })
      .where(eq(applications.id, row.id));
  }
  return row.id;
}

/** A holder that verifies each request as the receiving side would, then answers `held`. */
function answering(
  held: (fileIds: string[]) => string[],
  sent: { url: string; type: string | undefined; fileIds: string[] }[] = [],
): FileHoldersTransport {
  return async ({ url, body, headers }) => {
    const query = verifyFileHoldersQuery(body, headers, SECRET);
    sent.push({ url, type: headers['oxy-event-type'], fileIds: query.fileIds });
    return { status: 200, body: { held: held(query.fileIds) } };
  };
}

beforeAll(async () => {
  process.env.DEVICE_ID_SALT ??= 'test-device-id-salt-that-is-long-enough-000';
  await connectPostgres();
});

afterAll(async () => {
  setFileHoldersTransport(null);
  setFederationCacheHolderApplications(null);
  await closePostgres();
});

afterEach(() => {
  setFileHoldersTransport(null);
  setFederationCacheHolderApplications(null);
});

describe('askFederationCacheHolders', () => {
  it('signs the query like a file event and returns the ids the holder still points at', async () => {
    setFederationCacheHolderApplications([await holder()]);
    const sent: { url: string; type: string | undefined; fileIds: string[] }[] = [];
    // An id it was not asked about is ignored.
    setFileHoldersTransport(answering(() => ['b', 'not-asked'], sent));

    const answer = await askFederationCacheHolders(['a', 'b', 'c']);

    expect(answer).toEqual({ answered: true, held: new Set(['b']) });
    expect(sent).toEqual([
      {
        url: 'https://holder.example/webhooks/oxy/files',
        type: 'files.holders_query',
        fileIds: ['a', 'b', 'c'],
      },
    ]);
  });

  it('splits a long list into requests of at most the maximum', async () => {
    setFederationCacheHolderApplications([await holder()]);
    const sent: { url: string; type: string | undefined; fileIds: string[] }[] = [];
    setFileHoldersTransport(answering((ids) => ids.slice(0, 1), sent));
    const ids = Array.from({ length: FILE_HOLDERS_QUERY_MAX_IDS + 5 }, (_, i) => `f${i}`);

    const answer = await askFederationCacheHolders(ids);

    expect(sent.map((request) => request.fileIds.length)).toEqual([FILE_HOLDERS_QUERY_MAX_IDS, 5]);
    expect(answer).toEqual({
      answered: true,
      held: new Set(['f0', `f${FILE_HOLDERS_QUERY_MAX_IDS}`]),
    });
  });

  it('holds what ANY holder points at', async () => {
    const first = await holder();
    const second = await holder();
    setFederationCacheHolderApplications([first, second]);
    let calls = 0;
    setFileHoldersTransport(async (request) => {
      calls += 1;
      return answering(() => (calls === 1 ? ['a'] : ['c']))(request);
    });

    expect(await askFederationCacheHolders(['a', 'b', 'c'])).toEqual({
      answered: true,
      held: new Set(['a', 'c']),
    });
  });

  it.each<[string, FileHoldersTransport]>([
    ['a non-2xx answer', async () => ({ status: 503, body: { held: [] } })],
    ['a body that is not { held: string[] }', async () => ({ status: 200, body: { held: 'a' } })],
    ['no JSON body', async () => ({ status: 200, body: null })],
    [
      'a timeout',
      async () => {
        throw new Error('The operation was aborted due to timeout');
      },
    ],
  ])('fails closed on %s', async (_label, transport) => {
    setFederationCacheHolderApplications([await holder()]);
    setFileHoldersTransport(transport);
    expect(await askFederationCacheHolders(['a'])).toMatchObject({ answered: false });
  });

  it('fails closed when one of several holders does not answer', async () => {
    setFederationCacheHolderApplications([await holder(), await holder()]);
    let calls = 0;
    setFileHoldersTransport(async (request) => {
      calls += 1;
      if (calls === 2) return { status: 500, body: null };
      return answering(() => [])(request);
    });
    expect(await askFederationCacheHolders(['a'])).toMatchObject({ answered: false });
  });

  it('fails closed with no verified endpoint, an unknown holder, or no holder at all', async () => {
    setFileHoldersTransport(answering(() => []));
    setFederationCacheHolderApplications([await holder(false)]);
    expect(await askFederationCacheHolders(['a'])).toEqual({
      answered: false,
      reason: 'holder has no verified file-events endpoint',
    });
    setFederationCacheHolderApplications(['000000000000000000000000']);
    expect(await askFederationCacheHolders(['a'])).toEqual({
      answered: false,
      reason: 'holder application not found',
    });
    setFederationCacheHolderApplications([]);
    expect(await askFederationCacheHolders(['a'])).toEqual({
      answered: false,
      reason: 'no holder application is declared',
    });
  });

  it('asks nothing for no ids', async () => {
    const transport = jest.fn();
    setFileHoldersTransport(transport);
    expect(await askFederationCacheHolders([])).toEqual({ answered: true, held: new Set() });
    expect(transport).not.toHaveBeenCalled();
  });
});

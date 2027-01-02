/**
 * `users` writes and pre-session reads.
 *
 * - `updateMe` must make every identity read and the account forest stale in
 *   ONE pass over the cache, and a 401 with no token held must surface as the
 *   offline-session marker.
 * - `deleteMe` sends the reauth proof as-is, waits as long as a deletion takes (the 5 s default cut it off while the
 *   server went on and deleted the account), counts an account that is gone after a lost answer as deleted, and keeps
 *   every real failure a failure. Its answer counts even though the session it was sent with is over by then.
 * - `byPublicKey` is a pre-session lookup: no bearer, no preflight.
 * - `bySessions` sorts and dedupes ids so the POST body is a stable key.
 */
import { OxyServices } from '../../OxyServices';
import { OxyApiError } from '../../OxyServices.errors';

function makeJwt(payload: Record<string, unknown>): string {
  const b64url = (obj: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ exp: Math.floor(Date.now() / 1000) + 3600, ...payload })}.sig`;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(status < 400 ? { data } : data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('users writes', () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<Promise<Response>, [RequestInfo | URL, RequestInit?]>;
  let oxy: OxyServices;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    oxy = new OxyServices({ baseURL: 'http://test.invalid', enableRetry: false });
    oxy.session.setAccessToken(makeJwt({ userId: 'me' }));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('updateMe busts identity reads and the account forest in one pass', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: 'me', username: 'me', name: { displayName: 'Me' } }),
    );
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: 'me', username: 'me', name: { displayName: 'Me' } }),
    );
    await oxy.users.get('me');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const invalidate = jest.spyOn(oxy.http, 'invalidateCache');
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: 'me', username: 'me', name: { displayName: 'New' } }),
    );
    await oxy.users.updateMe({ bio: 'hi' });

    expect(invalidate).toHaveBeenCalledTimes(1);
    const [spec] = invalidate.mock.calls[0];
    expect(spec.keys).toEqual(
      expect.arrayContaining(['GET:/users/me', 'GET:/accounts', 'GET:/accounts/me']),
    );
    expect(spec.prefixes).toEqual(
      expect.arrayContaining(['GET:/users/me', 'GET:/profiles/username/', 'GET:/accounts?']),
    );

    // The cached `get` is gone: the next read hits the network.
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: 'me', username: 'me', name: { displayName: 'New' } }),
    );
    const fresh = await oxy.users.get('me');
    expect(fresh.name.displayName).toBe('New');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('updateMe turns a 401 with no token into the offline-session marker', async () => {
    oxy.session.clear();
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'Authentication required' }, 401));
    await expect(oxy.users.updateMe({ bio: 'x' })).rejects.toThrow(
      /^AUTH_REQUIRED_OFFLINE_SESSION/,
    );
  });

  it('updateMe rejects with OxyApiError on any other failure', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ message: 'nope', code: 'VALIDATION_ERROR' }, 400),
    );
    const error = await oxy.users.updateMe({ bio: 'x' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OxyApiError);
    expect(error).toMatchObject({ status: 400 });
  });

  it('deleteMe sends the email reauth proof', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'deleted' }));
    const reauth = { emailCode: { verificationId: 'v', code: '123456' } };
    await oxy.users.deleteMe('me', { reauth });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('http://test.invalid/users/me');
    expect(init?.method).toBe('DELETE');
    expect(JSON.parse(String(init?.body))).toEqual({ confirmText: 'me', reauth });
  });

  describe('deleteMe, which outlasts the default timeout', () => {
    const reauth = { emailCode: { verificationId: 'v', code: '123456' } };
    const deleteCall = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE');
    const probeCalls = () =>
      fetchMock.mock.calls.filter(
        ([url, init]) => init?.method === 'GET' && String(url).endsWith('/users/me'),
      );

    /** A fetch that answers after `ms`, and rejects as an abort when its signal fires first. */
    function slowAnswer(ms: number, response: () => Response) {
      return (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(response()), ms);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
    }

    afterEach(() => {
      jest.useRealTimers();
    });

    it('waits for a deletion that takes longer than the default 5 s, as production does (about 13 s)', async () => {
      jest.useFakeTimers();
      fetchMock.mockImplementation(slowAnswer(13_000, () => jsonResponse({ message: 'deleted' })));
      const done = oxy.users.deleteMe('me', { reauth });
      await jest.advanceTimersByTimeAsync(13_000);
      await expect(done).resolves.toEqual({ message: 'deleted' });
      // One DELETE, and no check of the account: the answer came.
      expect(deleteCall()).toHaveLength(1);
      expect(probeCalls()).toHaveLength(0);
    });

    it('still gives up on a deletion that never answers, after 60 s, and asks whether the account is gone', async () => {
      jest.useFakeTimers();
      fetchMock.mockImplementation((url, init) =>
        init?.method === 'GET'
          ? Promise.resolve(jsonResponse({ message: 'expired', code: 'UNAUTHORIZED' }, 401))
          : slowAnswer(10 * 60_000, () => jsonResponse({ message: 'deleted' }))(url, init),
      );
      const done = oxy.users.deleteMe('me', { reauth });
      await jest.advanceTimersByTimeAsync(60_000);
      // Gone: its sessions are all ended, so the check is refused.
      await expect(done).resolves.toEqual({ message: 'Account deleted successfully' });
      expect(probeCalls()).toHaveLength(1);
    });

    it('counts a lost answer followed by a 404 or a 403 as a deletion too', async () => {
      for (const status of [404, 403]) {
        fetchMock.mockReset();
        fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
        fetchMock.mockResolvedValueOnce(
          jsonResponse({ message: 'gone', code: 'NOT_FOUND' }, status),
        );
        await expect(oxy.users.deleteMe('me', { reauth })).resolves.toEqual({
          message: 'Account deleted successfully',
        });
      }
    });

    it('keeps a lost answer a failure while the account still answers', async () => {
      fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ id: 'me', username: 'me', name: { displayName: 'Me' } }),
      );
      const error = await oxy.users.deleteMe('me', { reauth }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(probeCalls()).toHaveLength(1);
    });

    it('keeps it a failure when the check cannot be made either (offline)', async () => {
      fetchMock.mockRejectedValue(new TypeError('Network request failed'));
      await expect(oxy.users.deleteMe('me', { reauth })).rejects.toBeDefined();
    });

    it.each([400, 401, 409, 500, 503])(
      'never asks about the account after a real %s answer, and rejects with it',
      async (status) => {
        fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'refused', code: 'NOPE' }, status));
        const error = await oxy.users.deleteMe('me', { reauth }).catch((e: unknown) => e);
        expect(error).toMatchObject({ status });
        expect(probeCalls()).toHaveLength(0);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe('deleteMe, which ends the session it is sent with', () => {
    // The server signs the account out of every device before it answers, so the
    // push has usually cleared this client's session by the time the answer
    // comes. It was discarded as another session's, and the deletion read as failed.
    const reauth = { password: 'pw' };
    const headerOf = (call: [RequestInfo | URL, RequestInit?]) =>
      new Headers(call[1]?.headers).get('authorization');
    const sentThen = (whileInFlight: () => void, answer: () => Response | Promise<Response>) => {
      fetchMock.mockImplementationOnce(async () => {
        whileInFlight();
        return answer();
      });
    };

    it.each([
      ['signed out', () => oxy.session.clear()],
      ['on another account', () => oxy.session.setAccessToken(makeJwt({ userId: 'other' }))],
    ])('keeps the answer that finds this client %s', async (_where, change) => {
      sentThen(change, () => jsonResponse({ message: 'deleted' }));
      await expect(oxy.users.deleteMe('me', { reauth })).resolves.toEqual({ message: 'deleted' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('keeps a refusal a refusal, and never sends the deletion as the other account', async () => {
      const other = makeJwt({ userId: 'other' });
      const refresh = jest.fn(async () => other);
      oxy.http.setAuthRefreshHandler(refresh);
      sentThen(
        () => oxy.session.setAccessToken(other),
        () => jsonResponse({ message: 'nope', code: 'UNAUTHORIZED' }, 401),
      );
      await expect(oxy.users.deleteMe('me', { reauth })).rejects.toMatchObject({ status: 401 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(refresh).not.toHaveBeenCalled();
      expect(oxy.session.accessToken).toBe(other);
    });

    it('after a lost answer asks about the deleted account, not the one this client moved to', async () => {
      const mine = oxy.session.accessToken;
      sentThen(
        () => oxy.session.setAccessToken(makeJwt({ userId: 'other' })),
        () => Promise.reject(new TypeError('Network request failed')),
      );
      fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'gone', code: 'NOT_FOUND' }, 401));
      await expect(oxy.users.deleteMe('me', { reauth })).resolves.toEqual({
        message: 'Account deleted successfully',
      });
      expect(headerOf(fetchMock.mock.calls[1])).toBe(`Bearer ${mine}`);
    });

    it('is the only request that outlives its session', async () => {
      sentThen(
        () => oxy.session.clear(),
        () => jsonResponse({ id: 'me', username: 'me', name: { displayName: 'Me' } }),
      );
      await expect(oxy.users.me()).rejects.toMatchObject({
        code: 'AUTH_SESSION_CHANGED',
      });
    });
  });

  it('byPublicKey sends no bearer', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: 'u1', username: 'u1', name: { displayName: 'U' } }),
    );
    await oxy.users.byPublicKey('02abc');
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('http://test.invalid/auth/user/02abc');
    expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('bySessions sends sorted unique ids and normalises null users', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse([
        { sessionId: 'a', user: { id: 'u', username: 'u', name: { displayName: 'U' } } },
        { sessionId: 'b', user: null },
      ]),
    );
    const result = await oxy.users.bySessions(['b', 'a', 'b']);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      sessionIds: ['a', 'b'],
    });
    expect(result[1].user).toBeNull();
    await expect(oxy.users.bySessions([])).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

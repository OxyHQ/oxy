import { HttpService } from '../HttpService';

/**
 * A 503 with `Retry-After` (oxy-api's answer while its database is read-only
 * for a cutover): an idempotent request waits the server's time and retries;
 * a POST is never re-sent.
 */
describe('HttpService and Retry-After', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function unavailableThenOk(retryAfter: string, body: unknown = { error: 'SERVICE_UNAVAILABLE' }) {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(body), {
          status: 503,
          headers: { 'content-type': 'application/json', 'retry-after': retryAfter },
        }),
      )
      .mockResolvedValue(
        new Response(JSON.stringify({ data: { ok: true } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    return fetchMock;
  }

  it('carries the header onto the error, so the retry waits it out', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const fetchMock = unavailableThenOk('1');
    const http = new HttpService({ baseURL: 'https://api.oxy.so', retryDelay: 1 });

    const started = Date.now();
    await expect(http.get('/users/me')).resolves.toBeDefined();
    // The backoff alone would have been 1 ms.
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('exposes the wait as details.retryAfterSeconds when the request is not retried', async () => {
    const fetchMock = unavailableThenOk('5');
    const http = new HttpService({ baseURL: 'https://api.oxy.so', retryDelay: 1 });

    await expect(http.post('/signin/email/start', { identifier: 'x' })).rejects.toMatchObject({
      status: 503,
      details: { retryAfterSeconds: 5 },
    });
    // A POST is never re-sent.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the body's own retryAfterSeconds over the header", async () => {
    unavailableThenOk('30', {
      error: 'SERVICE_UNAVAILABLE',
      message: 'read-only',
      details: { retryAfterSeconds: 5 },
    });
    const http = new HttpService({ baseURL: 'https://api.oxy.so', retryDelay: 1 });

    await expect(http.post('/x', {})).rejects.toMatchObject({
      details: { retryAfterSeconds: 5 },
    });
  });
});

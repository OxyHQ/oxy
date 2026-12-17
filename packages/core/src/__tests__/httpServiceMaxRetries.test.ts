import { HttpService } from '../HttpService';

/**
 * The client-level `maxRetries` is honoured as given: zero disables retries,
 * the same as a per-request zero, and leaving it out keeps the default of 3.
 */
describe('HttpService client maxRetries', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function alwaysUnavailable() {
    const fetchMock = jest.fn().mockImplementation(
      async () =>
        new Response(JSON.stringify({ error: 'SERVICE_UNAVAILABLE' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    return fetchMock;
  }

  function client(maxRetries?: number) {
    return new HttpService({
      baseURL: 'https://api.oxy.so',
      enableCache: false,
      retryDelay: 1,
      ...(maxRetries === undefined ? {} : { maxRetries }),
    });
  }

  it.each([
    ['omitted', undefined, 4],
    ['zero', 0, 1],
    ['one', 1, 2],
  ])(
    'with maxRetries %s, a failing GET is attempted %i times',
    async (_label, maxRetries, attempts) => {
      jest.spyOn(Math, 'random').mockReturnValue(0);
      const fetchMock = alwaysUnavailable();

      await expect(client(maxRetries).get('/users/me')).rejects.toMatchObject({ status: 503 });
      expect(fetchMock).toHaveBeenCalledTimes(attempts);
    },
  );

  it('a per-request zero still overrides the client value', async () => {
    const fetchMock = alwaysUnavailable();

    await expect(client(2).get('/users/me', { maxRetries: 0 })).rejects.toMatchObject({
      status: 503,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

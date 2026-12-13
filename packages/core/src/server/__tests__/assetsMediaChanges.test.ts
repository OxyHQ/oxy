import { OxyServer } from '../OxyServer';

describe('OxyServer.assets.mediaChanges', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reads one page after the cursor, never cached', async () => {
    const oxy = new OxyServer({ baseURL: 'http://test.invalid' });
    const page = { changes: [], cursor: 'next', hasMore: false };
    const request = jest.spyOn(oxy, 'serviceRequest').mockResolvedValue(page);

    await expect(oxy.assets.mediaChanges({ cursor: 'a b', limit: 100 })).resolves.toEqual(page);

    expect(request.mock.calls[0]?.slice(0, 2)).toEqual([
      'GET',
      '/assets/service/media-changes?limit=100&cursor=a+b',
    ]);
  });
});

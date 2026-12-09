/**
 * `oxy.assets` caption and poster writes: the routes and bodies they send, and
 * the cached record dropped when the poster (what an image size of the video
 * resolves to) changes.
 */
import { OxyServices } from '../../OxyServices';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeJwt(payload: Record<string, unknown>): string {
  const b64url = (obj: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ exp: Math.floor(Date.now() / 1000) + 3600, ...payload })}.sig`;
}

describe('oxy.assets captions and poster', () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: jest.Mock;
  let oxy: OxyServices;

  beforeEach(() => {
    fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    oxy = new OxyServices({ baseURL: 'https://api.oxy.so' });
    oxy.session.setAccessToken(makeJwt({ userId: 'u1' }));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('uploads, lists and removes a caption track', async () => {
    const track = { lang: 'pt-BR', label: 'Português', auto: false, readyAt: 'r' };
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ caption: track }))
      .mockResolvedValueOnce(jsonResponse({ captions: [track] }))
      .mockResolvedValueOnce(jsonResponse({ deleted: true }));

    expect(await oxy.assets.setCaption('f1', 'pt-BR', { content: '1\n…', format: 'srt' })).toEqual(
      track,
    );
    expect(await oxy.assets.captions('f1')).toEqual([track]);
    await oxy.assets.deleteCaption('f1', 'pt-BR');

    const [putUrl, put] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(putUrl).toBe('https://api.oxy.so/assets/f1/captions/pt-BR');
    expect(put.method).toBe('PUT');
    expect(JSON.parse(put.body as string)).toEqual({ content: '1\n…', format: 'srt' });
    const [listUrl, list] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(listUrl).toBe('https://api.oxy.so/assets/f1/captions');
    expect(list.method).toBe('GET');
    const [deleteUrl, remove] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(deleteUrl).toBe('https://api.oxy.so/assets/f1/captions/pt-BR');
    expect(remove.method).toBe('DELETE');
  });

  it('chooses and resets the poster, dropping the cached record each time', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ assetId: 'f1', file: { id: 'f1' } }))
      .mockResolvedValueOnce(
        jsonResponse({ poster: { custom: true, posterRevision: '2026-12-09T10:00:00.000Z' } }),
      )
      .mockResolvedValueOnce(jsonResponse({ assetId: 'f1', file: { id: 'f1' } }))
      .mockResolvedValueOnce(jsonResponse({ poster: { custom: false } }));

    await oxy.assets.get('f1');
    expect(await oxy.assets.setPoster('f1', { timeSec: 2.5 })).toEqual({
      custom: true,
      posterRevision: '2026-12-09T10:00:00.000Z',
    });
    await oxy.assets.get('f1');
    expect(await oxy.assets.resetPoster('f1')).toEqual({ custom: false });

    const [posterUrl, put] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(posterUrl).toBe('https://api.oxy.so/assets/f1/poster');
    expect(put.method).toBe('PUT');
    expect(JSON.parse(put.body as string)).toEqual({ timeSec: 2.5 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const [, reset] = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(reset.method).toBe('DELETE');
  });
});

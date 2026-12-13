/**
 * App-profiles SDK surface (owner lane): the paths, methods, bodies and the
 * `If-Match` header it sends, the `{ data }` unwrapping, and how a 409 surfaces.
 */

import { OxyApiError } from '../../OxyServices.errors';
import { OxyServices } from '../../OxyServices';
import { isAppProfileFieldNotSupported, isAppProfileVersionConflict } from '../appProfiles';

function makeJwt(payload: Record<string, unknown>): string {
  const b64url = (obj: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  const fullPayload = { exp: Math.floor(Date.now() / 1000) + 3600, ...payload };
  return `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(fullPayload)}.sig`;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const EMPTY_VALUES = { displayName: null, avatar: null, bio: null, links: [] };
const PROFILE = {
  appId: 'mention',
  name: 'Mention',
  icon: null,
  supports: {
    displayName: true,
    avatar: true,
    bio: true,
    links: true,
    bioMaxLength: 500,
    linksMax: 5,
  },
  defaults: { ...EMPTY_VALUES, displayName: 'Nate' },
  override: EMPTY_VALUES,
  source: { displayName: 'oxy', avatar: 'oxy', bio: 'oxy', links: 'oxy' },
  effective: { ...EMPTY_VALUES, displayName: 'Nate' },
  linkToOtherProfiles: false,
  version: 0,
};

describe('oxy.appProfiles', () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<Promise<Response>, [RequestInfo | URL, RequestInit?]>;
  let oxy: OxyServices;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    oxy = new OxyServices({ baseURL: 'http://test.invalid' });
    oxy.session.setAccessToken(makeJwt({ userId: 'me' }));
  });

  afterEach(() => {
    oxy.dispose();
    globalThis.fetch = originalFetch;
    jest.clearAllMocks();
  });

  function lastRequest(): { url: string; init: RequestInit; headers: Headers } {
    const call = fetchMock.mock.calls.at(-1);
    if (!call) throw new Error('no request was sent');
    const init = call[1] ?? {};
    return { url: String(call[0]), init, headers: new Headers(init.headers) };
  }

  it('lists with GET /users/me/app-profiles and unwraps the profiles', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ profiles: [PROFILE] }));

    await expect(oxy.appProfiles.list()).resolves.toEqual([PROFILE]);

    const { url, init } = lastRequest();
    expect(url).toBe('http://test.invalid/users/me/app-profiles');
    expect(init.method).toBe('GET');
  });

  it('updates with PATCH, the patch as the body and the version as If-Match', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...PROFILE, version: 3 }));
    const patch = { bio: { source: 'app' as const, value: 'Hello' }, linkToOtherProfiles: true };

    await expect(oxy.appProfiles.update('men/tion', patch, { ifMatch: 2 })).resolves.toMatchObject({
      version: 3,
    });

    const { url, init, headers } = lastRequest();
    expect(url).toBe('http://test.invalid/users/me/app-profiles/men%2Ftion');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual(patch);
    expect(headers.get('if-match')).toBe('2');
  });

  it('sends If-Match: 0 for an account with no override yet, and none when omitted', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(PROFILE));

    await oxy.appProfiles.update('mention', { displayName: { source: 'oxy' } }, { ifMatch: 0 });
    expect(lastRequest().headers.get('if-match')).toBe('0');

    await oxy.appProfiles.update('mention', { displayName: { source: 'oxy' } });
    expect(lastRequest().headers.has('if-match')).toBe(false);
  });

  it('resets with DELETE and returns the defaults profile', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(PROFILE));

    await expect(oxy.appProfiles.reset('mention')).resolves.toEqual(PROFILE);

    const { url, init } = lastRequest();
    expect(url).toBe('http://test.invalid/users/me/app-profiles/mention');
    expect(init.method).toBe('DELETE');
  });

  it('surfaces a 409 as an OxyApiError the UI can recognise', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ code: 'APP_PROFILE_VERSION_CONFLICT', message: 'Profile changed' }),
        { status: 409, headers: { 'content-type': 'application/json' } },
      ),
    );

    const error = await oxy.appProfiles
      .update('mention', { bio: { source: 'oxy' } }, { ifMatch: 1 })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(OxyApiError);
    expect(isAppProfileVersionConflict(error)).toBe(true);
    expect(isAppProfileFieldNotSupported(error)).toBe(false);
  });

  it('surfaces FIELD_NOT_SUPPORTED_FOR_APP as its own error', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ code: 'FIELD_NOT_SUPPORTED_FOR_APP', message: 'Not supported' }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      ),
    );

    const error = await oxy.appProfiles
      .update('allo', { links: { source: 'oxy' } })
      .catch((e: unknown) => e);

    expect(isAppProfileFieldNotSupported(error)).toBe(true);
    expect(isAppProfileVersionConflict(error)).toBe(false);
  });

  it('does not take other errors for a conflict', () => {
    expect(isAppProfileVersionConflict(new Error('409'))).toBe(false);
    expect(isAppProfileVersionConflict(undefined)).toBe(false);
  });
});

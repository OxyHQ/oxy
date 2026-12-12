/**
 * The server lane of `oxy.appProfiles`: the calling application's OWN profile
 * of an account, on the service credential, optionally acting for the person.
 */
import { OxyServer } from '../OxyServer';
import { OxyServices } from '../../OxyServices';

const SUPPORTS = {
  displayName: true,
  avatar: false,
  bio: true,
  links: false,
  bioMaxLength: 500,
  linksMax: 5,
};

const RESOLVED = {
  userId: 'user/1',
  accountType: 'person',
  profile: { displayName: 'Nate', avatar: null, bio: 'Hi', links: [] },
  source: { displayName: 'app', avatar: 'oxy', bio: 'oxy', links: 'oxy' },
  supports: SUPPORTS,
  version: 4,
};

function server(): OxyServer {
  const oxy = new OxyServer({
    baseURL: 'http://test.invalid',
    serviceAuth: { apiKey: 'oxy_dk_test', apiSecret: 'secret' },
  });
  jest.spyOn(oxy, 'serviceToken').mockResolvedValue('svc-token');
  return oxy;
}

describe('oxy.appProfiles (server lane)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('self.get reads GET /app-profiles/self/users/:userId with the service token only', async () => {
    const oxy = server();
    const request = jest.spyOn(oxy, 'request').mockResolvedValue(RESOLVED as never);

    await expect(oxy.appProfiles.self.get('user/1')).resolves.toEqual(RESOLVED);

    expect(request).toHaveBeenCalledWith(
      'GET',
      'http://test.invalid/app-profiles/self/users/user%2F1',
      undefined,
      expect.objectContaining({ cache: false, headers: { Authorization: 'Bearer svc-token' } }),
    );
  });

  it('actingFor binds the person: X-Oxy-User-Id rides along on get and update', async () => {
    const oxy = server();
    const request = jest.spyOn(oxy, 'request').mockResolvedValue(RESOLVED as never);
    const profiles = oxy.appProfiles.actingFor({ accountId: 'user/1' });

    await profiles.get('user/1');
    await profiles.update('user/1', { bio: { source: 'app', value: 'Hi' } });

    expect(request).toHaveBeenNthCalledWith(
      1,
      'GET',
      'http://test.invalid/app-profiles/self/users/user%2F1',
      undefined,
      expect.objectContaining({
        headers: { Authorization: 'Bearer svc-token', 'X-Oxy-User-Id': 'user/1' },
      }),
    );
    expect(request).toHaveBeenNthCalledWith(
      2,
      'PATCH',
      'http://test.invalid/app-profiles/self/users/user%2F1',
      { bio: { source: 'app', value: 'Hi' } },
      expect.objectContaining({
        headers: { Authorization: 'Bearer svc-token', 'X-Oxy-User-Id': 'user/1' },
      }),
    );
  });

  it('refuses a malformed answer instead of passing it on', async () => {
    const oxy = server();
    jest.spyOn(oxy, 'request').mockResolvedValue({ ...RESOLVED, supports: {} } as never);

    await expect(oxy.appProfiles.self.get('user/1')).rejects.toThrow();
  });

  it('actingFor needs an exact account id', () => {
    const oxy = server();
    expect(() => oxy.appProfiles.actingFor({ accountId: '' })).toThrow(
      'An exact account id is required',
    );
  });

  it('keeps the owner methods and has no server lane on a plain client', () => {
    const plain = new OxyServices({ baseURL: 'http://test.invalid' });
    expect('self' in plain.appProfiles).toBe(false);
    expect('actingFor' in plain.appProfiles).toBe(false);
    expect(typeof server().appProfiles.list).toBe('function');
  });
});

/**
 * `server.middleware.auth()` exposes the Oxy device a user session belongs to (`getOxyDeviceId`, ADR 0029's
 * shared DeviceSession), from the session authority's answer only: never from a header or the bearer's undecoded
 * `deviceId` claim, and `null` when the API does not report one.
 */

import { getOxyDeviceId } from '../auth';
import { OxyServer } from '../OxyServer';
import type { User } from '../../models/interfaces';

const b64url = (input: string): string => Buffer.from(input, 'utf8').toString('base64url');

const token = (claims: Record<string, unknown>): string =>
  `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(
    JSON.stringify({
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...claims,
    }),
  )}.sig`;

const PERSON = 'person-1';

function validation(deviceId?: string | null) {
  return {
    valid: true as const,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    lastActivity: new Date().toISOString(),
    user: { id: PERSON } as User,
    ...(deviceId === undefined ? {} : { deviceId }),
  };
}

async function authenticate(
  answer: ReturnType<typeof validation>,
  extra: { headers?: Record<string, string>; claims?: Record<string, unknown> } = {},
) {
  const oxy = new OxyServer({ baseURL: 'http://test.invalid' });
  jest.spyOn(oxy.session, 'validate').mockResolvedValue(answer as never);
  const req: Record<string, unknown> = {
    method: 'GET',
    path: '/whoami',
    query: {},
    headers: {
      authorization: `Bearer ${token({ userId: PERSON, sessionId: 'session-1', ...extra.claims })}`,
      ...extra.headers,
    },
  };
  const res = {
    statusCode: 0,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json() {
      return this;
    },
  };
  const next = jest.fn();
  await oxy.middleware.auth()(req as never, res as never, next as never);
  return { req, next };
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the Oxy device of a user session', () => {
  it('is the device the session authority reports', async () => {
    const { req, next } = await authenticate(validation('device-shared-1'));
    expect(next).toHaveBeenCalledWith();
    expect(getOxyDeviceId(req as never)).toBe('device-shared-1');
  });

  it('never comes from a header or the bearer claim', async () => {
    const { req } = await authenticate(validation('device-real'), {
      headers: { 'x-oxy-device-id': 'device-forged' },
      claims: { deviceId: 'device-forged' },
    });
    expect(getOxyDeviceId(req as never)).toBe('device-real');
  });

  it('is null when the API reports none, or an empty one', async () => {
    expect(getOxyDeviceId((await authenticate(validation())).req as never)).toBeNull();
    expect(getOxyDeviceId((await authenticate(validation(null))).req as never)).toBeNull();
    expect(getOxyDeviceId((await authenticate(validation(''))).req as never)).toBeNull();
  });

  it('is null for a request that is not a user session', () => {
    expect(getOxyDeviceId({ oxyDeviceId: 'device-1' } as never)).toBeNull();
    expect(
      getOxyDeviceId({
        userId: PERSON,
        oxyDeviceId: 'device-1',
        serviceApp: { appId: 'a' },
      } as never),
    ).toBeNull();
  });
});

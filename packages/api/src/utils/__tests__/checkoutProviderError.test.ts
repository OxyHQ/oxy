import {
  PeableAPIError,
  PeableConnectionError,
  PeableInvalidRequestError,
  PeableRateLimitError,
} from '@peable.to/sdk';
import { ApiError } from '../error';
import {
  CHECKOUT_PROVIDER_RATE_LIMITED,
  CHECKOUT_PROVIDER_UNAVAILABLE,
  classifyCheckoutProviderError,
  sendCheckoutFailure,
} from '../checkoutProviderError';

const RAW = 'Peable request failed with status';

function fakeResponse() {
  const headers: Record<string, string> = {};
  const state: { status?: number; body?: unknown } = {};
  const res = {
    set: (name: string, value: string) => {
      headers[name] = value;
      return res;
    },
    status: (code: number) => {
      state.status = code;
      return res;
    },
    json: (body: unknown) => {
      state.body = body;
      return res;
    },
  };
  return { res: res as never, headers, state };
}

describe('classifyCheckoutProviderError', () => {
  it('maps a gateway rate limit to a retryable 429 using the gateway retry hint', () => {
    const error = new PeableRateLimitError(`${RAW} 429`, {
      statusCode: 429,
      raw: { error: { code: 'rate_limited', details: { retryAfterSeconds: 480 } } },
    });
    expect(classifyCheckoutProviderError(error)).toEqual({
      status: 429,
      code: CHECKOUT_PROVIDER_RATE_LIMITED,
      retryAfterSeconds: 480,
    });
  });

  it('falls back to 60 seconds when the 429 carries no usable hint', () => {
    const error = new PeableRateLimitError(`${RAW} 429`, { statusCode: 429 });
    expect(classifyCheckoutProviderError(error)?.retryAfterSeconds).toBe(60);
    const bad = new PeableRateLimitError('x', {
      statusCode: 429,
      raw: { error: { details: { retryAfterSeconds: -5 } } },
    });
    expect(classifyCheckoutProviderError(bad)?.retryAfterSeconds).toBe(60);
  });

  it('bounds an absurd retry hint', () => {
    const error = new PeableRateLimitError('x', {
      statusCode: 429,
      raw: { error: { details: { retryAfterSeconds: 10 ** 9 } } },
    });
    expect(classifyCheckoutProviderError(error)?.retryAfterSeconds).toBe(3600);
  });

  it.each([
    ['a 5xx', new PeableAPIError(`${RAW} 502`, { statusCode: 502 })],
    ['a 503', new PeableAPIError(`${RAW} 503`, { statusCode: 503 })],
    ['no answer', new PeableConnectionError('socket hang up')],
    ['a timeout', new PeableConnectionError('timed out', { code: 'timeout' })],
  ])('maps %s to a retryable 503', (_name, error) => {
    expect(classifyCheckoutProviderError(error)).toEqual({
      status: 503,
      code: CHECKOUT_PROVIDER_UNAVAILABLE,
      retryAfterSeconds: 30,
    });
  });

  it('leaves provider refusals that are not availability, and foreign errors, alone', () => {
    expect(
      classifyCheckoutProviderError(new PeableInvalidRequestError('bad', { statusCode: 400 })),
    ).toBeUndefined();
    expect(classifyCheckoutProviderError(new Error('boom'))).toBeUndefined();
    expect(classifyCheckoutProviderError(undefined)).toBeUndefined();
  });
});

describe('sendCheckoutFailure', () => {
  it('answers a 429 with Retry-After and a body free of provider text', () => {
    const { res, headers, state } = fakeResponse();
    sendCheckoutFailure(
      res,
      new PeableRateLimitError(`${RAW} 429`, {
        statusCode: 429,
        requestId: 'req_1',
        raw: { error: { details: { retryAfterSeconds: 120 } } },
      }),
      '/test',
    );
    expect(state.status).toBe(429);
    expect(headers['Retry-After']).toBe('120');
    expect(state.body).toEqual({ error: CHECKOUT_PROVIDER_RATE_LIMITED, retryAfterSeconds: 120 });
    expect(JSON.stringify(state.body)).not.toContain('Peable request failed');
  });

  it('answers a provider outage with a 503 and Retry-After 30', () => {
    const { res, headers, state } = fakeResponse();
    sendCheckoutFailure(res, new PeableAPIError(`${RAW} 500`, { statusCode: 500 }), '/test');
    expect(state.status).toBe(503);
    expect(headers['Retry-After']).toBe('30');
    expect(state.body).toEqual({ error: CHECKOUT_PROVIDER_UNAVAILABLE, retryAfterSeconds: 30 });
    expect(JSON.stringify(state.body)).not.toContain('Peable request failed');
  });

  it('answers the Mention Plus refusals with their full body', () => {
    const switchUnavailable = fakeResponse();
    const error = new ApiError(409, 'Switch later', 'MENTION_PLUS_SWITCH_UNAVAILABLE', {
      reason: 'x',
    });
    sendCheckoutFailure(switchUnavailable.res, error, '/test');
    expect(switchUnavailable.state).toEqual({ status: 409, body: error.toJSON() });

    const included = fakeResponse();
    const includedError = new ApiError(409, 'Included', 'MENTION_PLUS_INCLUDED_IN_OXY_ONE');
    sendCheckoutFailure(included.res, includedError, '/test');
    expect(included.state).toEqual({ status: 409, body: includedError.toJSON() });
  });

  it('answers every other standalone Plus refusal with its full body too', () => {
    for (const code of ['PLUS_SWITCH_UNAVAILABLE', 'PLUS_INCLUDED_IN_OXY_ONE']) {
      const refused = fakeResponse();
      const error = new ApiError(409, 'Homiio+ is already included in Oxy One', code);
      sendCheckoutFailure(refused.res, error, '/test');
      expect(refused.state).toEqual({ status: 409, body: error.toJSON() });
    }
  });

  it('keeps a domain ApiError and every other error as before', () => {
    const domain = fakeResponse();
    sendCheckoutFailure(domain.res, new ApiError(409, 'x', 'SUBJECT_CHANGED'), '/test');
    expect(domain.state).toEqual({ status: 409, body: { error: 'SUBJECT_CHANGED' } });
    expect(domain.headers['Retry-After']).toBeUndefined();

    const other = fakeResponse();
    sendCheckoutFailure(other.res, new Error('Peable purchases are disabled'), '/test');
    expect(other.state).toEqual({ status: 503, body: { error: 'CHECKOUT_NOT_CONFIGURED' } });
  });
});

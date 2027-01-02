import { PeableError } from '@peable.to/sdk';
import type { Response } from 'express';
import { ApiError } from './error';
import { logger } from './logger';

/**
 * What a checkout route answers when the payment provider refuses or cannot be
 * reached. The codes are the wire contract the Mention client localizes; the
 * provider's own text (`Peable request failed with status 429`, request ids)
 * is logged here and never travels to the browser.
 */
export const CHECKOUT_PROVIDER_RATE_LIMITED = 'CHECKOUT_PROVIDER_RATE_LIMITED';
export const CHECKOUT_PROVIDER_UNAVAILABLE = 'CHECKOUT_PROVIDER_UNAVAILABLE';

/** Refusals whose full body (message and details) the client renders, not just the code. */
const DETAILED_REFUSALS: ReadonlySet<string> = new Set([
  'MENTION_PLUS_SWITCH_UNAVAILABLE',
  'MENTION_PLUS_INCLUDED_IN_OXY_ONE',
]);

const RATE_LIMITED_RETRY_FALLBACK_SECONDS = 60;
const UNAVAILABLE_RETRY_SECONDS = 30;
const MAX_RETRY_SECONDS = 3600;

export interface CheckoutProviderFailure {
  status: 429 | 503;
  code: typeof CHECKOUT_PROVIDER_RATE_LIMITED | typeof CHECKOUT_PROVIDER_UNAVAILABLE;
  retryAfterSeconds: number;
}

/** The gateway's own 429 envelope repeats `Retry-After` as `error.details.retryAfterSeconds`. */
function retryAfterOf(error: PeableError): number {
  const raw = error.raw as { error?: { details?: { retryAfterSeconds?: unknown } } } | undefined;
  const seconds = raw?.error?.details?.retryAfterSeconds;
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 1
    ? Math.min(Math.ceil(seconds), MAX_RETRY_SECONDS)
    : RATE_LIMITED_RETRY_FALLBACK_SECONDS;
}

/**
 * Classify an error thrown while talking to the checkout provider: a rate limit
 * (429) and an outage (5xx, no answer, timeout) are retryable by the payer; any
 * other error is not a provider-availability matter and returns `undefined`.
 */
export function classifyCheckoutProviderError(error: unknown): CheckoutProviderFailure | undefined {
  if (!(error instanceof PeableError)) return undefined;
  if (error.type === 'rate_limit_error' || error.statusCode === 429)
    return {
      status: 429,
      code: CHECKOUT_PROVIDER_RATE_LIMITED,
      retryAfterSeconds: retryAfterOf(error),
    };
  if (
    error.type === 'api_connection_error' ||
    error.type === 'api_error' ||
    (error.statusCode !== undefined && error.statusCode >= 500)
  )
    return {
      status: 503,
      code: CHECKOUT_PROVIDER_UNAVAILABLE,
      retryAfterSeconds: UNAVAILABLE_RETRY_SECONDS,
    };
  return undefined;
}

/**
 * The one catch for a checkout route: a domain `ApiError` answers its own code,
 * a provider rate limit or outage answers the typed retryable error, and
 * anything else stays `503 CHECKOUT_NOT_CONFIGURED`.
 */
export function sendCheckoutFailure(res: Response, error: unknown, route: string): Response {
  if (error instanceof ApiError)
    return res
      .status(error.statusCode)
      .json(DETAILED_REFUSALS.has(error.code) ? error.toJSON() : { error: error.code });
  const failure = classifyCheckoutProviderError(error);
  if (!failure) {
    // Anything not classified above is answered 503 CHECKOUT_NOT_CONFIGURED, whatever it was. It
    // used to leave no trace, so a provider's refusal (a 409 from Peable's charge routing took
    // every Oxy One checkout down on 2027-01-02) looked like missing configuration. It is logged
    // with what the provider said, so the cause is in the logs the first time.
    const provider = error instanceof PeableError ? error : undefined;
    logger.error('Checkout failed with an error no one classified', {
      route,
      errorName: error instanceof Error ? error.name : typeof error,
      errorMessage: error instanceof Error ? error.message : String(error),
      providerType: provider?.type,
      providerStatus: provider?.statusCode,
      providerCode: provider?.code,
      providerRequestId: provider?.requestId,
    });
    return res.status(503).json({ error: 'CHECKOUT_NOT_CONFIGURED' });
  }
  const provider = error as PeableError;
  logger.warn('Checkout provider refused or unavailable', {
    route,
    code: failure.code,
    providerType: provider.type,
    providerStatus: provider.statusCode,
    providerCode: provider.code,
    providerRequestId: provider.requestId,
    providerMessage: provider.message,
  });
  res.set('Retry-After', String(failure.retryAfterSeconds));
  return res
    .status(failure.status)
    .json({ error: failure.code, retryAfterSeconds: failure.retryAfterSeconds });
}

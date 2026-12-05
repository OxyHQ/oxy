import { getErrorStatus } from '@oxy.so/core';

/** The translation key for why a review request or appeal did not go through. */
export function reviewErrorKey(error: unknown): string {
  switch (getErrorStatus(error)) {
    case 422:
      return 'aid.review.errors.names';
    case 409:
      return 'aid.review.errors.closed';
    case 503:
      return 'aid.review.errors.notSent';
    default:
      return 'aid.review.errors.generic';
  }
}

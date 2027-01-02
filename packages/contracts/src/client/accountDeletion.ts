/** Why `DELETE /users/me` could not finish, when the person can act on it. */

/**
 * Stable error codes (`error.code` in the API error body). Clients map these
 * through their localization, never the English message.
 */
export const ACCOUNT_DELETION_ERROR_CODES = {
  /** A payment the person made is still settling: wait and try again (409). */
  checkoutPaymentSettling: 'CHECKOUT_PAYMENT_SETTLING',
  /** Whether an open checkout was paid could not be checked: try again later (503). */
  checkoutStatusUnavailable: 'CHECKOUT_STATUS_UNAVAILABLE',
  /** The account still pays for a subscription: cancel it first (409). */
  subscriptionActive: 'SUBSCRIPTION_ACTIVE',
} as const;

export type AccountDeletionErrorCode =
  (typeof ACCOUNT_DELETION_ERROR_CODES)[keyof typeof ACCOUNT_DELETION_ERROR_CODES];

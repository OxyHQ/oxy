/**
 * The ethos view guard, without Zod. Schemas: `../ethos.ts`.
 *
 * Part of `@oxy.so/contracts/client`: never import `zod` here (see `./check.ts`).
 */

import type { EthosBalance, EthosBalanceSummary, EthosBalanceView } from '../ethos';

/**
 * The fields the full {@link EthosBalance} carries beyond the public
 * {@link EthosBalanceSummary} that the API sends ALL-OR-NOTHING. The
 * runtime discriminant between the two views.
 *
 * The V2 blocks (`conduct`, `contribution`, …) are deliberately NOT listed:
 * they are optional on the wire, so requiring them here would make a balance
 * from a server that predates them fail to narrow, hiding the whole private
 * view. Read a V2 block by checking that block.
 */
export const FULL_BALANCE_FIELDS = [
  'positive',
  'negative',
  'breakdown',
  'influence',
  'reliability',
  'recalculatedAt',
  'updatedAt',
] as const satisfies readonly (keyof Omit<EthosBalance, keyof EthosBalanceSummary>)[];

/**
 * Whether a balance came back as the SUBJECT view, and so carries the
 * breakdown / influence / reliability blocks.
 *
 * Checks every extra field rather than one representative: the point of the
 * guard is that the caller then dereferences those blocks, so a partial payload
 * must not narrow.
 *
 * @param balance - A balance from `getEthosBalance`.
 */
export function isFullEthosBalance(balance: EthosBalanceView): balance is EthosBalance {
  return FULL_BALANCE_FIELDS.every((field) => field in balance);
}

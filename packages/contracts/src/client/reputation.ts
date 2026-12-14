/**
 * @deprecated Alias of `./ethos` under the feature's former name (Reputation).
 *
 * Part of `@oxy.so/contracts/client`: never import `zod` here (see `./check.ts`).
 */

import { isFullEthosBalance } from './ethos';

/** @deprecated Use `isFullEthosBalance`. */
export const isFullReputationBalance: typeof isFullEthosBalance = isFullEthosBalance;

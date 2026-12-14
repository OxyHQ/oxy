import { integerCheck, utf16MinLength } from '@oxy.so/contracts';
/**
 * `/ethos` route-plumbing schemas.
 *
 * Only the params/query shapes that have no client-side counterpart live here.
 * Every REQUEST BODY the ethos endpoints accept — `awardEthosSchema`,
 * `createEthosDisputeSchema`, `resolveEthosDisputeSchema`,
 * `upsertEthosRuleSchema`, `reverseEthosTransactionSchema` — is owned
 * by `@oxy.so/contracts`, so the validation this server runs and the input types
 * `@oxy.so/core` exposes are one definition. Import those directly from
 * `@oxy.so/contracts`; do not re-declare them here.
 */
import { z } from 'zod';
import { ethosInfluenceContextSchema } from '@oxy.so/contracts';

/** Route params with :userId (ObjectId or publicKey accepted by the route). */
export const ethosUserIdParams = z.object({
  userId: z.string().trim().check(utf16MinLength(1)),
});

/** Route params with :id (transaction id). */
export const ethosTransactionIdParams = z.object({
  id: z.string().trim().check(utf16MinLength(1)),
});

/** Route params with :id (dispute id). */
export const ethosDisputeIdParams = z.object({
  id: z.string().trim().check(utf16MinLength(1)),
});

/** Pagination query (?limit, ?offset). Coerced from string query values. */
export const ethosPaginationQuery = z.object({
  limit: z.coerce.number().check(integerCheck()).min(1).optional(),
  offset: z.coerce.number().check(integerCheck()).min(0).optional(),
});

/** GET /ethos/:userId/influence — ?context= selects the weight axis. */
export const ethosInfluenceQuery = z.object({
  context: ethosInfluenceContextSchema.optional(),
});

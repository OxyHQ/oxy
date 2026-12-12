import { utf16MinLength } from '@oxy.so/contracts';
import { z } from 'zod';
import {
  organizationDeletionChoicesSchema,
  reauthProofSchema,
  secondFactorCodeSchema,
} from '@oxy.so/contracts';
import { privacySettingsSchema } from './privacy.schemas';

// Shared params for routes with :userId
export const userIdParams = z.object({
  userId: z.string().trim().check(utf16MinLength(1)),
});

// POST /users/search
export const searchUsersBodySchema = z.object({
  query: z.string().trim().check(utf16MinLength(1)),
});

// Maximum number of ids accepted by POST /users/by-ids in a single request.
export const MAX_USERS_BY_IDS = 100;

// POST /users/by-ids
export const USERS_BY_IDS_INCLUDES = ['counts', 'links'] as const;
export type UsersByIdsInclude = (typeof USERS_BY_IDS_INCLUDES)[number];

export const usersByIdsBodySchema = z.object({
  ids: z
    .array(z.string().trim().check(utf16MinLength(1)))
    .min(1, 'ids must not be empty')
    .max(MAX_USERS_BY_IDS, `Cannot request more than ${MAX_USERS_BY_IDS} users at once`),
  /**
   * The expensive parts to compute for each user. Omitted = both, exactly as
   * before, so no caller changes. `counts` = follower/following totals;
   * `links` = profile link documents. A part not asked for is ABSENT from the
   * response, never an empty stand-in.
   */
  include: z.array(z.enum(USERS_BY_IDS_INCLUDES)).optional(),
});

// DELETE /users/me
// An account with a Commons key signs the deletion with it; an account without
// one confirms with a code emailed for this deletion (its password when it has
// no email). Either adds its
// authenticator code when it has one.
export const deleteAccountSchema = z.object({
  signature: z.string().trim().check(utf16MinLength(1)).optional(),
  timestamp: z.number().optional(),
  /** An account without a key: a code just sent to its email, or its password without one (+ its authenticator code). */
  reauth: reauthProofSchema.optional(),
  /** An account with a key AND an authenticator: its code or a backup code. */
  totpCode: secondFactorCodeSchema.optional(),
  confirmText: z.string().trim().check(utf16MinLength(1)),
  /**
   * What to do with each organization the person is the ONLY owner of, keyed by its
   * account id (see `GET /users/me/deletion-check`). Optional: one not named gets the
   * default outcome, and deleting the account is never refused because of one.
   */
  organizations: organizationDeletionChoicesSchema.optional(),
});
export type DeleteAccountBody = z.infer<typeof deleteAccountSchema>;

// GET /users/me/export — signed self-sovereign data export ("credible exit").
// `ndjson` streams each section as newline-delimited JSON for large accounts.
export const identityExportQuerySchema = z.object({
  format: z.enum(['json', 'ndjson']).optional(),
});

// Pagination query schema
export const paginationQuerySchema = z.object({
  limit: z.string().regex(/^\d+$/).optional(),
  offset: z.string().regex(/^\d+$/).optional(),
});

// PUT /users/:userId/privacy
export const updatePrivacyBodySchema = z.object({
  privacySettings: privacySettingsSchema,
});

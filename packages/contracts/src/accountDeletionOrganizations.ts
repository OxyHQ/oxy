/**
 * Deleting a personal account that SOLELY owns organizations (OxyHQ/oxy#2602).
 *
 * Deleting a person is never blocked by the organizations they own. Before they
 * confirm, `GET /users/me/deletion-check` tells them which organizations they
 * are the only active owner of, and who could take them over; the delete body
 * may then carry one decision per such organization. An organization they do
 * not decide about gets the default outcome in the SAME transaction as the
 * deletion: ownership passes to its best active member (an admin first, else
 * the longest-standing one), or, with nobody else in it, the organization is
 * closed with the person.
 *
 * The check exposes only what a co-member already sees: an account id, a public
 * display name, a role. Never a legal name, never an email.
 */

import { z } from 'zod';
import { utf16MaxLength, utf16MinLength } from './stringChecks';

/** Most candidates the check lists per organization (admins first, then the longest standing). */
export const DELETION_CHECK_MAX_TRANSFER_CANDIDATES = 20;

/** Most organizations one delete request may decide about. */
export const DELETION_ORGANIZATION_CHOICES_MAX = 50;

/** Longest account id accepted in a choice; ids are opaque text, this only bounds the request. */
const ACCOUNT_ID_MAX_LENGTH = 64;

const accountIdSchema = z
  .string()
  .trim()
  .check(utf16MinLength(1))
  .check(utf16MaxLength(ACCOUNT_ID_MAX_LENGTH));

/** Hand the organization to another active member, who becomes its owner. */
export const organizationTransferChoiceSchema = z.strictObject({
  action: z.literal('transfer'),
  toUserId: accountIdSchema,
});

/** Close the organization together with the person, even when other people belong to it. */
export const organizationDeleteChoiceSchema = z.strictObject({
  action: z.literal('delete'),
});

export const organizationDeletionChoiceSchema = z.discriminatedUnion('action', [
  organizationTransferChoiceSchema,
  organizationDeleteChoiceSchema,
]);

/**
 * `organizations` in the `DELETE /users/me` body: the person's decision per
 * organization they solely own, keyed by that organization's account id. An
 * organization not named here gets the default outcome.
 */
export const organizationDeletionChoicesSchema = z
  .record(accountIdSchema, organizationDeletionChoiceSchema)
  .refine((choices) => Object.keys(choices).length <= DELETION_ORGANIZATION_CHOICES_MAX, {
    message: `At most ${DELETION_ORGANIZATION_CHOICES_MAX} organizations can be decided in one request`,
  });

export const ORGANIZATION_DELETION_ERROR_CODES = {
  /** A named organization is not one the person solely owns. */
  notSoleOwned: 'ORGANIZATION_NOT_SOLELY_OWNED',
  /** A `transfer` target is not an active member of that organization. */
  invalidTransferTarget: 'ORGANIZATION_TRANSFER_TARGET_INVALID',
} as const;

export type OrganizationDeletionErrorCode =
  (typeof ORGANIZATION_DELETION_ERROR_CODES)[keyof typeof ORGANIZATION_DELETION_ERROR_CODES];

export type OrganizationDeletionChoice = z.infer<typeof organizationDeletionChoiceSchema>;
export type OrganizationDeletionChoices = z.infer<typeof organizationDeletionChoicesSchema>;

/** An active member who could take an organization over. Nothing a co-member cannot already see. */
export const deletionTransferCandidateSchema = z.strictObject({
  userId: z.string(),
  displayName: z.string().nullable(),
  role: z.string(),
});

/** A non-personal account the person is the ONLY active owner of. */
export const soleOwnedOrganizationSchema = z.strictObject({
  accountId: z.string(),
  kind: z.string(),
  /** The public display name (the handle when the account has none); never a legal name. */
  displayName: z.string().nullable(),
  /** Always 0 here: an account with another active owner is not listed. */
  otherOwners: z.number().int().nonnegative(),
  /** Active members other than the person, of any role. */
  otherMembers: z.number().int().nonnegative(),
  /** Admins first, then the longest standing; capped at {@link DELETION_CHECK_MAX_TRANSFER_CANDIDATES}. */
  transferCandidates: z.array(deletionTransferCandidateSchema),
});

export const deletionCheckResponseSchema = z.strictObject({
  ownedOrganizations: z.array(soleOwnedOrganizationSchema),
});

export type DeletionTransferCandidate = z.infer<typeof deletionTransferCandidateSchema>;
export type SoleOwnedOrganization = z.infer<typeof soleOwnedOrganizationSchema>;
export type DeletionCheckResponse = z.infer<typeof deletionCheckResponseSchema>;

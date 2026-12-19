import { isoDateTime, utf16MaxLength, utf16MinLength } from './stringChecks';
import { z } from 'zod';

/** Omitted means the existing grant; an explicit set only narrows that authority. */
export const serviceTokenScopesSchema = z
  .array(z.string().trim().check(utf16MinLength(1)).check(utf16MaxLength(128)))
  .min(1)
  .max(100)
  .refine((scopes) => new Set(scopes).size === scopes.length, 'Requested scopes must be unique')
  .transform((scopes) => [...scopes].sort());
export const serviceTokenOptionsSchema = z
  .object({ scopes: serviceTokenScopesSchema.optional() })
  .strict();
export type ServiceTokenOptions = z.input<typeof serviceTokenOptionsSchema>;

/** First-party authority is issued only to an attested, live Oxy workload. */
export const serviceAuthoritySchema = z.enum(['first_party', 'external']);
export type ServiceAuthority = z.infer<typeof serviceAuthoritySchema>;

/** The one Peable merchant Oxy's own products sell on (oxy ADR 0076). */
export const OXY_COMMERCE_MERCHANT = 'oxy';

/** An app scope on that merchant: a lowercase slug, 2 to 32 characters, starting with a letter. */
export const COMMERCE_APP_SCOPE_PATTERN = /^[a-z][a-z0-9_]{1,31}$/;

/**
 * A first-party application's place on Peable (ADR 0076, Peable ADR 0027 D3):
 * its registry `commerce` declaration, answered by Oxy's live introspection of
 * the verified caller. Never read from a header or a token claim.
 */
export const firstPartyCommerceSchema = z
  .object({
    merchant: z.literal(OXY_COMMERCE_MERCHANT),
    app: z.string().regex(COMMERCE_APP_SCOPE_PATTERN),
  })
  .strict();
export type FirstPartyCommerce = z.infer<typeof firstPartyCommerceSchema>;

/** Only a live first-party workload carries a commerce declaration. */
const noCommerce = { commerce: z.never().optional() };

const resourceIdentity = {
  active: z.literal(true),
  accountId: z.string().check(utf16MinLength(1)),
  applicationId: z.string().check(utf16MinLength(1)),
  credentialId: z.string().check(utf16MinLength(1)),
  environment: z.enum(['production', 'staging', 'development']),
  audience: z.string().check(utf16MinLength(1)),
  expiresAt: z.string().check(isoDateTime()),
};

/**
 * No scope list exists in the internal authority variant. `commerce` is present
 * only when the application's registry entry declares one.
 */
export const firstPartyServicePrincipalSchema = z.object({
  ...resourceIdentity,
  authority: z.literal('first_party'),
  scopes: z.never().optional(),
  commerce: firstPartyCommerceSchema.optional(),
});
export const externalServicePrincipalSchema = z.object({
  ...resourceIdentity,
  ...noCommerce,
  authority: z.literal('external'),
  scopes: z.array(z.string().check(utf16MinLength(1))),
});
export const servicePrincipalSchema = z.discriminatedUnion('authority', [
  firstPartyServicePrincipalSchema,
  externalServicePrincipalSchema,
]);
export const serviceIntrospectionSchema = z.union([
  z.object({ active: z.literal(false) }),
  servicePrincipalSchema,
]);
export type FirstPartyServicePrincipal = z.infer<typeof firstPartyServicePrincipalSchema>;
export type ServicePrincipal = z.infer<typeof servicePrincipalSchema>;
export type ServiceIntrospection = z.infer<typeof serviceIntrospectionSchema>;

/** A resource receiver introspects services, external keys and human sessions distinctly. */
const sessionIdentity = {
  ...noCommerce,
  active: z.literal(true),
  kind: z.literal('session'),
  permissions: z.array(z.string()),
  accountId: z.string().check(utf16MinLength(1)),
  requesterAccountId: z.string().check(utf16MinLength(1)),
  effectiveAccountId: z.string().check(utf16MinLength(1)),
  expiresAt: z.string().check(isoDateTime()),
};
export const resourcePrincipalSchema = z.union([
  firstPartyServicePrincipalSchema.extend({
    kind: z.literal('service'),
    permissions: z.array(z.string()),
  }),
  externalServicePrincipalSchema.extend({
    kind: z.literal('service'),
    permissions: z.array(z.string()),
  }),
  z.object({
    ...noCommerce,
    active: z.literal(true),
    kind: z.literal('key'),
    expiresAt: z.string().check(isoDateTime()).optional(),
    permissions: z.array(z.string()),
    authority: z.literal('external'),
    accountId: z.string().check(utf16MinLength(1)),
    applicationId: z.string().check(utf16MinLength(1)),
    credentialId: z.string().check(utf16MinLength(1)),
    environment: z.enum(['production', 'staging', 'development']),
    scopes: z.array(z.string().check(utf16MinLength(1))),
  }),
  z.object({
    ...sessionIdentity,
    authority: z.literal('first_party'),
    applicationId: z.null(),
    scopes: z.never().optional(),
  }),
  z.object({
    ...sessionIdentity,
    authority: z.literal('external'),
    applicationId: z.string().check(utf16MinLength(1)),
    scopes: z.array(z.string().check(utf16MinLength(1))),
  }),
]);
export const resourceIntrospectionSchema = z.union([
  z.object({ active: z.literal(false) }),
  resourcePrincipalSchema,
]);
export type ResourcePrincipal = z.infer<typeof resourcePrincipalSchema>;
export type ResourceIntrospection = z.infer<typeof resourceIntrospectionSchema>;

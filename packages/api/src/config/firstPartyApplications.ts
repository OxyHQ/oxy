/**
 * Exact ids of first-party applications whose authority Oxy's own routes
 * check by id.
 *
 * An id here is a database authority, not a label: a route that admits one
 * application compares these bytes, and `scripts/seedOxyApplicationsSpecs.ts`
 * registers the application under the same id, so a re-seed can never move
 * the authority to another row.
 */

/** Clarity's public, signed-in client (clarity.surf and the Clarity apps). */
export const CLARITY_APPLICATION_ID = '01a0646a-2382-74a3-a795-788924d55722';

/**
 * Clarity's BACKEND application: the internal service Clarity's API attests
 * as (ADR 0026, role `oxy-clarity-task`). It is the only caller of Oxy's
 * resource-authority endpoints (`routes/resourceIntrospection.ts`) and the
 * consumer of the `clarity-kaana` metered relationship.
 */
export const CLARITY_BACKEND_APPLICATION_ID = '01a0648b-8d73-70ad-8e67-1c07ddc5eb6e';

/**
 * Alia's canonical recipient for own service events and agent requests. It is
 * also the application the Gemies backend attests as (role `oxy-alia-task`), so
 * "Gemies calls Oxy" means a service principal of THIS application until the
 * cut-over (`GEMIES_APPLICATION_ID` in the seed specs is its public client).
 */
export const ALIA_APPLICATION_ID = '6a2f851751b784a86fd0e934';

/**
 * CrowdSource's application: it reads the juror eligibility signals of the
 * account it acts for (`GET /civic/service/eligibility`, ADR 0070).
 */
export const CROWDSOURCE_APPLICATION_ID = '6a6947b30fe72510b411252f';

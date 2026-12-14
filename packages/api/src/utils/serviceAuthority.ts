import { includesScope } from './applicationScopes';

/**
 * What a verified service principal may do: the ONE rule every service gate uses (ADR 0066, "Capabilities").
 *
 * Oxy's own services (`authority: 'first_party'`: the live workload of an application in the code registry,
 * `scripts/seedOxyApplicationsSpecs.ts`, as `resolveLiveAgencyServicePrincipal` re-reads it) are never asked for a
 * permission: they hold every scope and every capability, derived from that identity and never stored per
 * application, so nothing can be missing, drift or need a grant. A third party (`external`: a customer key, OAuth)
 * holds exactly what it was granted. Call these only with a principal re-read live.
 */

type ServicePrincipalAuthority = {
  authority?: 'first_party' | 'external';
  scopes?: readonly string[];
  capabilities?: readonly string[];
};

/** Whether `principal` holds the scope `externalScope`: always for Oxy's own services, else when it was granted. */
export function hasServiceAuthority(
  principal: ServicePrincipalAuthority | null | undefined,
  externalScope: string,
): boolean {
  return (
    principal?.authority === 'first_party' || includesScope(principal?.scopes ?? [], externalScope)
  );
}

/**
 * Whether `principal` holds the application capability `capability` (`safety:<action>:v1`, `catalog:<app>`,
 * `agency:coordinate`, `organizations:import:<namespace>`…): always for Oxy's own services, else when the
 * application was granted it (`applications.capabilities`). A gate on a principal's capabilities calls this and
 * nothing else; `scripts/check-service-capability-gates.mjs` refuses one that reads the list itself.
 */
export function hasServiceCapability(
  principal: ServicePrincipalAuthority | null | undefined,
  capability: string,
): boolean {
  return (
    principal?.authority === 'first_party' || principal?.capabilities?.includes(capability) === true
  );
}

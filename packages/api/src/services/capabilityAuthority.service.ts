import { accountClosureFences } from '../db/schema/accountClosureFences';
import { resolveFirstPartyTask, taskAllowsEffectiveAccount } from './firstPartyTasks.service';
import { liveFirstPartyCatalog } from './firstPartyTaskAuthority.service';
import { hasServiceAuthority, hasServiceCapability } from '../utils/serviceAuthority';
import { isSupervised } from './supervisionPolicy.service';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNull, or } from '@oxy.so/db/drizzle';
import {
  type AppCapabilityCatalog,
  catalogToolAllowsActor,
  type ExecutionActorRef,
  type AutonomyLevel,
  type CapabilityCatalogBinding,
  type CapabilityTicketClaims,
  type GrantLimit,
  type PolicyDecision,
  type ResourceRef,
} from '@oxy.so/contracts';
import { issueCapabilityTicket } from '@oxy.so/core/server';
import { capabilityTicketSigningConfig } from '../config/capabilityTicketSigning';
import { getDb } from '../config/postgres';
import {
  accountCapabilityPolicies,
  appCapabilityCatalogRegistrations,
  capabilityExecutionAuthorizations,
  delegationCapabilities,
  delegationGrants,
  delegationLimits,
  delegationToolOverrides,
  type DelegationGrantRow,
} from '../db/schema/agency';
import { users } from '../db/schema/users';
import accountService from './account.service';
import { loadLiveCeiling } from './agentRequesterCeiling.service';
import { revalidateForegroundRequester } from './foregroundCapabilityRequester.service';
import { readLiveAgentKey } from './agentKeyAuthority.service';
import { activeCapabilityCatalog } from './capabilityCatalog.service';
import { resolveLiveAgencyCoordinator } from './agencyServicePrincipal.service';
import { AGENCY_COORDINATE_CAPABILITY } from '../utils/applicationCapabilities';
import { autonomousSensitiveToolLimitError, grantAllowsTool } from './capabilityGrantPolicy';
import { capabilityLimitError } from './capabilityLimitPolicy';
import { resolveDelegatedRequester } from './firstPartyDelegation.service';
import { platformReceiver } from '../utils/firstPartyDelegation';
import { ForbiddenError } from '../utils/error';

const AUTONOMY_RANK: Readonly<Record<AutonomyLevel, number>> = {
  read_only: 0,
  draft: 1,
  execute_on_request: 2,
  autonomous: 3,
};
export interface CapabilityCoordinatorPrincipal {
  applicationId: string;
  credentialId: string;
}

export interface AuthorityRequest {
  authority?: 'first_party' | 'external';
  executionAuthorizationId: string;
  coordinator: CapabilityCoordinatorPrincipal;
  /** Required when durable automation authority is materialized for one run. */
  runId?: string;
  stepId?: string;
  /** Supplied only by the new pinned-catalogue invocation lane. */
  expectedCatalog?: CapabilityCatalogBinding;
}

export interface AuthorityResult {
  decision: PolicyDecision;
  ticket?: string;
  claims?: CapabilityTicketClaims;
  resolvedAuthority?: {
    capabilities: string[];
    limits: GrantLimit[];
    autonomy: AutonomyLevel;
  };
}

/**
 * The standing bound an agent acts under on somebody else's account: its owner's
 * DelegationGrant, or (ADR 0042) its owner's published ceiling for whoever uses
 * it. Both are judged by the same tool, limit and autonomy rules below.
 */
interface AgentBound {
  source: { kind: 'grant'; id: string } | { kind: 'ceiling'; id: string };
  boundCatalog: AppCapabilityCatalog;
  capabilityPackages: DelegationGrantRow['capabilityPackages'];
  capabilities: string[];
  overrides: Array<{ tool: string; decision: 'allow' | 'deny' }>;
  limits: GrantLimit[];
  maximumAutonomy: AutonomyLevel;
}

type ExecutionAuthorizationRow = typeof capabilityExecutionAuthorizations.$inferSelect;

export function mostRestrictiveAutonomy(levels: readonly AutonomyLevel[]): AutonomyLevel {
  if (levels.length === 0) return 'read_only';
  return levels.reduce((result, level) =>
    AUTONOMY_RANK[level] < AUTONOMY_RANK[result] ? level : result,
  );
}

function mergeLimits(
  primary: readonly GrantLimit[],
  narrowing: readonly GrantLimit[],
): GrantLimit[] {
  const merged = new Map(primary.map((limit) => [`${limit.tool}\0${limit.key}`, limit]));
  for (const limit of narrowing) {
    const mapKey = `${limit.tool}\0${limit.key}`;
    const current = merged.get(mapKey);
    if (!current) {
      merged.set(mapKey, limit);
    } else if (typeof current.value === 'number' && typeof limit.value === 'number') {
      merged.set(mapKey, { ...limit, value: Math.min(current.value, limit.value) });
    } else if (current.value !== limit.value) {
      throw new Error(`Execution limit ${limit.tool}.${limit.key} conflicts with the delegation`);
    }
  }
  return [...merged.values()];
}

async function requesterCanOperate(
  requesterAccountId: string,
  accountId: string,
): Promise<boolean> {
  const access = await accountService.resolveEffectiveAccess(requesterAccountId, accountId);
  return access?.permissions.includes('account:act_as') ?? false;
}

async function loadExecutionAuthorization(
  request: AuthorityRequest,
  now: Date,
): Promise<ExecutionAuthorizationRow | null> {
  const [authorization] = await getDb()
    .select()
    .from(capabilityExecutionAuthorizations)
    .where(
      and(
        eq(capabilityExecutionAuthorizations.id, request.executionAuthorizationId),
        eq(
          capabilityExecutionAuthorizations.coordinatorApplicationId,
          request.coordinator.applicationId,
        ),
        eq(
          capabilityExecutionAuthorizations.coordinatorCredentialId,
          request.coordinator.credentialId,
        ),
        isNull(capabilityExecutionAuthorizations.revokedAt),
        gt(capabilityExecutionAuthorizations.expiresAt, now),
      ),
    )
    .limit(1);
  return authorization ?? null;
}

function actorOf(authorization: ExecutionAuthorizationRow): ExecutionActorRef {
  if (authorization.actorType === 'alia') {
    return { type: 'alia', ownerAccountId: authorization.ownerAccountId };
  }
  if (!authorization.actorAccountId)
    throw new Error('Agent execution authorization has no actor account');
  return { type: authorization.actorType, accountId: authorization.actorAccountId };
}

function resourceOf(authorization: ExecutionAuthorizationRow): ResourceRef {
  return {
    appId: authorization.resourceApp,
    effectiveAccountId: authorization.effectiveAccountId,
    resourceType: authorization.resourceType,
    resourceId: authorization.resourceKey,
  };
}

async function loadGrant(
  authorization: ExecutionAuthorizationRow,
  actorAccountId: string,
  now: Date,
): Promise<AgentBound | null> {
  const db = getDb();
  const [grant] = await db
    .select()
    .from(delegationGrants)
    .where(
      and(
        eq(delegationGrants.ownerAccountId, authorization.ownerAccountId),
        eq(delegationGrants.actorAccountId, actorAccountId),
        eq(delegationGrants.resourceApp, authorization.resourceApp),
        eq(delegationGrants.effectiveAccountId, authorization.effectiveAccountId),
        eq(delegationGrants.resourceType, authorization.resourceType),
        eq(delegationGrants.resourceKey, authorization.resourceKey),
        isNull(delegationGrants.revokedAt),
        or(isNull(delegationGrants.expiresAt), gt(delegationGrants.expiresAt, now)),
      ),
    )
    .orderBy(desc(delegationGrants.createdAt))
    .limit(1);
  if (!grant) return null;
  if (!grant.catalogRegistrationId) return null;
  const [registrations, capabilities, overrides, limits] = await Promise.all([
    db
      .select({ catalog: appCapabilityCatalogRegistrations.catalog })
      .from(appCapabilityCatalogRegistrations)
      .where(
        and(
          eq(appCapabilityCatalogRegistrations.id, grant.catalogRegistrationId),
          eq(appCapabilityCatalogRegistrations.appSlug, grant.resourceApp),
        ),
      )
      .limit(1),
    db
      .select({ capability: delegationCapabilities.capability })
      .from(delegationCapabilities)
      .where(eq(delegationCapabilities.grantId, grant.id)),
    db
      .select({ tool: delegationToolOverrides.tool, decision: delegationToolOverrides.decision })
      .from(delegationToolOverrides)
      .where(eq(delegationToolOverrides.grantId, grant.id)),
    db
      .select({
        tool: delegationLimits.tool,
        key: delegationLimits.key,
        value: delegationLimits.value,
      })
      .from(delegationLimits)
      .where(
        and(eq(delegationLimits.grantId, grant.id), eq(delegationLimits.tool, authorization.tool)),
      ),
  ]);
  const registration = registrations[0];
  if (!registration) return null;
  return {
    source: { kind: 'grant', id: grant.id },
    boundCatalog: registration.catalog,
    capabilityPackages: grant.capabilityPackages,
    capabilities: capabilities.map((entry) => entry.capability),
    overrides,
    limits,
    maximumAutonomy: grant.maximumAutonomy,
  };
}

/**
 * The owner's published ceiling for this agent and app (ADR 0042), when the
 * authorization names it. It bounds the agent only on the requester's OWN
 * authority (`ownerAccountId === requesterAccountId`) and only at the app's
 * account root of the effective account; anything else is refused rather than
 * stretched.
 */
async function loadCeilingBound(
  authorization: ExecutionAuthorizationRow,
  actorAccountId: string,
  catalog: AppCapabilityCatalog,
): Promise<AgentBound | null> {
  if (!authorization.ceilingId) return null;
  if (
    authorization.ownerAccountId !== authorization.requesterAccountId ||
    authorization.resourceType !== catalog.accountResourceType ||
    authorization.resourceKey !== authorization.effectiveAccountId
  )
    return null;
  const live = await loadLiveCeiling(authorization.ceilingId);
  if (
    !live ||
    live.row.agentAccountId !== actorAccountId ||
    live.row.appSlug !== authorization.resourceApp
  )
    return null;
  return {
    source: { kind: 'ceiling', id: live.row.id },
    boundCatalog: live.boundCatalog,
    capabilityPackages: live.row.capabilityPackages,
    capabilities: live.row.capabilities,
    overrides: live.row.toolOverrides,
    limits: live.row.limits.filter((limit) => limit.tool === authorization.tool),
    maximumAutonomy: live.row.maximumAutonomy,
  };
}

/**
 * An agent acting AS ITSELF: the effective account is the agent's own bot
 * account (ADR 0018, addendum "An agent acts as itself").
 *
 * That needs no `DelegationGrant`, because nobody is delegating anything: the
 * mailbox, the posts and the sign-ups belong to the bot. What authorizes it is
 * what authorizes every agent run — the actor is a live `bot`, the coordinator
 * is a live agency coordinator — plus the requester checks every non-requester
 * actor already passes below: a human who currently holds `account:act_as` over
 * the bot (its owner, or an operator the owner appointed). A bot is never its
 * own requester here; that lane is the agent KEY (`autonomousSelf`), which
 * proves possession of the bot's own credential.
 *
 * The equality is the whole rule. Any other effective account — the owner's,
 * another bot the same person operates, an organization — still needs a grant
 * naming exactly that resource.
 */
function agentActsOnItsOwnAccount(authorization: ExecutionAuthorizationRow): boolean {
  return (
    authorization.actorType === 'agent' &&
    authorization.actorAccountId !== null &&
    authorization.actorAccountId === authorization.effectiveAccountId &&
    authorization.requesterAccountId !== authorization.actorAccountId
  );
}

function denied(reason: string): AuthorityResult {
  return { decision: { allowed: false, reason } };
}

export async function evaluateCapabilityAuthority(
  request: AuthorityRequest,
  options: { issueTicket?: boolean; includeResolvedAuthority?: boolean; now?: Date } = {},
): Promise<AuthorityResult> {
  const now = options.now ?? new Date();
  const authorization = await loadExecutionAuthorization(request, now);
  if (!authorization) return denied('execution_authorization_not_active');
  const firstParty = authorization.authority === 'first_party';
  if (firstParty && request.authority !== 'first_party')
    return denied('task_requires_first_party_presenter');
  const coordinator = await resolveLiveAgencyCoordinator(
    request.coordinator.applicationId,
    request.coordinator.credentialId,
    firstParty ? 'first_party' : 'external',
  );
  if (
    !coordinator ||
    !hasServiceCapability(coordinator, AGENCY_COORDINATE_CAPABILITY) ||
    !hasServiceAuthority(coordinator, 'capability-tickets:issue')
  )
    return denied('coordinator_no_longer_authorized');
  const delegated = firstParty && !authorization.taskId && !authorization.requesterSessionId;
  if (delegated) {
    // ADR 0066: the coordinator's declared authority, checked again now.
    if (
      authorization.requesterSessionBindingDigest ||
      authorization.ceilingId ||
      authorization.ownerAccountId !== authorization.effectiveAccountId
    )
      return denied('own_task_provenance_invalid');
    try {
      await resolveDelegatedRequester(
        {
          applicationId: coordinator.applicationId,
          on: platformReceiver('tools'),
          effect: authorization.maximumAutonomy === 'read_only' ? 'read' : 'write',
          accountId: authorization.effectiveAccountId,
          requesterAccountId: authorization.requesterAccountId,
        },
        { record: false },
      );
    } catch (error) {
      if (error instanceof ForbiddenError) return denied('delegation_no_longer_declared');
      throw error;
    }
  } else if (firstParty) {
    if (
      !authorization.requesterSessionId ||
      !authorization.requesterSessionBindingDigest ||
      authorization.ceilingId ||
      authorization.ownerAccountId !== authorization.effectiveAccountId
    )
      return denied('own_task_provenance_invalid');
    const rootTask = authorization.taskId
      ? await resolveFirstPartyTask(authorization.taskId, request.coordinator)
      : null;
    if (
      authorization.taskId &&
      (!rootTask ||
        rootTask.requesterAccountId !== authorization.requesterAccountId ||
        !(await taskAllowsEffectiveAccount(
          rootTask,
          authorization.effectiveAccountId,
          actorOf(authorization),
        )))
    )
      return denied('task_root_no_longer_authorized');
    // A scheduled task outlives the sign-in that created it; the original task
    // row is revocable and account membership/actor/credentials are checked below.
    if (
      !rootTask &&
      authorization.kind === 'direct_request' &&
      !(await revalidateForegroundRequester(
        {
          sessionId: authorization.requesterSessionId,
          principalAccountId: authorization.requesterAccountId,
          subjectAccountId: authorization.effectiveAccountId,
          digest: authorization.requesterSessionBindingDigest,
        },
        coordinator,
      ))
    )
      return denied('task_requester_no_longer_authorized');
  }
  const safetySubjects = [
    ...new Set([
      authorization.requesterAccountId,
      authorization.ownerAccountId,
      authorization.effectiveAccountId,
    ]),
  ];
  if ((await Promise.all(safetySubjects.map((accountId) => isSupervised(accountId)))).some(Boolean))
    return denied('supervised_delegation_unsupported');
  if (
    authorization.requesterAuthMethodId &&
    !(await readLiveAgentKey({
      authMethodId: authorization.requesterAuthMethodId,
      authMethodOwnerId: authorization.requesterAccountId,
    }))
  )
    return denied('requester_autonomous_credential_not_active');
  if (authorization.actorType === 'requester' && !firstParty) {
    if (
      !authorization.requesterSessionId ||
      !authorization.requesterSessionBindingDigest ||
      authorization.kind !== 'direct_request' ||
      authorization.maximumAutonomy !== 'read_only' ||
      authorization.actorAccountId !== authorization.requesterAccountId ||
      authorization.ownerAccountId !== authorization.effectiveAccountId ||
      authorization.resourceApp !== 'oxy' ||
      authorization.resourceType !== 'account' ||
      authorization.resourceKey !== authorization.effectiveAccountId ||
      !(await revalidateForegroundRequester(
        {
          sessionId: authorization.requesterSessionId,
          principalAccountId: authorization.requesterAccountId,
          subjectAccountId: authorization.effectiveAccountId,
          digest: authorization.requesterSessionBindingDigest,
        },
        coordinator,
      ))
    )
      return denied('foreground_requester_no_longer_authorized');
  }
  const autonomousSelf =
    !!authorization.requesterAuthMethodId &&
    authorization.actorType === 'agent' &&
    authorization.actorAccountId === authorization.requesterAccountId &&
    authorization.ownerAccountId === authorization.requesterAccountId &&
    authorization.effectiveAccountId === authorization.requesterAccountId;
  const agentOwnAccount = agentActsOnItsOwnAccount(authorization);

  let runId: string;
  let stepId: string | undefined;
  if (authorization.kind === 'automation') {
    if (!request.runId) return denied('automation_run_identity_missing');
    runId = request.runId;
    stepId = request.stepId;
  } else {
    if (!authorization.runId) return denied('direct_request_run_identity_missing');
    if (request.runId !== undefined || request.stepId !== undefined) {
      return denied('direct_request_runtime_scope_override');
    }
    runId = authorization.runId;
    stepId = authorization.stepId ?? undefined;
  }
  if (
    (firstParty || authorization.actorType !== 'requester') &&
    !autonomousSelf &&
    !(await requesterCanOperate(authorization.requesterAccountId, authorization.effectiveAccountId))
  ) {
    return denied('requester_lacks_current_account_authority');
  }
  if (
    (firstParty || authorization.actorType !== 'requester') &&
    !autonomousSelf &&
    !(await requesterCanOperate(authorization.requesterAccountId, authorization.ownerAccountId))
  ) {
    return denied('requester_lacks_grant_owner_authority');
  }

  const registration = firstParty
    ? await liveFirstPartyCatalog(authorization.resourceApp)
    : await activeCapabilityCatalog(authorization.resourceApp);
  if (!registration) return denied('catalog_not_registered');
  if (
    (firstParty || authorization.actorType === 'requester') &&
    (authorization.requesterCatalogRegistrationId !== registration.id ||
      authorization.requesterCatalogVersion !== registration.version ||
      authorization.requesterCatalogDigest !== registration.digest)
  )
    return denied('foreground_approved_catalog_no_longer_current');
  if (
    request.expectedCatalog &&
    (request.expectedCatalog.registrationId !== registration.id ||
      request.expectedCatalog.version !== registration.version ||
      request.expectedCatalog.digest !== registration.digest)
  )
    return denied('ticket_catalog_no_longer_current');
  const tool = registration.catalog.tools.find((entry) => entry.name === authorization.tool);
  if (!tool || !tool.exposure.includes('internal')) return denied('tool_not_exposed_internally');
  // The catalogue says who may execute the tool (a requester only where it is
  // named). Re-read on every ticket and introspection, so a catalogue that
  // narrows its actors withdraws authority already created for the others.
  if (!catalogToolAllowsActor(tool, authorization.actorType))
    return denied('tool_not_available_to_actor');
  if (!firstParty && authorization.actorType === 'requester' && tool.effect !== 'read')
    return denied('foreground_effect_not_allowed');
  if (!tool.resourceTypes.includes(authorization.resourceType))
    return denied('resource_type_mismatch');

  const [policy] = await getDb()
    .select()
    .from(accountCapabilityPolicies)
    .where(
      and(
        eq(accountCapabilityPolicies.accountId, authorization.effectiveAccountId),
        eq(accountCapabilityPolicies.appSlug, authorization.resourceApp),
      ),
    )
    .limit(1);
  if (
    policy?.deniedCapabilities.some((capability) => tool.requiredCapabilities.includes(capability))
  ) {
    return denied('account_policy_denied_capability');
  }

  const actor = actorOf(authorization);
  if (authorization.ceilingId && (actor.type !== 'agent' || autonomousSelf || agentOwnAccount)) {
    return denied('ceiling_requires_agent_on_requester_account');
  }
  let bound: AgentBound | null = null;
  let grantAutonomy: AutonomyLevel = 'autonomous';
  let limits = authorization.limits.filter((limit) => limit.tool === authorization.tool);
  if (limits.length !== authorization.limits.length) return denied('execution_limit_tool_mismatch');
  const authorizationLimitError = capabilityLimitError(limits, [tool], authorization.resourceType);
  if (authorizationLimitError) return denied(authorizationLimitError);
  const authorizationSensitiveLimitError = autonomousSensitiveToolLimitError(
    authorization.maximumAutonomy,
    tool,
    limits,
  );
  if (authorizationSensitiveLimitError) return denied(authorizationSensitiveLimitError);
  if (actor.type === 'agent' && !autonomousSelf) {
    const [actorRow] = await getDb()
      .select({
        kind: users.kind,
        accountStatus: users.accountStatus,
        fence: accountClosureFences.accountId,
      })
      .from(users)
      .leftJoin(accountClosureFences, eq(accountClosureFences.accountId, users.id))
      .where(eq(users.id, actor.accountId))
      .limit(1);
    if (
      !actorRow ||
      actorRow.kind !== 'bot' ||
      actorRow.accountStatus !== 'active' ||
      actorRow.fence !== null
    ) {
      return denied('actor_is_not_an_active_bot_account');
    }
  }
  if (!firstParty && actor.type === 'agent' && !autonomousSelf && !agentOwnAccount) {
    const byCeiling = authorization.ceilingId !== null;
    bound = byCeiling
      ? await loadCeilingBound(authorization, actor.accountId, registration.catalog)
      : await loadGrant(authorization, actor.accountId, now);
    if (!bound) return denied(byCeiling ? 'agent_ceiling_not_active' : 'agent_has_no_active_grant');
    if (
      !grantAllowsTool(
        tool,
        {
          capabilities: bound.capabilities,
          overrides: bound.overrides,
          capabilityPackages: bound.capabilityPackages,
        },
        bound.boundCatalog.tools.find((entry) => entry.name === tool.name),
      )
    ) {
      return denied(byCeiling ? 'ceiling_does_not_allow_tool' : 'grant_does_not_allow_tool');
    }
    grantAutonomy = bound.maximumAutonomy;
    const grantLimitError = capabilityLimitError(bound.limits, [tool], authorization.resourceType);
    if (grantLimitError) return denied(grantLimitError);
    const grantSensitiveLimitError = autonomousSensitiveToolLimitError(
      grantAutonomy,
      tool,
      bound.limits,
    );
    if (grantSensitiveLimitError) return denied(grantSensitiveLimitError);
    try {
      limits = mergeLimits(bound.limits, limits);
    } catch {
      return denied('execution_limits_conflict_with_grant');
    }
  }

  const effectiveAutonomy = mostRestrictiveAutonomy([
    authorization.maximumAutonomy,
    grantAutonomy,
    policy?.maximumAutonomy ?? 'autonomous',
  ]);
  if (AUTONOMY_RANK[effectiveAutonomy] < AUTONOMY_RANK[authorization.maximumAutonomy]) {
    return denied('requested_autonomy_exceeds_effective_policy');
  }
  if (authorization.kind === 'direct_request' && effectiveAutonomy === 'autonomous') {
    return denied('direct_request_cannot_be_autonomous');
  }
  if (
    tool.effect !== 'read' &&
    AUTONOMY_RANK[effectiveAutonomy] < AUTONOMY_RANK.execute_on_request
  ) {
    return denied('effect_requires_execution_authority');
  }
  const sensitiveLimitError = autonomousSensitiveToolLimitError(effectiveAutonomy, tool, limits);
  if (sensitiveLimitError) return denied(sensitiveLimitError);

  const decision: PolicyDecision = {
    allowed: true,
    reason: 'allowed_by_current_authority',
    effectiveAutonomy,
    ...(bound?.source.kind === 'grant' ? { grantId: bound.source.id } : {}),
    ...(bound?.source.kind === 'ceiling' ? { ceilingId: bound.source.id } : {}),
  };
  const resolvedAuthority = {
    capabilities: tool.requiredCapabilities,
    limits,
    autonomy: effectiveAutonomy,
  };
  if (!options.issueTicket) {
    return {
      decision,
      ...(options.includeResolvedAuthority ? { resolvedAuthority } : {}),
    };
  }

  const resource = resourceOf(authorization);
  const automationId = authorization.automationId;
  if (authorization.kind === 'automation' && !automationId) {
    return denied('automation_identity_missing');
  }
  const executionAuthorization: CapabilityTicketClaims['executionAuthorization'] =
    authorization.kind === 'automation' && automationId
      ? { kind: 'automation', id: authorization.id, automationId }
      : { kind: 'direct_request', id: authorization.id };
  const issuedAt = Math.floor(now.getTime() / 1_000);
  const jti = randomUUID();
  const unsignedClaims: Omit<CapabilityTicketClaims, 'iss' | 'iat' | 'exp' | 'jti'> = {
    aud: registration.catalog.audience,
    sub: actor.type !== 'alia' ? actor.accountId : `alia:${authorization.ownerAccountId}`,
    runId,
    ...(stepId ? { stepId } : {}),
    ...(automationId ? { automationId } : {}),
    executionAuthorization,
    authority: firstParty ? 'first_party' : 'external',
    ...(authorization.taskId ? { taskId: authorization.taskId } : {}),
    coordinator: request.coordinator,
    ...(firstParty || authorization.actorType === 'requester'
      ? {
          catalog: {
            registrationId: registration.id,
            version: registration.version,
            digest: registration.digest,
          },
        }
      : request.expectedCatalog
        ? { catalog: request.expectedCatalog }
        : {}),
    ...(bound?.source.kind === 'grant' ? { grantId: bound.source.id } : {}),
    ...(bound?.source.kind === 'ceiling' ? { ceilingId: bound.source.id } : {}),
    requesterAccountId: authorization.requesterAccountId,
    ownerAccountId: authorization.ownerAccountId,
    actor,
    resource,
    tool: authorization.tool,
    capabilities: tool.requiredCapabilities,
    limits,
    autonomy: effectiveAutonomy,
  };
  const signing = capabilityTicketSigningConfig();
  const ticket = issueCapabilityTicket(unsignedClaims, {
    issuer: process.env.OXY_API_URL ?? 'https://api.oxy.so',
    privateKey: signing.privateKey,
    keyId: signing.keyId,
    ttlSeconds: 60,
    now,
    jti,
  });
  const claims: CapabilityTicketClaims = {
    ...unsignedClaims,
    iss: process.env.OXY_API_URL ?? 'https://api.oxy.so',
    iat: issuedAt,
    exp: issuedAt + 60,
    jti,
  };
  return {
    decision,
    ticket,
    claims,
    ...(options.includeResolvedAuthority ? { resolvedAuthority } : {}),
  };
}

function sameCapabilities(left: readonly string[], right: readonly string[]): boolean {
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return (
    sortedLeft.length === sortedRight.length &&
    sortedLeft.every((capability, index) => capability === sortedRight[index])
  );
}

function sameLimits(left: readonly GrantLimit[], right: readonly GrantLimit[]): boolean {
  const compare = (first: GrantLimit, second: GrantLimit): number =>
    first.tool.localeCompare(second.tool) || first.key.localeCompare(second.key);
  const sortedLeft = [...left].sort(compare);
  const sortedRight = [...right].sort(compare);
  return (
    sortedLeft.length === sortedRight.length &&
    sortedLeft.every((limit, index) => {
      const other = sortedRight[index];
      return (
        other !== undefined &&
        limit.tool === other.tool &&
        limit.key === other.key &&
        typeof limit.value === typeof other.value &&
        limit.value === other.value
      );
    })
  );
}

function claimsMatchAuthorization(
  claims: CapabilityTicketClaims,
  authorization: ExecutionAuthorizationRow,
): boolean {
  const actor = actorOf(authorization);
  const executionAuthorizationMatches =
    claims.executionAuthorization.kind === authorization.kind &&
    (authorization.kind === 'direct_request' ||
      (claims.executionAuthorization.kind === 'automation' &&
        claims.executionAuthorization.automationId === authorization.automationId));
  const runScopeMatches =
    authorization.kind === 'automation'
      ? claims.automationId === authorization.automationId
      : claims.runId === authorization.runId &&
        claims.stepId === (authorization.stepId ?? undefined);
  return (
    (claims.authority ?? 'external') === (authorization.authority ?? 'external') &&
    (claims.taskId ?? null) === authorization.taskId &&
    executionAuthorizationMatches &&
    claims.requesterAccountId === authorization.requesterAccountId &&
    claims.ownerAccountId === authorization.ownerAccountId &&
    claims.actor.type === actor.type &&
    (actor.type === 'alia'
      ? claims.actor.type === 'alia' && claims.actor.ownerAccountId === actor.ownerAccountId
      : claims.actor.type === actor.type && claims.actor.accountId === actor.accountId) &&
    claims.resource.appId === authorization.resourceApp &&
    claims.resource.effectiveAccountId === authorization.effectiveAccountId &&
    claims.resource.resourceType === authorization.resourceType &&
    claims.resource.resourceId === authorization.resourceKey &&
    claims.tool === authorization.tool &&
    runScopeMatches &&
    claims.automationId === (authorization.automationId ?? undefined) &&
    (claims.ceilingId ?? null) === authorization.ceilingId &&
    claims.autonomy === authorization.maximumAutonomy
  );
}

export async function reauthorizeCapabilityTicket(
  claims: CapabilityTicketClaims,
): Promise<PolicyDecision> {
  const now = new Date();
  const request = {
    executionAuthorizationId: claims.executionAuthorization.id,
    authority: claims.authority ?? 'external',
    coordinator: claims.coordinator,
    ...(claims.catalog ? { expectedCatalog: claims.catalog } : {}),
    ...(claims.executionAuthorization.kind === 'automation'
      ? {
          runId: claims.runId,
          ...(claims.stepId ? { stepId: claims.stepId } : {}),
        }
      : {}),
  };
  const authorization = await loadExecutionAuthorization(request, now);
  if (!authorization || !claimsMatchAuthorization(claims, authorization)) {
    return { allowed: false, reason: 'ticket_execution_authorization_mismatch' };
  }
  const result = await evaluateCapabilityAuthority(request, {
    now,
    includeResolvedAuthority: true,
  });
  if (claims.grantId && result.decision.grantId !== claims.grantId) {
    return { allowed: false, reason: 'ticket_grant_is_no_longer_current' };
  }
  if (claims.ceilingId && result.decision.ceilingId !== claims.ceilingId) {
    return { allowed: false, reason: 'ticket_ceiling_is_no_longer_current' };
  }
  const resolved = result.resolvedAuthority;
  if (
    result.decision.allowed &&
    (!resolved ||
      claims.autonomy !== resolved.autonomy ||
      !sameCapabilities(claims.capabilities, resolved.capabilities) ||
      !sameLimits(claims.limits, resolved.limits))
  ) {
    return { allowed: false, reason: 'ticket_authority_snapshot_no_longer_current' };
  }
  return result.decision;
}

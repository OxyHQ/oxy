/**
 * The operator path for a connection stuck in custody reconciliation
 * (`resolveStuckProviderConnection`), against a REAL Postgres.
 *
 * What it pins: the operator is authorised HERE and attributed on the audit
 * row; Kaana is always asked first; a credential it holds is revoked with its
 * acknowledgement; one it has no record of is closed as never-in-custody
 * without claiming a revocation; nothing Kaana does not settle changes
 * anything; and the deletion hold reads that terminal state correctly.
 */

import { randomUUID } from 'node:crypto';
import { asc, eq } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { inferenceProviderConnectionAuditEvents } from '../../db/schema/inferenceProviderConnectionAuditEvents';
import { inferenceProviderConnections } from '../../db/schema/inferenceProviderConnections';
import { inferenceProviderCredentialOperations } from '../../db/schema/inferenceProviderCredentialOperations';
import { inferenceProviders } from '../../db/schema/inferenceProviders';
import { users } from '../../db/schema/users';
import {
  ACCOUNTS_MODERATE_PERMISSION,
  OXY_ACCOUNTS_APPLICATION_ID,
} from '../../scripts/seedOxyApplicationsSpecs';
import { assertAccountDeletable } from '../accountDeletion.service';
import { describeAccountFinancialHolds } from '../accountFinancialHolds.service';
import * as roles from '../applicationRoles.service';
import {
  createProviderConnection,
  inspectStuckProviderConnection,
  reconcileProviderConnection,
  resolveStuckProviderConnection,
  revokeProviderConnection,
  rotateProviderConnection,
  STUCK_OPERATION_MIN_QUIET_MS,
} from '../inferenceProviderConnection.service';
import { ProviderCredentialValue } from '../kaanaCredentialControl';
import { FakeKaana } from '../../../test-support/fakeKaanaCredentialControl';

jest.setTimeout(60_000);

beforeAll(connectPostgres);
afterAll(closePostgres);
afterEach(() => jest.restoreAllMocks());

const REASON = 'junk signup, stuck BYOK create';

async function seed() {
  const tag = randomUUID().replace(/-/g, '').slice(0, 10);
  const [owner] = await getDb()
    .insert(users)
    .values({ username: `stk-${tag}`, email: `stk-${tag}@example.test` })
    .returning({ id: users.id });
  const [operator] = await getDb()
    .insert(users)
    .values({ username: `op-${tag}`, email: `op-${tag}@example.test` })
    .returning({ id: users.id });
  const provider = `stk${tag}`;
  await getDb().insert(inferenceProviders).values({
    slug: provider,
    displayName: 'Stuck Custody Fixture',
    kind: 'customer_byok',
    retainsPayloads: false,
    retentionDays: 0,
    trainsOnCustomerData: false,
    zeroDataRetentionAvailable: true,
    byokTermsAcknowledgementRequired: false,
  });
  return { ownerId: owner.id, operatorId: operator.id, provider };
}

function holdModerationKey(...holders: string[]): void {
  jest.spyOn(roles, 'resolveApplicationPermissions').mockImplementation(async (appId, userId) => ({
    applicationId: appId,
    userId,
    permissions:
      appId === OXY_ACCOUNTS_APPLICATION_ID && holders.includes(userId)
        ? [ACCOUNTS_MODERATE_PERMISSION]
        : [],
  }));
}

async function create(
  f: { ownerId: string; provider: string },
  kaana: FakeKaana,
  environment: 'production' | 'staging' = 'production',
) {
  const result = await createProviderConnection(
    {
      provider: f.provider,
      ownerAccountId: f.ownerId,
      scopeKind: 'account',
      environment,
      secret: new ProviderCredentialValue('customer-provider-key'),
      acknowledgeProviderTerms: false,
      actor: { kind: 'user', userId: f.ownerId },
    },
    kaana,
  );
  return result;
}

/** A create whose request never got an answer: the row the task is about. */
async function stuckCreate(f: Awaited<ReturnType<typeof seed>>, kaana: FakeKaana) {
  kaana.failCreate = 'before-kaana';
  const result = await create(f, kaana);
  if (result.status !== 'custody-reconcile') throw new Error('fixture did not get stuck');
  kaana.failCreate = undefined;
  await ageOperations(result.connectionId);
  return result.connectionId;
}

/** Make every operation of the connection old enough for an operator to close. */
async function ageOperations(connectionId: string): Promise<void> {
  await getDb()
    .update(inferenceProviderCredentialOperations)
    .set({ updatedAt: new Date(Date.now() - STUCK_OPERATION_MIN_QUIET_MS - 60_000) })
    .where(eq(inferenceProviderCredentialOperations.connectionId, connectionId));
}

async function connectionRow(connectionId: string) {
  const [row] = await getDb()
    .select()
    .from(inferenceProviderConnections)
    .where(eq(inferenceProviderConnections.id, connectionId));
  return row;
}

async function operations(connectionId: string) {
  return getDb()
    .select()
    .from(inferenceProviderCredentialOperations)
    .where(eq(inferenceProviderCredentialOperations.connectionId, connectionId))
    .orderBy(asc(inferenceProviderCredentialOperations.createdAt));
}

async function audit(connectionId: string) {
  return getDb()
    .select()
    .from(inferenceProviderConnectionAuditEvents)
    .where(eq(inferenceProviderConnectionAuditEvents.connectionId, connectionId))
    .orderBy(asc(inferenceProviderConnectionAuditEvents.createdAt));
}

describe('resolveStuckProviderConnection', () => {
  it('closes a create Kaana has no record of, honestly, with the operator on the audit row', async () => {
    const f = await seed();
    const kaana = new FakeKaana();
    const connectionId = await stuckCreate(f, kaana);
    holdModerationKey(f.operatorId);

    // The hold is on before, and the owner's own route cannot help.
    expect((await describeAccountFinancialHolds(f.ownerId)).liveProviderConnections).toEqual([
      connectionId,
    ]);
    expect(
      await revokeProviderConnection({ connectionId, actor: { kind: 'user', userId: f.ownerId } }),
    ).toEqual({ status: 'custody-reconcile' });
    const mutationsBefore = kaana.mutations.length;

    const result = await resolveStuckProviderConnection(
      { connectionId, operator: { accountId: f.operatorId, reason: REASON } },
      kaana,
    );

    expect(result.status).toBe('abandoned');
    // No credential was revoked at Kaana, and none is claimed: no handle, custody not `revoked`.
    expect(kaana.mutations).toHaveLength(mutationsBefore);
    expect(await connectionRow(connectionId)).toMatchObject({
      status: 'revoked',
      custodyState: 'reconcile',
      credentialHandle: null,
      credentialRevision: null,
    });
    const [operation] = await operations(connectionId);
    expect(operation).toMatchObject({ action: 'create', state: 'abandoned' });

    const rows = await audit(connectionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventType: 'revoked',
      actorKind: 'platform',
      actorUserId: null,
      ownerAccountId: f.ownerId,
      metadata: {
        credentialRevoked: false,
        custodyConfirmed: false,
        resolution: 'abandoned-never-in-custody',
        operationId: operation.id,
        operatorAccountId: f.operatorId,
        reason: REASON,
      },
    });

    // The hold reads the terminal state: nothing Kaana may hold, so the account is deletable,
    // and the connection row (RESTRICT) is retained like any revoked one.
    const holds = await describeAccountFinancialHolds(f.ownerId);
    expect(holds.liveProviderConnections).toEqual([]);
    expect(() => assertAccountDeletable(holds)).not.toThrow();
    expect(holds.retainedRecords.map((record) => record.table)).toContain(
      'inference_provider_connections',
    );
  });

  it('frees the scope and can never be resurrected by a late reconciliation', async () => {
    const f = await seed();
    const kaana = new FakeKaana();
    const connectionId = await stuckCreate(f, kaana);
    holdModerationKey(f.operatorId);
    await resolveStuckProviderConnection(
      { connectionId, operator: { accountId: f.operatorId, reason: REASON } },
      kaana,
    );

    // The scope-claiming index no longer holds the scope.
    expect((await create(f, kaana)).status).toBe('created');
    // And the abandoned operation is not an unresolved one anybody can apply.
    await expect(
      reconcileProviderConnection(
        connectionId,
        kaana,
        new ProviderCredentialValue('customer-provider-key'),
      ),
    ).resolves.toEqual({ status: 'no-unresolved-operation' });
    expect(await connectionRow(connectionId)).toMatchObject({ credentialHandle: null });
    // Resolving again has nothing to do.
    await expect(
      resolveStuckProviderConnection(
        { connectionId, operator: { accountId: f.operatorId, reason: REASON } },
        kaana,
      ),
    ).resolves.toEqual({ status: 'no-unresolved-operation' });
  });

  it('revokes at Kaana, with its acknowledgement, a credential Kaana turns out to hold', async () => {
    const f = await seed();
    const kaana = new FakeKaana();
    kaana.failCreate = 'after-commit';
    const created = await create(f, kaana);
    if (created.status !== 'custody-reconcile') throw new Error('fixture did not get stuck');
    kaana.failCreate = undefined;
    await ageOperations(created.connectionId);
    holdModerationKey(f.operatorId);

    const result = await resolveStuckProviderConnection(
      { connectionId: created.connectionId, operator: { accountId: f.operatorId, reason: REASON } },
      kaana,
    );

    expect(result.status).toBe('revoked');
    expect(kaana.mutations.filter((m) => m === 'revoke')).toHaveLength(1);
    expect(await connectionRow(created.connectionId)).toMatchObject({
      status: 'revoked',
      custodyState: 'revoked',
      credentialHandle: kaana.handle,
      credentialRevision: 2,
    });
    const ops = await operations(created.connectionId);
    expect(ops.map((op) => [op.action, op.state])).toEqual([
      ['create', 'applied'],
      ['revoke', 'applied'],
    ]);
    const rows = await audit(created.connectionId);
    const revoked = rows.find((row) => row.eventType === 'revoked');
    expect(revoked).toMatchObject({
      actorKind: 'platform',
      actorUserId: null,
      metadata: {
        credentialRevoked: true,
        operatorAccountId: f.operatorId,
        reason: REASON,
        resolution: 'operator-resolved',
      },
    });
    const holds = await describeAccountFinancialHolds(f.ownerId);
    expect(() => assertAccountDeletable(holds)).not.toThrow();
  });

  it('replays a stuck revoke through the same path, attributed to the operator', async () => {
    const f = await seed();
    const kaana = new FakeKaana();
    const created = await create(f, kaana);
    if (created.status !== 'created') throw new Error('fixture create failed');
    const connectionId = created.connection.connectionId;
    kaana.failRevoke = true;
    expect(
      await revokeProviderConnection(
        { connectionId, actor: { kind: 'user', userId: f.ownerId } },
        kaana,
      ),
    ).toEqual({ status: 'custody-reconcile' });
    kaana.failRevoke = false;
    await ageOperations(connectionId);
    holdModerationKey(f.operatorId);

    const result = await resolveStuckProviderConnection(
      { connectionId, operator: { accountId: f.operatorId, reason: REASON } },
      kaana,
    );

    expect(result.status).toBe('revoked');
    expect(await connectionRow(connectionId)).toMatchObject({ custodyState: 'revoked' });
    const revoked = (await audit(connectionId)).find((row) => row.eventType === 'revoked');
    expect(revoked?.metadata).toMatchObject({
      operatorAccountId: f.operatorId,
      reason: REASON,
    });
  });

  it('is gated here, not trusted from the caller: no key, no change', async () => {
    const f = await seed();
    const kaana = new FakeKaana();
    const connectionId = await stuckCreate(f, kaana);
    holdModerationKey(); // nobody holds accounts.moderate

    const result = await resolveStuckProviderConnection(
      { connectionId, operator: { accountId: f.operatorId, reason: REASON } },
      kaana,
    );

    expect(result).toEqual({ status: 'operator-not-authorised' });
    expect(kaana.outcomeRequests).toHaveLength(0);
    expect(await connectionRow(connectionId)).toMatchObject({ status: 'pending_validation' });
    expect((await operations(connectionId))[0]).toMatchObject({ state: 'reconciliation' });
  });

  it.each(['', 'ab', 'x'.repeat(501), ' padded ', 'two\nlines'])(
    'refuses a reason that is not one bounded printable line (%j)',
    async (reason) => {
      const f = await seed();
      const kaana = new FakeKaana();
      const connectionId = await stuckCreate(f, kaana);
      holdModerationKey(f.operatorId);
      await expect(
        resolveStuckProviderConnection(
          { connectionId, operator: { accountId: f.operatorId, reason } },
          kaana,
        ),
      ).resolves.toEqual({ status: 'invalid-reason' });
      expect((await operations(connectionId))[0]).toMatchObject({ state: 'reconciliation' });
    },
  );

  it('leaves an operation that may still be in flight alone', async () => {
    const f = await seed();
    const kaana = new FakeKaana();
    kaana.failCreate = 'before-kaana';
    const created = await create(f, kaana);
    if (created.status !== 'custody-reconcile') throw new Error('fixture did not get stuck');
    holdModerationKey(f.operatorId);

    const result = await resolveStuckProviderConnection(
      { connectionId: created.connectionId, operator: { accountId: f.operatorId, reason: REASON } },
      kaana,
    );

    expect(result).toEqual({ status: 'too-recent' });
    expect((await operations(created.connectionId))[0]).toMatchObject({ state: 'reconciliation' });
  });

  it('changes nothing when Kaana cannot be asked, and never guesses', async () => {
    const f = await seed();
    const kaana = new FakeKaana();
    const connectionId = await stuckCreate(f, kaana);
    holdModerationKey(f.operatorId);
    kaana.lookup = 'unavailable';

    await expect(
      resolveStuckProviderConnection(
        { connectionId, operator: { accountId: f.operatorId, reason: REASON } },
        kaana,
      ),
    ).resolves.toEqual({ status: 'kaana-unavailable' });
    expect(await connectionRow(connectionId)).toMatchObject({ status: 'pending_validation' });
    expect((await operations(connectionId))[0]).toMatchObject({ state: 'reconciliation' });
    expect((await describeAccountFinancialHolds(f.ownerId)).liveProviderConnections).toEqual([
      connectionId,
    ]);
  });

  it('moves a Kaana conflict to manual and stops', async () => {
    const f = await seed();
    const kaana = new FakeKaana();
    const connectionId = await stuckCreate(f, kaana);
    holdModerationKey(f.operatorId);
    kaana.lookup = 'conflict';

    await expect(
      resolveStuckProviderConnection(
        { connectionId, operator: { accountId: f.operatorId, reason: REASON } },
        kaana,
      ),
    ).resolves.toEqual({ status: 'manual-required' });
    expect((await operations(connectionId))[0]).toMatchObject({ state: 'manual' });
    // And a manual operation is refused before Kaana is asked again.
    kaana.outcomeRequests.length = 0;
    await expect(
      resolveStuckProviderConnection(
        { connectionId, operator: { accountId: f.operatorId, reason: REASON } },
        kaana,
      ),
    ).resolves.toEqual({ status: 'manual-required' });
    expect(kaana.outcomeRequests).toHaveLength(0);
  });

  it('will not touch a ready connection, or a stuck rotate, which are the owner’s', async () => {
    const f = await seed();
    const kaana = new FakeKaana();
    const created = await create(f, kaana);
    if (created.status !== 'created') throw new Error('fixture create failed');
    const connectionId = created.connection.connectionId;
    holdModerationKey(f.operatorId);

    await expect(
      resolveStuckProviderConnection(
        { connectionId, operator: { accountId: f.operatorId, reason: REASON } },
        kaana,
      ),
    ).resolves.toEqual({ status: 'not-stuck' });

    kaana.failRotate = true;
    await rotateProviderConnection(
      {
        connectionId,
        secret: new ProviderCredentialValue('another-provider-key'),
        actor: { kind: 'user', userId: f.ownerId },
      },
      kaana,
    );
    await ageOperations(connectionId);
    await expect(
      resolveStuckProviderConnection(
        { connectionId, operator: { accountId: f.operatorId, reason: REASON } },
        kaana,
      ),
    ).resolves.toEqual({ status: 'not-resolvable', action: 'rotate' });
    expect(await connectionRow(connectionId)).toMatchObject({
      custodyState: 'reconcile',
      credentialHandle: kaana.handle,
    });
  });

  it('inspects without changing anything', async () => {
    const f = await seed();
    const kaana = new FakeKaana();
    const connectionId = await stuckCreate(f, kaana);

    await expect(inspectStuckProviderConnection(connectionId, kaana)).resolves.toEqual({
      status: 'would-abandon',
    });
    expect(await connectionRow(connectionId)).toMatchObject({ status: 'pending_validation' });
    expect((await operations(connectionId))[0]).toMatchObject({ state: 'reconciliation' });
    expect(await audit(connectionId)).toEqual([]);
  });
});

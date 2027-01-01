/**
 * A Kaana credential-control fake for tests of the BYOK custody paths: it records
 * what was asked, holds the outcomes it committed, and can vanish before Kaana,
 * commit and lose the response, or stop answering the outcome lookup.
 */
import type { KaanaCredentialOutcome, KaanaCredentialOutcomeRequest } from '@oxy.so/contracts';
import { randomUUID } from 'node:crypto';
import {
  KaanaCredentialConflictError,
  KaanaCredentialOutcomeNotFoundError,
  KaanaCredentialOutcomeUnavailableError,
  type KaanaCredentialControl,
  type KaanaCredentialCreateOperation,
  type KaanaCredentialRevokeOperation,
  type KaanaCredentialRotateOperation,
} from '../src/services/kaanaCredentialControl';

export class FakeKaana implements KaanaCredentialControl {
  readonly mutations: Array<'create' | 'rotate' | 'revoke'> = [];
  readonly outcomeRequests: KaanaCredentialOutcomeRequest[] = [];
  /** Operation ids Kaana holds an outcome for. */
  readonly held = new Map<string, KaanaCredentialOutcome>();
  /** What a failed mutation does: vanish before Kaana, or commit and lose the response. */
  failCreate: 'before-kaana' | 'after-commit' | undefined;
  failRotate = false;
  failRevoke = false;
  lookup: 'as-held' | 'unavailable' | 'conflict' = 'as-held';
  readonly handle = `kcred_${randomUUID()
    .replace(/-/g, '')
    .replace(/[0189]/g, 'a')
    .slice(0, 26)}`;

  async create(input: KaanaCredentialCreateOperation): Promise<KaanaCredentialOutcome> {
    this.mutations.push('create');
    if (this.failCreate === 'before-kaana') throw new Error('network failed');
    const outcome: KaanaCredentialOutcome = {
      schemaVersion: 1,
      operationId: input.operationId,
      action: 'create',
      status: 'applied',
      credentialHandle: this.handle,
      revision: 1,
    };
    this.held.set(input.operationId, outcome);
    if (this.failCreate === 'after-commit') {
      throw new KaanaCredentialOutcomeUnavailableError('response lost after commit');
    }
    return outcome;
  }

  async rotate(input: KaanaCredentialRotateOperation): Promise<KaanaCredentialOutcome> {
    this.mutations.push('rotate');
    if (this.failRotate) throw new Error('network failed');
    return {
      schemaVersion: 1,
      operationId: input.operationId,
      action: 'rotate',
      status: 'applied',
      credentialHandle: input.credentialHandle,
      revision: input.expectedRevision + 1,
    };
  }

  async revoke(input: KaanaCredentialRevokeOperation): Promise<KaanaCredentialOutcome> {
    this.mutations.push('revoke');
    if (this.failRevoke) throw new Error('network failed');
    return {
      schemaVersion: 1,
      operationId: input.operationId,
      action: 'revoke',
      status: 'applied',
      credentialHandle: input.credentialHandle,
      revision: input.expectedRevision + 1,
    };
  }

  async outcome(input: KaanaCredentialOutcomeRequest): Promise<KaanaCredentialOutcome> {
    this.outcomeRequests.push(input);
    if (this.lookup === 'unavailable') throw new KaanaCredentialOutcomeUnavailableError('down');
    if (this.lookup === 'conflict') throw new KaanaCredentialConflictError('conflict');
    const held = this.held.get(input.operationId);
    if (held === undefined) throw new KaanaCredentialOutcomeNotFoundError('no record');
    return held;
  }
}

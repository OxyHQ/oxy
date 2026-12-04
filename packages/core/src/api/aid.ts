/**
 * `oxy.aid` — the signed-in person's aid decisions (oxy ADR 0071): what each
 * Oxy aid program decided, by which rules, and why. Nothing here is connected
 * to reputation, and nothing is cached: a decision is read as it stands.
 */
import type { AidDecision, AidDecisionList } from '@oxy.so/contracts';
import type { OxyContext } from '../client/context';

export class AidApi {
  constructor(private readonly ctx: OxyContext) {}

  /** The signed-in person's decisions, newest first. */
  async decisions(): Promise<AidDecision[]> {
    const result = await this.ctx.request<AidDecisionList>('GET', '/aid/decisions', undefined, {
      cache: false,
    });
    return result.decisions;
  }

  /** One of the signed-in person's decisions. */
  async decision(decisionId: string): Promise<AidDecision> {
    return this.ctx.request<AidDecision>(
      'GET',
      `/aid/decisions/${encodeURIComponent(decisionId)}`,
      undefined,
      { cache: false },
    );
  }
}

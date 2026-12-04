/**
 * `oxy.aid` — the signed-in person's aid decisions (oxy ADR 0071): what each
 * Oxy aid program decided, by which rules, and why, and the jury review they
 * may ask for on a denial (ADR 0072). Nothing here is connected to reputation,
 * and nothing is cached: a decision is read as it stands.
 */
import type {
  AidDecision,
  AidDecisionList,
  AidReview,
  OwnAidReview,
  RequestAidReviewInput,
} from '@oxy.so/contracts';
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

  /** The jury review of one of the person's denials, or null when none was asked for. */
  async review(decisionId: string): Promise<AidReview | null> {
    const result = await this.ctx.request<OwnAidReview>('GET', reviewPath(decisionId), undefined, {
      cache: false,
    });
    return result.review;
  }

  /** Consent and ask a jury to review a denial. Asking again returns the same review. */
  async requestReview(decisionId: string, input: RequestAidReviewInput): Promise<AidReview> {
    const result = await this.ctx.request<{ review: AidReview }>(
      'POST',
      reviewPath(decisionId),
      input,
      { cache: false },
    );
    return result.review;
  }

  /** Appeal the jury's decision to a new jury: once, while `appealableUntil` is set. */
  async appealReview(decisionId: string, statement?: string): Promise<AidReview> {
    const result = await this.ctx.request<{ review: AidReview }>(
      'POST',
      `${reviewPath(decisionId)}/appeal`,
      statement ? { statement } : {},
      { cache: false },
    );
    return result.review;
  }
}

function reviewPath(decisionId: string): string {
  return `/aid/decisions/${encodeURIComponent(decisionId)}/review`;
}

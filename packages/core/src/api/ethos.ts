/**
 * `oxy.ethos` — Oxy Trust ethos, read-only.
 *
 * People only READ ethos here. Points come from the applications that
 * observed an action (`OxyServer.ethos.award`, service token), under rules
 * fixed in code. Nobody — staff included — edits a person's standing by hand.
 *
 * Every type is owned by `@oxy.so/contracts`; import them from there.
 */
import type {
  EthosBalance,
  EthosBalanceView,
  EthosInfluenceContext,
  EthosInfluenceResult,
  EthosLeaderboardEntry,
  EthosRule,
  EthosStanding,
  EthosThresholds,
  EthosTransaction,
} from '@oxy.so/contracts';
import { isFullEthosBalance } from '@oxy.so/contracts/client';
import type { OxyContext } from '../client/context';
import type { PaginationInfo } from '../models/interfaces';
import { OxyAuthenticationError } from '../OxyServices.errors';

const SHORT = 60 * 1000;
const MEDIUM = 2 * 60 * 1000;
const LONG = 5 * 60 * 1000;
const EXTRA_LONG = 30 * 60 * 1000;

/** Cache-key prefix of every cached `GET /ethos/...` response. */
export const ETHOS_CACHE_PREFIX = 'GET:/ethos/';

export interface EthosPage {
  limit?: number;
  offset?: number;
}

/** The offset-paginated envelope (`sendPaginated`); a page travels whole. */
interface OffsetPage<T> {
  data: T[];
  pagination: PaginationInfo;
}

export class EthosApi {
  constructor(protected readonly ctx: OxyContext) {}

  /**
   * The SIGNED-IN user's balance, in full (`breakdown`, `influence`,
   * `reliability`). Throws when not signed in, or when the server answered with
   * the public view (the request was not authenticated as the subject).
   */
  balance(): Promise<EthosBalance>;
  /**
   * ANY user's balance, in whichever view the server serves the caller: a third
   * party gets only `userId`, `total` and `trustTier`. Narrow with
   * `isFullEthosBalance` before reading the private blocks.
   * @param userId - The subject's `_id` or publicKey.
   */
  balance(userId: string): Promise<EthosBalanceView>;
  async balance(userId?: string): Promise<EthosBalanceView> {
    const mine = !userId;
    const id = userId || this.ctx.oxy.session.userId;
    if (!id) {
      throw new OxyAuthenticationError('Reading your own ethos balance requires a signed-in user');
    }
    const balance = await this.ctx.request<EthosBalanceView>(
      'GET',
      `/ethos/${encodeURIComponent(id)}/balance`,
      undefined,
      { cache: true, cacheTTL: MEDIUM },
    );
    if (mine && !isFullEthosBalance(balance)) {
      throw new OxyAuthenticationError(
        'The ethos balance came back as the public view — the request was not authenticated as its subject',
      );
    }
    return balance;
  }

  /** The leaderboard, by lifetime total, descending. */
  async leaderboard(page: EthosPage = {}): Promise<EthosLeaderboardEntry[]> {
    const res = await this.ctx.request<OffsetPage<EthosLeaderboardEntry>>(
      'GET',
      '/ethos/leaderboard',
      pageParams(page),
      { cache: true, cacheTTL: LONG },
    );
    return res.data;
  }

  /**
   * A person's STANDING: the true signed balance (negative included), the tier,
   * `canPost`, `features`, the thresholds in force and announced, and where to
   * appeal. Readable by the person (default: the signed-in user) or by one of
   * Oxy's own services; never cached, because a gate reads it.
   *
   * With `scoringEnabled` false nothing is enforced: `canPost` and every
   * feature are true. A caller that cannot reach this endpoint (unreachable,
   * 404, any error) must treat the person as ALLOWED: that fail-open is the
   * deliberate inert default (docs/ethos/standing.md).
   * @param userId - The subject's `_id` or publicKey.
   */
  async standing(userId?: string): Promise<EthosStanding> {
    const id = this.resolveUserId(userId);
    return this.ctx.request<EthosStanding>('GET', `/ethos/${encodeURIComponent(id)}/standing`);
  }

  /**
   * The minimum Ethos each extra asks for, in force and announced, with the
   * parameters of the published formula and when it was last measured. Public.
   * Its `scoringEnabled` is the global switch.
   */
  async thresholds(): Promise<EthosThresholds> {
    return this.ctx.request<EthosThresholds>('GET', '/ethos/thresholds', undefined, {
      cache: true,
      cacheTTL: SHORT,
    });
  }

  /** The enabled rules: what earns and what costs ethos. */
  async rules(): Promise<EthosRule[]> {
    const res = await this.ctx.request<{ rules?: EthosRule[] }>('GET', '/ethos/rules', undefined, {
      cache: true,
      cacheTTL: EXTRA_LONG,
    });
    return res.rules ?? [];
  }

  /**
   * A user's ledger, newest first (default: the signed-in user's). Auth required.
   * @param userId - The subject's `_id` or publicKey.
   */
  async transactions(userId?: string, page: EthosPage = {}): Promise<EthosTransaction[]> {
    const id = this.resolveUserId(userId);
    const res = await this.ctx.request<OffsetPage<EthosTransaction>>(
      'GET',
      `/ethos/${encodeURIComponent(id)}/transactions`,
      pageParams(page),
      { cache: true, cacheTTL: SHORT },
    );
    return res.data;
  }

  /**
   * A user's capped influence weight for one context (default: the signed-in
   * user's). Auth required.
   * @param context - The weight axis (server default: `default`).
   */
  async influence(userId?: string, context?: EthosInfluenceContext): Promise<EthosInfluenceResult> {
    const id = this.resolveUserId(userId);
    return this.ctx.request<EthosInfluenceResult>(
      'GET',
      `/ethos/${encodeURIComponent(id)}/influence`,
      context ? { context } : undefined,
      { cache: true, cacheTTL: MEDIUM },
    );
  }

  protected resolveUserId(userId?: string): string {
    const id = userId || this.ctx.oxy.session.userId;
    if (!id)
      throw new OxyAuthenticationError('A user id is required (none given and not signed in)');
    return id;
  }
}

function pageParams(page: EthosPage): Record<string, number> | undefined {
  const params: Record<string, number> = {};
  if (page.limit !== undefined) params.limit = page.limit;
  if (page.offset !== undefined) params.offset = page.offset;
  return Object.keys(params).length > 0 ? params : undefined;
}

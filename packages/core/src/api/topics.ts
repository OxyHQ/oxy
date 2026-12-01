/**
 * `oxy.topics` — the shared topic catalogue.
 */
import type {
  RelatedTopicsResponse,
  TopicObservationItem,
  TopicObservationResponse,
} from '@oxy.so/contracts';
import type { OxyContext } from '../client/context';
import type { TopicData, TopicListResult, TopicTranslation } from '../models/Topic';

const enc = encodeURIComponent;

const SHORT = 60 * 1000;
const LONG = 5 * 60 * 1000;
const EXTRA_LONG = 30 * 60 * 1000;

export interface TopicListOptions {
  type?: string;
  q?: string;
  limit?: number;
  offset?: number;
  locale?: string;
}

export class TopicsApi {
  constructor(protected readonly ctx: OxyContext) {}

  /** Topics, filtered and paginated; returns the page with `total`/`limit`/`offset`. */
  async list(options: TopicListOptions = {}): Promise<TopicListResult> {
    const params: Record<string, string | number> = {};
    if (options.type) params.type = options.type;
    if (options.q) params.q = options.q;
    if (options.limit) params.limit = options.limit;
    if (options.offset) params.offset = options.offset;
    if (options.locale) params.locale = options.locale;
    const res = await this.ctx.request<Partial<TopicListResult>>('GET', '/topics', params, {
      cache: true,
      cacheTTL: SHORT,
    });
    return {
      topics: res.topics ?? [],
      total: res.total ?? res.topics?.length ?? 0,
      limit: res.limit ?? options.limit ?? 0,
      offset: res.offset ?? options.offset ?? 0,
    };
  }

  /** Topics matching `query`. Never cached. */
  async search(query: string, limit?: number): Promise<TopicData[]> {
    const params: Record<string, string | number> = { q: query };
    if (limit) params.limit = limit;
    const res = await this.ctx.request<{ topics?: TopicData[] }>('GET', '/topics/search', params, {
      cache: false,
    });
    return res.topics ?? [];
  }

  /** One topic by slug. */
  async get(slug: string): Promise<TopicData> {
    return this.ctx.request<TopicData>('GET', `/topics/${enc(slug)}`, undefined, {
      cache: true,
      cacheTTL: LONG,
    });
  }

  /** The top-level categories, optionally translated. */
  async categories(locale?: string): Promise<TopicData[]> {
    const res = await this.ctx.request<{ categories?: TopicData[] }>(
      'GET',
      '/topics/categories',
      locale ? { locale } : {},
      { cache: true, cacheTTL: EXTRA_LONG },
    );
    return res.categories ?? [];
  }

  /**
   * The topics most related to `slug`, strongest first, learned from what
   * products report with {@link TopicsApi.observe}. Empty for a topic nothing has
   * been learned about yet; rejects with a 404 for a topic that does not exist.
   */
  async related(
    slug: string,
    options: { limit?: number; locale?: string } = {},
  ): Promise<RelatedTopicsResponse['related']> {
    const params: Record<string, string | number> = {};
    if (options.limit) params.limit = options.limit;
    if (options.locale) params.locale = options.locale;
    const res = await this.ctx.request<Partial<RelatedTopicsResponse>>(
      'GET',
      `/topics/${enc(slug)}/related`,
      params,
      { cache: true, cacheTTL: SHORT },
    );
    return res.related ?? [];
  }

  /**
   * Report items and the topics each carries, so Oxy can learn which topics are
   * related (ADR 0060). Staff or service only. Counters ADD, so report an item
   * once and do not retry a call that returned. One call carries at most 500
   * items; the server keeps the 8 heaviest topics of each.
   */
  async observe(
    source: string,
    items: readonly TopicObservationItem[],
  ): Promise<TopicObservationResponse> {
    return this.ctx.request<TopicObservationResponse>(
      'POST',
      '/topics/observations',
      { source, items },
      { cache: false },
    );
  }

  /**
   * The follow target of a topic, registered by Oxy the first time anyone asks.
   * What a person's follow of the topic points at (`oxy.follows.follow(id)`), for
   * any signed-in caller: unlike `follows.ensureTarget`, which is the registry an
   * application speaks to, this takes only a slug and refuses nothing but a topic
   * that does not exist (404).
   */
  async followTarget(
    slug: string,
  ): Promise<{ id: string; uri: string; kind: string; created: boolean }> {
    return this.ctx.request('POST', `/topics/${enc(slug)}/follow-target`, undefined, {
      cache: false,
    });
  }

  /**
   * Resolve names to topics, creating the missing ones, and answer position by
   * position: `result[i]` is the topic `names[i]` means, whatever that topic is
   * called (an alias, another spelling, a merged topic), or `null` for a blank
   * name. Use this to link your own records to topic ids. Staff or service only.
   */
  async resolveEach(
    names: Array<{ name: string; type: string }>,
  ): Promise<Array<TopicData | null>> {
    const res = await this.ctx.request<{ results: Array<TopicData | null> }>(
      'POST',
      '/topics/resolve',
      { names },
      { cache: false },
    );
    return res.results;
  }

  /** Resolve names to topics, creating the missing ones. Staff or service only. */
  async resolveNames(names: Array<{ name: string; type: string }>): Promise<TopicData[]> {
    const res = await this.ctx.request<{ topics?: Record<string, TopicData> }>(
      'POST',
      '/topics/resolve',
      { names },
      {
        cache: false,
      },
    );
    return Object.values(res.topics ?? {});
  }

  /** Update a topic's description and translations. Staff or service only. */
  async update(
    slug: string,
    data: { description?: string; translations?: Record<string, TopicTranslation> },
  ): Promise<TopicData> {
    const topic = await this.ctx.request<TopicData>('PATCH', `/topics/${enc(slug)}`, data, {
      cache: false,
    });
    this.ctx.oxy.cache.delete(`GET:/topics/${enc(slug)}`);
    return topic;
  }
}

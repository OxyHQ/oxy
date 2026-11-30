/**
 * Deciding when two topics are one, and when that was a mistake (oxy ADR 0060).
 *
 * Pure and storage-free, like `relatedness.ts`: it takes what the counters say
 * and returns decisions. Nothing here calls a model.
 *
 * ## The idea
 *
 * `Sánchez` and `Pedro Sánchez` are one topic when two things hold:
 *
 * 1. **The names allow it.** The shorter name's words are all in the longer one
 *    (same type). This is only a NECESSARY condition: `Sánchez` is also inside
 *    `Alexis Sánchez`, and `Apple` is inside `Apple Music`.
 * 2. **They live in the same neighbourhood.** Content about one is also about
 *    the same other topics as content about the other (politics, Spain, the
 *    government), measured as the cosine similarity of their co-occurrence
 *    vectors. `Alexis Sánchez` lives among football topics and scores near zero
 *    against `Pedro Sánchez`.
 *
 * ## Why it can be automatic, and still safe
 *
 * - It merges only above {@link MergeConfig.mergeThreshold}, only when BOTH
 *   topics have enough evidence behind them, and only when the best target
 *   beats the runner-up by {@link MergeConfig.margin}: a short name that fits
 *   two people equally is left alone.
 * - It reverts below the LOWER {@link MergeConfig.unmergeThreshold}. The gap is
 *   the hysteresis: a pair hovering near one number does not flap.
 * - A reverted pair is not merged again for {@link MergeConfig.cooldownMs}.
 * - Every merge is re-scored on every run, so a mistake made on thin evidence
 *   corrects itself when more content arrives.
 *
 * The caller stores the decision with its evidence and never rewrites counters,
 * so undoing a merge is clearing one pointer.
 */

import { slugify } from './topicNames';

export interface MergeConfig {
  /** Context similarity a pair must reach to be merged, in [0, 1]. */
  readonly mergeThreshold: number;
  /** A live merge is reverted when its similarity falls below this. Lower than the merge threshold. */
  readonly unmergeThreshold: number;
  /** The best target must beat the runner-up by this much, or the name is ambiguous. */
  readonly margin: number;
  /** Items each topic needs before its neighbourhood is trusted at all. */
  readonly minVolume: number;
  /** Volume at which the similarity counts in full; below it, it is scaled down. */
  readonly fullConfidenceVolume: number;
  /** Neighbours the two topics must share. */
  readonly minSharedNeighbours: number;
  /** How long a reverted pair stays unmerged. */
  readonly cooldownMs: number;
}

export const DEFAULT_MERGE_CONFIG: MergeConfig = {
  mergeThreshold: 0.55,
  unmergeThreshold: 0.3,
  margin: 0.15,
  minVolume: 5,
  fullConfidenceVolume: 30,
  minSharedNeighbours: 2,
  cooldownMs: 14 * 24 * 60 * 60 * 1000,
};

export interface MergeTopic {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  /** Items that carried the topic, summed over sources. */
  readonly volume: number;
  /** Neighbour topic id -> P(neighbour | this topic). Raw counters, never the merged view. */
  readonly context: ReadonlyMap<string, number>;
}

export interface LiveMerge {
  readonly topicId: string;
  readonly intoTopicId: string;
}

export interface RecentRevert {
  readonly topicId: string;
  readonly intoTopicId: string;
  readonly revertedAt: Date;
}

export interface MergeDecision {
  readonly topicId: string;
  readonly intoTopicId: string;
  readonly score: number;
  readonly sharedNeighbours: number;
}

export interface RevertDecision extends MergeDecision {
  readonly reason: 'evidence-dropped' | 'ambiguous' | 'too-little-evidence';
}

export interface MergeDecisions {
  readonly merge: MergeDecision[];
  readonly revert: RevertDecision[];
}

/** A name's words, accents and punctuation folded away: `Pedro Sánchez` -> `pedro`, `sanchez`. */
export function nameTokens(name: string): string[] {
  return slugify(name)
    .split('-')
    .filter((t) => t.length > 0);
}

/** True when every word of `short` is a word of `long`, and `long` has more. */
export function isNameContained(short: readonly string[], long: readonly string[]): boolean {
  if (short.length === 0 || long.length <= short.length) return false;
  const words = new Set(long);
  return short.every((word) => words.has(word));
}

/**
 * For each topic, the longer same-type names that contain all of its words: the
 * only pairs the algorithm will ever score. Walks the rarest word's list, so a
 * catalogue of many thousands stays near-linear.
 */
export function lexicalCandidates(
  topics: readonly { readonly id: string; readonly type: string; readonly name: string }[],
): Map<string, string[]> {
  const tokens = new Map(topics.map((t) => [t.id, nameTokens(t.name)]));
  const byId = new Map(topics.map((t) => [t.id, t]));
  const topicsByToken = new Map<string, string[]>();
  for (const topic of topics) {
    for (const word of new Set(tokens.get(topic.id))) {
      const list = topicsByToken.get(word);
      if (list) list.push(topic.id);
      else topicsByToken.set(word, [topic.id]);
    }
  }
  const out = new Map<string, string[]>();
  for (const source of topics) {
    const words = [...new Set(tokens.get(source.id))];
    if (words.length === 0) continue;
    const lists = words.map((w) => topicsByToken.get(w) ?? []).sort((x, y) => x.length - y.length);
    const targets: string[] = [];
    for (const id of lists[0]) {
      const target = byId.get(id);
      if (!target || target.id === source.id || target.type !== source.type) continue;
      if (isNameContained(tokens.get(source.id) ?? [], tokens.get(target.id) ?? []))
        targets.push(id);
    }
    if (targets.length > 0) out.set(source.id, targets);
  }
  return out;
}

interface Similarity {
  readonly score: number;
  readonly shared: number;
}

/**
 * How alike two topics' neighbourhoods are, scaled by how much evidence they
 * have. The two topics are removed from each other's vectors first: `Sánchez`
 * co-occurring with `Pedro Sánchez` says they appear together, not that they
 * mean the same thing.
 */
export function contextSimilarity(
  a: MergeTopic,
  b: MergeTopic,
  config: MergeConfig = DEFAULT_MERGE_CONFIG,
): Similarity {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  let shared = 0;
  for (const [id, weight] of a.context) {
    if (id === a.id || id === b.id) continue;
    normA += weight * weight;
    const other = b.context.get(id);
    if (other !== undefined) {
      dot += weight * other;
      shared += 1;
    }
  }
  for (const [id, weight] of b.context) {
    if (id === a.id || id === b.id) continue;
    normB += weight * weight;
  }
  if (normA === 0 || normB === 0) return { score: 0, shared };
  const cosine = dot / Math.sqrt(normA * normB);
  const confidence = Math.min(
    1,
    Math.sqrt(Math.min(a.volume, b.volume) / config.fullConfidenceVolume),
  );
  return { score: cosine * confidence, shared };
}

/**
 * Decides which topics to merge and which live merges to undo.
 *
 * `topics` must include every topic that is the source or target of a live merge,
 * and every topic that could become one. A topic is a merge SOURCE when it is the
 * shorter name; it is merged into the best-supported longer name.
 */
export function decideMerges(input: {
  readonly topics: readonly MergeTopic[];
  readonly live: readonly LiveMerge[];
  readonly recentReverts: readonly RecentRevert[];
  readonly now: Date;
  readonly config?: MergeConfig;
}): MergeDecisions {
  const config = input.config ?? DEFAULT_MERGE_CONFIG;
  const byId = new Map(input.topics.map((t) => [t.id, t]));
  const liveBySource = new Map(input.live.map((m) => [m.topicId, m.intoTopicId]));
  // A topic that is some merge's target stays canonical: chains are not formed,
  // because undoing the middle link of a chain would be ambiguous.
  const isTarget = new Set(input.live.map((m) => m.intoTopicId));
  const lexical = lexicalCandidates(input.topics);

  const cooling = new Set(
    input.recentReverts
      .filter((r) => input.now.getTime() - r.revertedAt.getTime() < config.cooldownMs)
      .map((r) => `${r.topicId}\u0000${r.intoTopicId}`),
  );

  const candidatesFor = (source: MergeTopic): MergeTopic[] =>
    (lexical.get(source.id) ?? [])
      .filter((id) => !liveBySource.has(id))
      .map((id) => byId.get(id))
      .filter((t): t is MergeTopic => t !== undefined);

  const scored = (source: MergeTopic) =>
    candidatesFor(source)
      .map((target) => ({ target, ...contextSimilarity(source, target, config) }))
      .sort((x, y) => y.score - x.score || (x.target.id < y.target.id ? -1 : 1));

  const merge: MergeDecision[] = [];
  const revert: RevertDecision[] = [];

  for (const source of input.topics) {
    const current = liveBySource.get(source.id);
    const ranked = scored(source);

    if (current !== undefined) {
      const target = byId.get(current);
      const now = target ? contextSimilarity(source, target, config) : { score: 0, shared: 0 };
      const rival = ranked.find((r) => r.target.id !== current);
      const decision = {
        topicId: source.id,
        intoTopicId: current,
        ...now,
        sharedNeighbours: now.shared,
      };
      if (!target || source.volume < config.minVolume || target.volume < config.minVolume) {
        revert.push(toRevert(decision, 'too-little-evidence'));
      } else if (now.score < config.unmergeThreshold || now.shared < config.minSharedNeighbours) {
        revert.push(toRevert(decision, 'evidence-dropped'));
      } else if (
        rival &&
        rival.score >= config.mergeThreshold &&
        rival.score - now.score > config.margin
      ) {
        // Another name now fits clearly better: the original pick was not the one.
        revert.push(toRevert(decision, 'ambiguous'));
      }
      continue;
    }

    if (isTarget.has(source.id) || source.volume < config.minVolume) continue;
    const [best, second] = ranked;
    if (!best || best.target.volume < config.minVolume) continue;
    if (best.score < config.mergeThreshold || best.shared < config.minSharedNeighbours) continue;
    if (second && best.score - second.score < config.margin) continue;
    if (cooling.has(`${source.id}\u0000${best.target.id}`)) continue;
    merge.push({
      topicId: source.id,
      intoTopicId: best.target.id,
      score: best.score,
      sharedNeighbours: best.shared,
    });
  }

  return { merge: dropConflicts(merge), revert };
}

function toRevert(
  d: MergeDecision & { shared?: number },
  reason: RevertDecision['reason'],
): RevertDecision {
  return {
    topicId: d.topicId,
    intoTopicId: d.intoTopicId,
    score: d.score,
    sharedNeighbours: d.sharedNeighbours,
    reason,
  };
}

/**
 * One run never forms a chain: a topic chosen as a target in this run cannot also
 * be merged away in it. The next run, with the merge live, decides the rest.
 */
function dropConflicts(merges: MergeDecision[]): MergeDecision[] {
  const targets = new Set(merges.map((m) => m.intoTopicId));
  return merges.filter((m) => !targets.has(m.topicId));
}

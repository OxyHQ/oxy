import {
  DEFAULT_MERGE_CONFIG,
  decideMerges,
  isNameContained,
  nameTokens,
  type MergeTopic,
} from '../topicMerge';

/**
 * The reference set for the merge algorithm (ADR 0060, open decision 2): named
 * cases with the neighbourhoods a real catalogue would show. A threshold change
 * must keep every one of them where it is.
 */

const ctx = (entries: Record<string, number>) => new Map(Object.entries(entries));

const politics = { spain: 0.5, government: 0.4, psoe: 0.3, election: 0.3 };
const football = { laliga: 0.5, barca: 0.4, goal: 0.3, transfer: 0.2 };

function topic(
  id: string,
  name: string,
  volume: number,
  context: Record<string, number>,
  type = 'entity',
): MergeTopic {
  return { id, name, type, volume, context: ctx(context) };
}

const NOW = new Date('2026-12-01T00:00:00Z');
const run = (
  topics: MergeTopic[],
  live: { topicId: string; intoTopicId: string }[] = [],
  recentReverts: { topicId: string; intoTopicId: string; revertedAt: Date }[] = [],
) => decideMerges({ topics, live, recentReverts, now: NOW });

const pedro = topic('pedro', 'pedro sánchez', 200, politics);
const alexis = topic('alexis', 'alexis sánchez', 80, football);

describe('name evidence', () => {
  it('folds accents and requires the shorter name inside a longer one', () => {
    expect(nameTokens('Pedro Sánchez')).toEqual(['pedro', 'sanchez']);
    expect(isNameContained(['sanchez'], nameTokens('Pedro Sánchez'))).toBe(true);
    expect(isNameContained(nameTokens('Pedro Sánchez'), ['sanchez'])).toBe(false);
    expect(isNameContained(['pedro', 'sanchez'], ['pedro', 'sanchez'])).toBe(false);
    expect(isNameContained([], ['a'])).toBe(false);
  });
});

describe('merging', () => {
  it('merges a short name into the long name it lives beside, not the namesake', () => {
    const sanchez = topic('sanchez', 'sánchez', 60, { ...politics, spain: 0.45, election: 0.25 });
    const { merge } = run([sanchez, pedro, alexis]);
    expect(merge).toHaveLength(1);
    expect(merge[0]).toMatchObject({ topicId: 'sanchez', intoTopicId: 'pedro' });
    expect(merge[0].score).toBeGreaterThan(DEFAULT_MERGE_CONFIG.mergeThreshold);
  });

  it('leaves an ambiguous surname alone when it fits two people', () => {
    const half = topic('sanchez', 'sánchez', 60, {
      spain: 0.3,
      government: 0.25,
      laliga: 0.3,
      barca: 0.25,
    });
    expect(run([half, pedro, alexis]).merge).toEqual([]);
  });

  it('does not merge on too little evidence, or across types', () => {
    const thin = topic('sanchez', 'sánchez', 3, politics);
    expect(run([thin, pedro]).merge).toEqual([]);
    const place = topic('sanchez', 'sánchez', 60, politics, 'topic');
    expect(run([place, pedro]).merge).toEqual([]);
  });

  it('does not merge a word that merely appears inside an unrelated name', () => {
    const apple = topic('apple', 'apple', 400, { fruit: 0.5, orchard: 0.4, juice: 0.3, pie: 0.2 });
    const music = topic('music', 'apple music', 300, {
      spotify: 0.5,
      streaming: 0.4,
      album: 0.3,
      ios: 0.3,
    });
    expect(run([apple, music]).merge).toEqual([]);
  });

  it('never forms a chain in one run', () => {
    const sanchez = topic('sanchez', 'sánchez', 60, politics);
    const pedroOnly = topic('pedro-s', 'pedro sánchez', 100, politics);
    const full = topic('full', 'pedro sánchez pérez-castejón', 90, politics);
    const { merge } = run([sanchez, pedroOnly, full]);
    const targets = new Set(merge.map((m) => m.intoTopicId));
    expect(merge.every((m) => !targets.has(m.topicId))).toBe(true);
  });

  it('keeps a reverted pair apart until the cooldown ends', () => {
    const sanchez = topic('sanchez', 'sánchez', 60, politics);
    const revertedAt = new Date(NOW.getTime() - 3 * 24 * 60 * 60 * 1000);
    expect(
      run([sanchez, pedro], [], [{ topicId: 'sanchez', intoTopicId: 'pedro', revertedAt }]).merge,
    ).toEqual([]);
    const old = new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000);
    expect(
      run([sanchez, pedro], [], [{ topicId: 'sanchez', intoTopicId: 'pedro', revertedAt: old }])
        .merge,
    ).toHaveLength(1);
  });
});

describe('reverting', () => {
  const live = [{ topicId: 'sanchez', intoTopicId: 'pedro' }];

  it('keeps a merge while the evidence holds', () => {
    const sanchez = topic('sanchez', 'sánchez', 60, politics);
    expect(run([sanchez, pedro], live).revert).toEqual([]);
  });

  it('undoes a merge once the short name turns out to live elsewhere', () => {
    const drifted = topic('sanchez', 'sánchez', 90, football);
    const { revert, merge } = run([drifted, pedro, alexis], live);
    expect(revert).toHaveLength(1);
    expect(revert[0]).toMatchObject({ topicId: 'sanchez', intoTopicId: 'pedro' });
    expect(['evidence-dropped', 'ambiguous']).toContain(revert[0].reason);
    // A topic that is being reverted is not merged again in the same run.
    expect(merge.find((m) => m.topicId === 'sanchez')).toBeUndefined();
  });

  it('does not flap: between the two thresholds a live merge stays and a new one is not made', () => {
    const between = topic('sanchez', 'sánchez', 60, {
      spain: 0.3,
      government: 0.2,
      laliga: 0.4,
      barca: 0.3,
      goal: 0.2,
    });
    expect(run([between, pedro], live).revert).toEqual([]);
    expect(run([between, pedro]).merge).toEqual([]);
  });

  it('reverts a merge whose evidence has thinned out', () => {
    const thin = topic('sanchez', 'sánchez', 2, politics);
    expect(run([thin, pedro], live).revert[0]).toMatchObject({ reason: 'too-little-evidence' });
  });
});

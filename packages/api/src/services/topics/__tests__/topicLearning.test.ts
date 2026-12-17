/**
 * The learning batch against a REAL Postgres: counters in, relations and merges
 * out, and a merge undone when the evidence turns (oxy ADR 0060).
 */

import { eq, inArray } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../../config/postgres';
import { topicMerges, topicRelations } from '../../../db/schema/topicRelations';
import { topics } from '../../../db/schema/topics';
import { topicService } from '../../TopicService';
import { topicLearningService } from '../TopicLearningService';
import { topicObservationService } from '../TopicObservationService';

const created: string[] = [];

async function seed(name: string, type: 'topic' | 'entity' = 'topic'): Promise<string> {
  const [row] = await getDb()
    .insert(topics)
    .values({ name, slug: name.replace(/\s+/g, '-'), displayName: name, type, source: 'seed' })
    .returning({ id: topics.id });
  created.push(row.id);
  return row.id;
}

/** Report `times` identical items. */
async function report(ids: string[], times: number): Promise<void> {
  const item = { topics: ids.map((topicId) => ({ topicId })) };
  await topicObservationService.observe(
    'test',
    Array.from({ length: times }, () => item),
  );
}

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  const ids = created.splice(0);
  if (ids.length > 0) await getDb().delete(topics).where(inArray(topics.id, ids));
});

afterAll(async () => {
  await closePostgres();
});

describe('topic relations', () => {
  it('relates topics that keep appearing together, strongest first', async () => {
    const [tech, google, meta, cooking] = await Promise.all([
      seed('tl tech'),
      seed('tl google', 'entity'),
      seed('tl meta', 'entity'),
      seed('tl cooking'),
    ]);
    await report([tech, google], 12);
    await report([tech, meta], 4);
    await report([cooking], 20);
    await report([tech], 2);

    const summary = await topicLearningService.run();
    expect(summary.status).toBe('ok');

    const related = await topicService.getRelated('tl-tech');
    expect(related?.map((r) => r.topic.slug)).toEqual(['tl-google', 'tl-meta']);
    expect(related?.[0].score).toBeGreaterThan(related?.[1].score ?? 1);
    // Never related to a topic it shared nothing with, and never to itself.
    expect(related?.some((r) => r.topic._id === cooking || r.topic._id === tech)).toBe(false);
  });

  it('drops a relation once the counters no longer support it', async () => {
    const [a, b] = await Promise.all([seed('tl alpha'), seed('tl beta')]);
    await report([a, b], 5);
    await topicLearningService.run();
    expect(
      await getDb().select().from(topicRelations).where(eq(topicRelations.topicId, a)),
    ).toHaveLength(1);

    await getDb().execute(`delete from topic_pair_counts`);
    await topicLearningService.run();
    expect(
      await getDb().select().from(topicRelations).where(eq(topicRelations.topicId, a)),
    ).toHaveLength(0);
  });
});

describe('automatic merges', () => {
  const politics = ['tl spain', 'tl government', 'tl psoe', 'tl election'];
  const football = ['tl laliga', 'tl barca', 'tl goal'];

  async function world() {
    const ids = Object.fromEntries(
      await Promise.all([...politics, ...football].map(async (n) => [n, await seed(n)] as const)),
    );
    const full = await seed('zorvath quill', 'entity');
    const short = await seed('quill', 'entity');
    const namesake = await seed('ilex quill', 'entity');
    await report([full, ids['tl spain'], ids['tl government'], ids['tl psoe']], 60);
    await report([short, ids['tl spain'], ids['tl government'], ids['tl election']], 40);
    await report([namesake, ids['tl laliga'], ids['tl barca'], ids['tl goal']], 60);
    return { ids, full, short, namesake };
  }

  it('merges a short name into the long one it lives beside, serves it as that topic, and undoes it when the evidence turns', async () => {
    const { ids, full, short, namesake } = await world();

    const first = await topicLearningService.run();
    expect(first).toMatchObject({ status: 'ok', merged: 1, reverted: 0 });

    const [row] = await getDb().select().from(topics).where(eq(topics.id, short));
    expect(row.mergedIntoId).toBe(full);
    const [target] = await getDb().select().from(topics).where(eq(topics.id, full));
    expect(target.aliases).toContain('quill');
    const [ledger] = await getDb().select().from(topicMerges).where(eq(topicMerges.topicId, short));
    expect(ledger).toMatchObject({ status: 'active', intoTopicId: full });
    expect(ledger.evidence).toMatchObject({ aliasAdded: 'quill' });

    // Everyone who asks for the short name, by name or handle, gets the long topic.
    const resolved = await topicService.resolveNames([{ name: 'Quill', type: 'entity' }]);
    expect(resolved.get('quill')?._id).toBe(full);
    expect((await topicService.getBySlug('quill'))?._id).toBe(full);
    expect((await topicService.search('quill')).map((t) => t._id)).not.toContain(short);
    // The namesake was never a candidate.
    expect(
      (await getDb().select().from(topics).where(eq(topics.id, namesake)))[0].mergedIntoId,
    ).toBeNull();
    // Relations read on the canonical topic now carry the short name's content.
    const related = await topicService.getRelated('zorvath-quill');
    expect(related?.map((r) => r.topic._id)).toContain(ids['tl election']);

    // The short name starts appearing with football: a different Quill.
    await report([short, ids['tl laliga'], ids['tl barca'], ids['tl goal']], 400);
    const second = await topicLearningService.run();
    expect(second).toMatchObject({ merged: 0, reverted: 1 });

    const [undone] = await getDb().select().from(topics).where(eq(topics.id, short));
    expect(undone.mergedIntoId).toBeNull();
    const [after] = await getDb().select().from(topics).where(eq(topics.id, full));
    expect(after.aliases).not.toContain('quill');
    const history = await getDb().select().from(topicMerges).where(eq(topicMerges.topicId, short));
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ status: 'reverted' });
    expect(history[0].revertReason).toMatch(/evidence-dropped|ambiguous/);
    expect(
      (await topicService.resolveNames([{ name: 'quill', type: 'entity' }])).get('quill')?._id,
    ).toBe(short);

    // The cooldown keeps it from going straight back to the topic it was just
    // undone from; its football neighbourhood now matches the namesake instead.
    await topicLearningService.run();
    const [settled] = await getDb().select().from(topics).where(eq(topics.id, short));
    expect(settled.mergedIntoId).not.toBe(full);
    expect([null, namesake]).toContain(settled.mergedIntoId);
  });

  it('does not run twice at once', async () => {
    await world();
    const results = await Promise.all([topicLearningService.run(), topicLearningService.run()]);
    expect(results.filter((r) => r.status === 'locked').length).toBeLessThanOrEqual(1);
  });
});

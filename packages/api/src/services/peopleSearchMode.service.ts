/**
 * Which query people search serves: the previous one over `users`, or the one
 * over the folded documents.
 *
 * The folded query is served only where the rollout (`config/peopleSearchFlags.ts`) is `enforce` AND the
 * backfill has marked the documents of this documents version ready. Anything else,
 * including not being able to tell, serves the previous query. `shadow` serves
 * the previous query and, for a sample of requests, also runs the folded one and
 * logs how the two compare, so the switch is measured on real traffic first.
 */

import { sqlStateOf } from '@oxy.so/db';
import { eq } from '@oxy.so/db/drizzle';
import { peopleSearchFoldedRollout } from '../config/peopleSearchFlags';
import { getDb } from '../config/postgres';
import { peopleSearchBackfills } from '../db/schema/peopleSearch';
import { PEOPLE_SEARCH_DOCUMENTS_VERSION } from '../db/schema/peopleSearchTriggers';
import { logger } from '../utils/logger';

/** How long one task trusts what it last read about readiness. */
const READINESS_TTL_MS = 30_000;
/** At most one shadow comparison starts per task in this long. */
const SHADOW_INTERVAL_MS = 5_000;

let readiness: { ready: boolean; readAt: number } | undefined;
let shadowStartedAt = Number.NEGATIVE_INFINITY;
let shadowRunning = false;

/**
 * What a failed query may log. The wrapper's own message repeats the statement
 * and its parameters, the searched term among them, so only the database's or
 * the driver's message underneath it is taken; without one, the kind of error.
 */
function failureOf(error: unknown): { error: string; sqlState: string | undefined } {
  const cause = error instanceof Error ? error.cause : undefined;
  return {
    error: cause instanceof Error ? cause.message : error instanceof Error ? error.name : 'unknown',
    sqlState: sqlStateOf(error),
  };
}

async function documentsAreReady(): Promise<boolean> {
  const now = Date.now();
  if (readiness && now - readiness.readAt < READINESS_TTL_MS) return readiness.ready;
  let ready = false;
  try {
    const [row] = await getDb()
      .select({ readyAt: peopleSearchBackfills.readyAt })
      .from(peopleSearchBackfills)
      .where(eq(peopleSearchBackfills.foldVersion, PEOPLE_SEARCH_DOCUMENTS_VERSION));
    ready = Boolean(row?.readyAt);
  } catch (error) {
    logger.warn(
      'Could not read people-search readiness; serving the previous query',
      failureOf(error),
    );
  }
  readiness = { ready, readAt: now };
  return ready;
}

export interface PeopleSearchPlan {
  /** Serve the query over the folded documents. */
  folded: boolean;
  /** Serve the previous query, and compare the folded one beside it. */
  shadow: boolean;
}

export async function peopleSearchPlan(): Promise<PeopleSearchPlan> {
  const rollout = peopleSearchFoldedRollout();
  if (rollout === 'off' || !(await documentsAreReady())) return { folded: false, shadow: false };
  return { folded: rollout === 'enforce', shadow: rollout === 'shadow' };
}

export type PeopleSearchSurface = 'profiles' | 'search' | 'users';

export interface ShadowComparison {
  surface: PeopleSearchSurface;
  /** The length of the term: the term itself is never logged. */
  termLength: number;
  served: { ids: string[]; ms: number };
  folded: () => Promise<string[]>;
}

/**
 * Run the folded query beside a served one and log the difference. Sampled and
 * one at a time per task, so measuring cannot double the load of searching.
 * Resolves when done; never rejects.
 */
export async function compareFoldedPeopleSearch(comparison: ShadowComparison): Promise<void> {
  const started = Date.now();
  if (shadowRunning || started - shadowStartedAt < SHADOW_INTERVAL_MS) return;
  shadowRunning = true;
  shadowStartedAt = started;
  const { surface, termLength, served } = comparison;
  try {
    const before = performance.now();
    const ids = await comparison.folded();
    const foldedMs = performance.now() - before;
    const inServed = new Set(served.ids);
    const inFolded = new Set(ids);
    logger.info('peopleSearch.shadow', {
      surface,
      termLength,
      servedMs: Math.round(served.ms),
      foldedMs: Math.round(foldedMs),
      servedCount: served.ids.length,
      foldedCount: ids.length,
      onlyServed: served.ids.filter((id) => !inFolded.has(id)).length,
      onlyFolded: ids.filter((id) => !inServed.has(id)).length,
      sameOrder: ids.join() === served.ids.join(),
    });
  } catch (error) {
    logger.warn('peopleSearch.shadow.failed', { surface, ...failureOf(error) });
  } finally {
    shadowRunning = false;
  }
}

/**
 * Run one people-search page as the plan says, and in `shadow` compare the
 * folded query beside it without making the caller wait.
 */
export async function servePeopleSearch<Row extends { id: string }>(options: {
  surface: PeopleSearchSurface;
  term: string;
  plan: PeopleSearchPlan;
  page: (folded: boolean) => PromiseLike<Row[]>;
}): Promise<Row[]> {
  const { surface, term, plan, page } = options;
  const before = performance.now();
  const rows = await page(plan.folded);
  if (plan.shadow) {
    void compareFoldedPeopleSearch({
      surface,
      termLength: term.length,
      served: { ids: rows.map((row) => row.id), ms: performance.now() - before },
      folded: async () => (await page(true)).map((row) => row.id),
    });
  }
  return rows;
}

/** Test-only: forget what was read about readiness and when a shadow last ran. */
export function resetPeopleSearchModeForTests(): void {
  readiness = undefined;
  shadowStartedAt = Number.NEGATIVE_INFINITY;
}

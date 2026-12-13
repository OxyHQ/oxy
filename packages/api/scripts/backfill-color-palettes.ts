#!/usr/bin/env bun
/**
 * One-shot for migration 0299: solve the palette of every colour already saved (profiles' `users.color`, accounts' theme presets) into
 * `color_palettes`, so no response has to solve one. Safe while the API serves, and to run again: a colour kept already is left.
 *
 *   bun packages/api/scripts/backfill-color-palettes.ts --dry-run   # count what it would solve, write nothing
 *   bun packages/api/scripts/backfill-color-palettes.ts             # solve and keep them
 *
 * Env: DATABASE_URL (required).
 */
import { writeSync } from 'node:fs';
import { closePostgres, connectPostgres } from '../src/config/postgres';
import { backfillColorPalettes } from '../src/services/colorPalettes.service';
import { logger } from '../src/utils/logger';

/**
 * A line on stderr, written synchronously: what the one-shot's log keeps of the run (counts and steps only). A stream write to a
 * pipe is buffered, and the task's log lost every line written after the connection (runs 49055986745, 49060792543).
 */
const say = (line: string) => writeSync(2, `${line}\n`);

async function main(): Promise<number> {
  const dryRun = process.argv.includes('--dry-run');
  say(`COLOR_PALETTE_BACKFILL_STEP=starting dryRun=${dryRun}`);
  await connectPostgres();
  say('COLOR_PALETTE_BACKFILL_STEP=connected');
  try {
    const result = await backfillColorPalettes({
      dryRun,
      onStep: (step) => say(`COLOR_PALETTE_BACKFILL_STEP=${step}`),
    });
    const line = `COLOR_PALETTE_BACKFILL=${JSON.stringify({ dryRun, ...result })}`;
    writeSync(1, `${line}\n`);
    say(line);
    return 0;
  } finally {
    await closePostgres();
  }
}

// The process is held until the run settles (a pending query is not always something the runtime waits for), and ends with its
// outcome, never silently.
const alive = setInterval(() => {}, 60_000);
/** The task's log driver keeps a line only once it has read it: the run waits a moment before it ends, so its last lines are kept. */
const end = (code: number) =>
  setTimeout(() => {
    clearInterval(alive);
    process.exitCode = code;
  }, 5_000);

main()
  .then(end)
  .catch((error: unknown) => {
    // The kind of error only: a failed query's message can carry its parameters.
    say(`COLOR_PALETTE_BACKFILL_FAILED=${error instanceof Error ? error.name : typeof error}`);
    logger.error('Colour palette backfill failed', {
      errorName: error instanceof Error ? error.name : typeof error,
    });
    end(1);
  });

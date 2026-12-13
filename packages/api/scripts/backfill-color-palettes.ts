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
import { closePostgres, connectPostgres } from '../src/config/postgres';
import { backfillColorPalettes } from '../src/services/colorPalettes.service';
import { logger } from '../src/utils/logger';

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  await connectPostgres();
  try {
    const result = await backfillColorPalettes({ dryRun });
    const line = `COLOR_PALETTE_BACKFILL=${JSON.stringify({ dryRun, ...result })}`;
    // On both streams: the one-shot's log keeps what the task wrote to either.
    process.stdout.write(`${line}\n`);
    process.stderr.write(`${line}\n`);
  } finally {
    await closePostgres();
  }
}

main().catch((error: unknown) => {
  // The kind of error only: a failed query's message can carry its parameters.
  process.stderr.write(
    `COLOR_PALETTE_BACKFILL_FAILED=${error instanceof Error ? error.name : typeof error}\n`,
  );
  logger.error('Colour palette backfill failed', {
    errorName: error instanceof Error ? error.name : typeof error,
  });
  process.exitCode = 1;
});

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
  await connectPostgres();
  try {
    const result = await backfillColorPalettes({ dryRun: process.argv.includes('--dry-run') });
    process.stdout.write(
      `COLOR_PALETTE_BACKFILL=${JSON.stringify({ dryRun: process.argv.includes('--dry-run'), ...result })}\n`,
    );
  } finally {
    await closePostgres();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    logger.error(
      'Colour palette backfill failed',
      error instanceof Error ? error.message : String(error),
    );
    process.exit(1);
  });
}

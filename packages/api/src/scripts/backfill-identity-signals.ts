/**
 * Mark existing accounts for CrowdSource's identity signals
 * (`docs/reputation/identity-signals.md`). Prints counts only.
 *
 * Run it through `.github/workflows/backfill-identity-signals.yml`, dry first.
 *
 *   bun run packages/api/src/scripts/backfill-identity-signals.ts          # dry run
 *   bun run packages/api/src/scripts/backfill-identity-signals.ts --apply
 *
 * Env: DATABASE_URL. `DRY_RUN=false` is the same as `--apply`. Exit 1 when any
 * account could not be derived.
 */

import { closePostgres, connectPostgres } from '../config/postgres';
import { backfillIdentitySignals } from '../services/identitySignals/backfill';
import { logger } from '../utils/logger';

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply') || process.env.DRY_RUN === 'false';
  await connectPostgres();
  try {
    const summary = await backfillIdentitySignals({ dryRun: !apply });
    process.stdout.write(`${JSON.stringify({ summary })}\n`);
    if (summary.failed > 0) process.exitCode = 1;
  } finally {
    await closePostgres();
  }
}

main().catch((error: unknown) => {
  // A failed query's message carries its parameters, an account id among them:
  // only the kind of error is printed.
  logger.error('[IdentitySignalBackfill] failed', {
    errorName: error instanceof Error ? error.name : typeof error,
  });
  process.exitCode = 1;
});

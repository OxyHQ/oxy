#!/usr/bin/env bun
import { connectPostgres, closePostgres } from '../config/postgres';
import { closeRedis } from '../config/redis';
import { probeVideoMetadataBacklog } from './video-metadata-probe';
import { logger } from '../utils/logger';

/** Inside the workflow's 90-minute wait, with room for the last page. */
const DEFAULT_MAX_SECONDS = 3000;

async function main() {
  const dryRun = process.env.DRY_RUN !== 'false';
  try {
    await connectPostgres();
    const result = await probeVideoMetadataBacklog({
      dryRun,
      afterTime: process.env.AFTER || undefined,
      maxSeconds: process.env.MAX_SECONDS ? Number(process.env.MAX_SECONDS) : DEFAULT_MAX_SECONDS,
      concurrency: process.env.CONCURRENCY ? Number(process.env.CONCURRENCY) : undefined,
    });
    logger.info('Video metadata probe complete', { dryRun, ...result });
    // 75: more to do (the time budget ran out) or some probes failed; rerun with AFTER.
    if (!result.reachedEnd || result.failed) process.exitCode = 75;
  } finally {
    try {
      await closePostgres();
    } finally {
      await closeRedis();
    }
  }
}

// The exit code is set explicitly: left to `process.exitCode`, a pass that ran
// out of its budget exited 0 in production (a closing client ends the process
// first), so the workflow could not tell an incomplete pass from a complete one.
main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((error: unknown) => {
    logger.error('Video metadata probe aborted', { error });
    process.exit(1);
  });

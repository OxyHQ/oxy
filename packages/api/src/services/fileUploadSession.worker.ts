/**
 * The large-upload worker (ADR 0043 stage 4b), on every API task.
 *
 * Each tick verifies the `verifying` uploads whose lease is free — the ones a
 * `complete` request handed off after its wait, and any whose verifier died —
 * and aborts the `uploading` ones nobody completed by their deadline (S3
 * discards their parts; a storage reservation is released). It also resumes a
 * reference reconciliation commit whose task died, and deletes the items of
 * reconciliation sessions that ended (ADR 0043 D6). Leases make it
 * safe on every task at once (`FileUploadSessionService.verify`).
 *
 * Always on: there is nothing to do until an application opens an upload. It
 * polls every 30 s.
 */

import { logger } from '../utils/logger';
import { logBackgroundFailure } from '../utils/databaseReadOnly';
import { fileUploadSessionService } from './fileUploadSessionSingleton';
import { fileIngestService } from './fileIngestSingleton';
import { refetchLargeImport } from './fileImport.service';
import {
  resumeStalledReconciliationCommits,
  sweepEndedReconciliations,
} from './fileReferenceReconciliation.service';

const DEFAULT_INTERVAL_MS = 30_000;

let timer: ReturnType<typeof setInterval> | null = null;
let tickInFlight = false;

async function tick(): Promise<void> {
  if (tickInFlight) return;
  tickInFlight = true;
  try {
    const result = await fileUploadSessionService.sweep();
    if (result.verified > 0 || result.expired > 0) {
      logger.info('[FileUploads] Sweep', result);
    }
    // Large imports and recording targets (ADR 0043 stage 4c) ride the same
    // worker: verify what is due, re-fetch an import whose fetcher died, abort
    // what expired.
    const ingests = await fileIngestService.sweep(refetchLargeImport);
    if (ingests.verified > 0 || ingests.resumed > 0 || ingests.expired > 0) {
      logger.info('[FileUploads] Ingest sweep', ingests);
    }
    // A reconciliation commit outlives its request under a lease; one whose
    // task died (a deploy) is taken over here once the lease has passed.
    const commits = await resumeStalledReconciliationCommits();
    if (commits > 0) logger.info('[FileUploads] Reconciliation commits resumed', { commits });
    // A session that ended without deleting its items (it expired open, or a
    // delete was interrupted) loses them here, a bounded batch per pass.
    const swept = await sweepEndedReconciliations();
    if (swept.retired > 0 || swept.deleted > 0) {
      logger.info('[FileUploads] Reconciliation items swept', { ...swept });
    }
  } catch (error) {
    logBackgroundFailure('[FileUploads] Sweep failed', error);
  } finally {
    tickInFlight = false;
  }
}

export function startFileUploadSessionWorker(): boolean {
  if (timer) return true;
  const intervalMs = Math.max(DEFAULT_INTERVAL_MS, 1_000);
  timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  logger.info('[FileUploads] Worker started', { intervalMs });
  return true;
}

export function stopFileUploadSessionWorker(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}

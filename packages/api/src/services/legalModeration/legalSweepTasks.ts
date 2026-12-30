/**
 * The tasks the legal-moderation sweep visits (`queue/legalModerationSweep.queue.ts`).
 * Importing this module registers them; each flow adds its own here.
 */

import { logger } from '../../utils/logger';
import { registerLegalSweepTask } from '../../queue/legalModerationSweep.queue';
import { processReceivedCopyrightClaims } from '../contentClaims/copyrightAutomation';
import { reinstateDueCounterNotices } from '../contentClaims/counterNoticeClock';
import { decideDueStrikes } from '../dmca/strikes.service';
import { reevaluateWaitingOrders } from './authorityOrderVerification.service';
import { resumeOpenOrders } from './authorityOrders.service';
import {
  reconcileApplicationGeoRestrictions,
  reconcileGeoRestrictions,
} from './fileGeoRestrictions';
import { runJuryCaseBatch } from './juryCases.service';
import { releaseDelayedStatements } from './statementOfReasons.service';

registerLegalSweepTask({
  name: 'release-delayed-statements',
  run: (now) => releaseDelayedStatements(now),
});

/** The statutory dates come first: a restored file is the thing with a legal deadline. */
registerLegalSweepTask({
  name: 'reinstate-due-counter-notices',
  run: (now) => reinstateDueCounterNotices(now),
});

registerLegalSweepTask({
  name: 'process-received-copyright-claims',
  run: (now) => processReceivedCopyrightClaims(now),
});

registerLegalSweepTask({
  name: 'decide-due-copyright-strikes',
  run: (now) => decideDueStrikes(now),
});

registerLegalSweepTask({
  name: 'sync-jury-cases',
  run: async (now) => {
    const result = await runJuryCaseBatch(undefined, now);
    return result.decided;
  },
});

/** An authority order interrupted half-way, or waiting for an application's answer, is finished here. */
registerLegalSweepTask({
  name: 'resume-open-authority-orders',
  run: (now) => resumeOpenOrders(now),
});

/** The objects of every restricted file say so, including a rendition made after the restriction. */
registerLegalSweepTask({
  name: 'reconcile-geo-restrictions',
  run: (now) => reconcileGeoRestrictions(now),
});

/** A waiting authority order is re-checked, so a registration or a callback is never missed. */
registerLegalSweepTask({
  name: 'reevaluate-waiting-authority-orders',
  run: (now) => reevaluateWaitingOrders(now),
});

/**
 * The files an application limited to some countries (`fileGeoRestrictions.ts`): a film's ladder is
 * thousands of objects and takes minutes to mark, so the tick starts the work and does not wait for
 * it, which keeps the statutory tasks above on their minute. One run at a time.
 */
let applicationRestrictionsRunning = false;
registerLegalSweepTask({
  name: 'reconcile-application-geo-restrictions',
  run: async (now) => {
    if (applicationRestrictionsRunning) return 0;
    applicationRestrictionsRunning = true;
    void reconcileApplicationGeoRestrictions(now)
      .catch((error: unknown) => {
        logger.error(
          '[GeoRestriction] The sweep of an application’s restrictions failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      })
      .finally(() => {
        applicationRestrictionsRunning = false;
      });
    return 0;
  },
});

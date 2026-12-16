/**
 * The tasks the legal-moderation sweep visits (`queue/legalModerationSweep.queue.ts`).
 * Importing this module registers them; each flow adds its own here.
 */

import { registerLegalSweepTask } from '../../queue/legalModerationSweep.queue';
import { processReceivedCopyrightClaims } from '../contentClaims/copyrightAutomation';
import { reinstateDueCounterNotices } from '../contentClaims/counterNoticeClock';
import { decideDueStrikes } from '../dmca/strikes.service';
import { reevaluateWaitingOrders } from './authorityOrderVerification.service';
import { resumeOpenOrders } from './authorityOrders.service';
import { reconcileGeoRestrictions } from './fileGeoRestrictions';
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

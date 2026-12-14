/**
 * The tasks the legal-moderation sweep visits (`queue/legalModerationSweep.queue.ts`).
 * Importing this module registers them; each flow adds its own here.
 */

import { registerLegalSweepTask } from '../../queue/legalModerationSweep.queue';
import { processReceivedCopyrightClaims } from '../contentClaims/copyrightAutomation';
import { reinstateDueCounterNotices } from '../contentClaims/counterNoticeClock';
import { decideDueStrikes } from '../dmca/strikes.service';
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

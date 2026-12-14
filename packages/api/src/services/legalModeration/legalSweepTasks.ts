/**
 * The tasks the legal-moderation sweep visits (`queue/legalModerationSweep.queue.ts`).
 * Importing this module registers them; each flow adds its own here.
 */

import { registerLegalSweepTask } from '../../queue/legalModerationSweep.queue';
import { releaseDelayedStatements } from './statementOfReasons.service';

registerLegalSweepTask({
  name: 'release-delayed-statements',
  run: (now) => releaseDelayedStatements(now),
});

import policies from '../web-build/policies.json' with { type: 'json' };
import { createAccountsWorker } from './worker.mjs';

export default createAccountsWorker(policies);

/** The arguments of `scripts/send-terms-notice-emails.ts`. */

export const TERMS_NOTICE_EMAIL_USAGE = `Usage: bun scripts/send-terms-notice-emails.ts --dry-run
       bun scripts/send-terms-notice-emails.ts --confirm [--limit=N] [--batch-size=N]

  --dry-run   print the recipient count and a sample; sends and writes nothing
  --confirm   send the email for real`;

export interface TermsNoticeEmailArgs {
  mode: 'dry-run' | 'send';
  limit?: number;
  batchSize?: number;
}

/** Throws the usage unless exactly one of `--dry-run` and `--confirm` is given. */
export function parseTermsNoticeEmailArgs(args: readonly string[]): TermsNoticeEmailArgs {
  const modes: TermsNoticeEmailArgs['mode'][] = [];
  const numbers: { limit?: number; batchSize?: number } = {};
  for (const arg of args) {
    const option = /^--(limit|batch-size)=([1-9]\d*)$/.exec(arg);
    if (arg === '--dry-run') modes.push('dry-run');
    else if (arg === '--confirm') modes.push('send');
    else if (option) numbers[option[1] === 'limit' ? 'limit' : 'batchSize'] = Number(option[2]);
    else throw new Error(TERMS_NOTICE_EMAIL_USAGE);
  }
  const [mode, ...more] = modes;
  if (!mode || more.length > 0) throw new Error(TERMS_NOTICE_EMAIL_USAGE);
  return { mode, ...numbers };
}

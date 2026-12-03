/**
 * The one-off Terms & Privacy Policy notice email
 * (`docs/auth/terms-change-notice.md`). Run by hand only: nothing schedules it
 * and no deploy runs it.
 *
 * From packages/api, in an environment with DATABASE_URL and the outbound mail
 * relay of the intended deployment:
 *   bun scripts/send-terms-notice-emails.ts --dry-run   # count + sample only
 *   bun scripts/send-terms-notice-emails.ts --confirm   # sends
 */
import { closePostgres, connectPostgres } from '../src/config/postgres';
import {
  parseTermsNoticeEmailArgs,
  TERMS_NOTICE_EMAIL_USAGE,
} from '../src/scripts/termsNoticeEmailArgs';
import { sendSystem } from '../src/services/accountEmail.mail';
import {
  previewTermsNoticeEmails,
  sendTermsNoticeEmails,
} from '../src/services/termsNoticeEmail.service';

async function main() {
  const args = parseTermsNoticeEmailArgs(process.argv.slice(2));
  await connectPostgres();
  try {
    if (args.mode === 'dry-run') {
      console.log(
        JSON.stringify({ mode: args.mode, ...(await previewTermsNoticeEmails()) }, null, 2),
      );
      return;
    }
    const result = await sendTermsNoticeEmails({
      deliver: sendSystem,
      limit: args.limit,
      batchSize: args.batchSize,
      onBatch: (progress) => console.log(JSON.stringify({ mode: args.mode, ...progress })),
    });
    console.log(JSON.stringify({ mode: args.mode, done: true, ...result }));
    if (result.failed > 0) process.exitCode = 1;
  } finally {
    await closePostgres();
  }
}

main().catch((error: unknown) => {
  // Only the usage is safe to print: a driver error can carry addresses.
  console.error(
    error instanceof Error && error.message === TERMS_NOTICE_EMAIL_USAGE
      ? error.message
      : 'Terms notice email run failed. Check database and relay access, then rerun the dry-run.',
  );
  process.exitCode = 1;
});

/**
 * Accounts' additions to the Oxy CSP baseline, read by
 * `packages/core/scripts/writePagesHeaders.ts` after the export.
 *
 * What the embedded Gemies SDK loads (its API and voice socket, the voice worklets) is the SDK's
 * own declaration, composed in with `withGemiesSdkCsp`: no Gemies origin is written here. What
 * stays is Accounts' own: the service worker, `blob:` images and fetches, and PostHog.
 *
 * No `immutable`: Accounts is a Workers Static Assets app in single-page-application mode, which
 * answers a missing hashed file with `index.html` (200), so a year-long rule would pin that HTML
 * to the file's name. `writePagesHeaders` refuses it until misses are served as 404.
 */
import { withGemiesSdkCsp } from '@gemies/sdk/csp';
import type { OxyPagesHeadersOptions } from '@oxy.so/core/server';

export default {
  csp: withGemiesSdkCsp({
    workerSrc: ["'self'"],
    imgSrc: ['blob:'],
    connectSrc: ['blob:', 'https://eu.i.posthog.com'],
  }),
} satisfies OxyPagesHeadersOptions;

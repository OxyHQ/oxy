/**
 * `oxy.termsNotice` — the advance notice of a Terms & Privacy Policy change.
 *
 * Wire types live in `@oxy.so/contracts` (`termsNotice.ts`).
 * `@oxy.so/services` renders a notice as its Bloom `TermsNoticeBanner`. The API has
 * retired the in-app notice and answers `notice: null`, so nothing is drawn.
 */
import type { TermsNoticeState } from '@oxy.so/contracts';
import type { OxyContext } from '../client/context';

export class TermsNoticeApi {
  constructor(protected readonly ctx: OxyContext) {}

  /** The signed-in account's notice; `null` when there is none to show. */
  async get(): Promise<TermsNoticeState> {
    return this.ctx.request<TermsNoticeState>('GET', '/users/me/terms-notice', undefined, {
      cache: false,
    });
  }

  /** Close the in-app notice of `version`. Refused with 409 when `version` is not current. */
  async dismiss(version: string): Promise<TermsNoticeState> {
    return this.ctx.request<TermsNoticeState>(
      'POST',
      '/users/me/terms-notice/dismiss',
      { version },
      { cache: false },
    );
  }
}

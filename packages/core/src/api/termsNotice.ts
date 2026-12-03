/**
 * `oxy.termsNotice` — the advance notice of a Terms & Privacy Policy change.
 *
 * One notice per account and version, shared by every Oxy app. Wire types live
 * in `@oxy.so/contracts` (`termsNotice.ts`). `@oxy.so/services` renders it as
 * `<TermsNoticeBanner />`.
 */
import type { TermsNoticeState } from '@oxy.so/contracts';
import type { OxyContext } from '../client/context';

export class TermsNoticeApi {
  constructor(protected readonly ctx: OxyContext) {}

  /**
   * The signed-in account's notice. The first read of an account that has not
   * been told yet is what gives it the notice and starts its notice period.
   */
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

import { stubbedClient } from './helpers';

describe('oxy.termsNotice', () => {
  it('reads the notice without caching', async () => {
    const { oxy, request } = stubbedClient('me');
    const state = { notice: null };
    request.mockResolvedValue(state);
    await expect(oxy.termsNotice.get()).resolves.toBe(state);
    expect(request).toHaveBeenCalledWith('GET', '/users/me/terms-notice', undefined, {
      cache: false,
    });
  });

  it('dismisses the version the person was shown', async () => {
    const { oxy, request } = stubbedClient('me');
    request.mockResolvedValue({ notice: null });
    await oxy.termsNotice.dismiss('2026-12-02');
    expect(request).toHaveBeenCalledWith(
      'POST',
      '/users/me/terms-notice/dismiss',
      { version: '2026-12-02' },
      { cache: false },
    );
  });
});

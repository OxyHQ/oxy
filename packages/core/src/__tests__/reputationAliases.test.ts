/**
 * The feature was called Reputation; it is Ethos. An app written against the
 * former SDK names must keep working, on the same instance and the `/ethos`
 * routes.
 */

import * as core from '../index';
import { OxyServer } from '../server/OxyServer';
import * as server from '../server';
import { OxyServices } from '../OxyServices';

it('serves `reputation` as the `ethos` namespace itself', () => {
  const oxy = new OxyServices({ baseURL: 'http://test.invalid' });

  expect(oxy.reputation).toBe(oxy.ethos);
  expect('award' in oxy.reputation).toBe(false);
});

it('serves `reputation.award` on a service client', () => {
  const oxy = new OxyServer({
    baseURL: 'http://test.invalid',
    serviceAuth: { apiKey: 'k', apiSecret: 's' },
  });

  expect(oxy.reputation).toBe(oxy.ethos);
  expect(typeof oxy.reputation.award).toBe('function');
});

it('keeps the former exports pointing at the same implementations', () => {
  expect(server.ServerReputationApi).toBe(server.ServerEthosApi);
  expect(core.reputationCategoryLabel).toBe(core.ethosCategoryLabel);
  expect(core.REPUTATION_CACHE_PREFIX).toBe(core.ETHOS_CACHE_PREFIX);
  expect(core.ETHOS_CACHE_PREFIX).toBe('GET:/ethos/');
});

it('answers a former translation key with its Ethos text', () => {
  for (const key of ['reputation.faq.title', 'welcomeNew.reputation.title', 'profile.reputation']) {
    const successor = key.replace('reputation', 'ethos');

    expect(core.translate('en-US', key)).toBe(core.translate('en-US', successor));
    expect(core.translate('en-US', key)).toContain('Ethos');
  }
  expect(core.translate('en-US', 'reputation.nothing.here')).toBe('reputation.nothing.here');
});

/**
 * The feature was called Reputation; it is Ethos. Every name a published
 * consumer imports must keep resolving, to the SAME object as its successor.
 */

import * as client from '../client';
import * as contracts from '../index';
import * as legacy from '../reputation';

const successorOf = (name: string): string =>
  name.replace('REPUTATION', 'ETHOS').replace('Reputation', 'Ethos').replace('reputation', 'ethos');

it.each(Object.keys(legacy))('%s is its Ethos successor, exported from the root', (name) => {
  const exports = contracts as unknown as Record<string, unknown>;
  const successor = exports[successorOf(name)];

  expect(successor).toBeDefined();
  expect(exports[name]).toBe(successor);
});

it('keeps the whole former value surface', () => {
  expect(Object.keys(legacy)).toHaveLength(27);
});

it('keeps the zod-free guard on the client entry', () => {
  expect(client.isFullReputationBalance).toBe(client.isFullEthosBalance);
});

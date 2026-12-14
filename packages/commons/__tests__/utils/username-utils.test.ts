/**
 * `validateUsernameFormat`, `isValidUsername` and `sanitizeUsernameInput` were
 * DELETED from this module. They were a third copy of the username policy —
 * `length >= 4 && /^[a-z0-9]+$/i` plus a coercer that lower-cased and stripped
 * every separator — and it agreed with neither the server nor the SDK. The rule
 * lives once, in `@oxy.so/contracts`, with its own suite; this file now covers the
 * one thing that is genuinely local, the suggestion generator, and asserts what
 * it generates is storable under that single rule.
 */

import { generateSuggestedUsername } from '@/utils/auth/usernameUtils';
import { isValidUsername } from '@oxy.so/contracts';

import {
  USERNAME_ADJECTIVES,
  USERNAME_NOUNS,
  USERNAME_NUM_SUFFIX_MAX,
  USERNAME_NUM_SUFFIX_MIN,
} from '@/constants/auth';

describe('generateSuggestedUsername', () => {
  it('returns a string matching adjective + noun + number pattern', () => {
    const suggestion = generateSuggestedUsername();
    expect(suggestion.length).toBeGreaterThan(0);
  });

  it('contains a known adjective from the list', () => {
    const suggestion = generateSuggestedUsername();
    const hasAdjective = USERNAME_ADJECTIVES.some((adj) => suggestion.startsWith(adj));
    expect(hasAdjective).toBe(true);
  });

  it('contains a known noun from the list', () => {
    const suggestion = generateSuggestedUsername();
    const hasNoun = USERNAME_NOUNS.some((noun) => suggestion.includes(noun));
    expect(hasNoun).toBe(true);
  });

  it('ends with a number in the configured range', () => {
    const suggestion = generateSuggestedUsername();
    const trailingNumber = Number.parseInt(suggestion.match(/(\d+)$/)?.[1] ?? '', 10);
    expect(trailingNumber).toBeGreaterThanOrEqual(USERNAME_NUM_SUFFIX_MIN);
    expect(trailingNumber).toBeLessThanOrEqual(USERNAME_NUM_SUFFIX_MAX);
  });

  it('produces output the ONE policy accepts', () => {
    // Generate a batch to defend against statistical flukes from a single sample.
    // A suggestion the server would refuse is worse than no suggestion: it is
    // offered, accepted by the field, and 400ed on submit.
    for (let i = 0; i < 25; i++) {
      const suggestion = generateSuggestedUsername();
      expect(isValidUsername(suggestion)).toBe(true);
    }
  });

  /**
   * Oxy refuses a username with a capital (`USERNAME_NOT_LOWERCASE`, ADR 0074) and never folds it,
   * so a suggestion must be lowercase before it is offered. The generator takes no input to
   * lower-case; what could introduce a capital is a word list, so every word is asserted and every
   * adjective + noun pairing is run through the policy, not a sample of them.
   */
  describe('lowercase, as Oxy requires', () => {
    it('keeps every word list entry lowercase', () => {
      for (const word of [...USERNAME_ADJECTIVES, ...USERNAME_NOUNS]) {
        expect(word).toBe(word.toLowerCase());
        expect(word).toBe(word.normalize('NFC'));
      }
    });

    it('is lowercase and storable for every adjective + noun pairing, at both ends of the number range', () => {
      for (const adjective of USERNAME_ADJECTIVES) {
        for (const noun of USERNAME_NOUNS) {
          for (const suffix of [USERNAME_NUM_SUFFIX_MIN, USERNAME_NUM_SUFFIX_MAX]) {
            const candidate = `${adjective}${noun}${suffix}`;
            expect(candidate).toBe(candidate.toLowerCase());
            expect(isValidUsername(candidate)).toBe(true);
          }
        }
      }
    });

    it('is lowercase on every draw', () => {
      for (let i = 0; i < 200; i++) {
        const suggestion = generateSuggestedUsername();
        expect(suggestion).toBe(suggestion.toLowerCase());
      }
    });
  });
});

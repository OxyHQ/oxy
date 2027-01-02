/**
 * The official bots (`officialBots` in the registry) are the one place a bot
 * handle without the `bot` suffix, or a reserved one, is admitted, and the seed
 * that mints them writes to production accounts that are never deleted. Pinned:
 *
 *  - only a name the registry declares is admitted (`declaredOfficialBot`), and
 *    its shape is still every handle's (`canonicalOfficialBotUsername`);
 *  - the plan mints, adopts only a bot it could have minted, and refuses every
 *    other holder of the handle;
 *  - Gemies declares `@alia` under its owner account and `@oxana` under the platform owner,
 *    each with a look Oxy accepts.
 */

import {
  NUMERIC_USERNAME_MESSAGE,
  avatarCharacterFor,
  avatarCharacterSchema,
} from '@oxy.so/contracts';
import { RESERVED_USERNAMES } from '@oxy.so/contracts/client';
import { BadRequestError } from '../../utils/error';
import { isAssignableUserColor } from '../../utils/profileColor';
import { canonicalOfficialBotUsername } from '../../services/accountCreation.service';
import {
  computeOfficialBotPlan,
  declaredOfficialBot,
  officialBotEntries,
  officialBotOwnerUsername,
  type OfficialBotEntry,
} from '../officialBotSpecs';
import {
  GEMIES_APPLICATION_ID,
  PLATFORM_OWNER_ACCOUNT_USERNAME,
  SEED_APPS,
  type SeedAppSpec,
} from '../seedOxyApplicationsSpecs';

/** Gemies' `OXANA_GEMIE_ID` (`lib/support/tenants.ts`): the id her look is derived from. */
const OXANA_GEMIE_ID = '01a2d51f-01f7-759f-9ca5-06c6d1582b0d';

const OWNER = 'owner-account';

const APP: SeedAppSpec = {
  name: 'Example',
  description: 'An example application.',
  ownerAccountUsername: 'example-owner',
  officialBots: [
    {
      username: 'helper',
      displayName: 'Helper',
      bio: 'Helps.',
      color: 'purple',
      character: { preset: 'blue_beret' },
    },
  ],
} as SeedAppSpec;

const ENTRY: OfficialBotEntry = officialBotEntries([APP])[0];

describe('declaredOfficialBot', () => {
  it('admits exactly a declared username', () => {
    expect(declaredOfficialBot('helper', [APP])?.application.name).toBe('Example');
    expect(declaredOfficialBot('helperbot', [APP])).toBeNull();
    expect(declaredOfficialBot('Helper', [APP])).toBeNull();
    expect(declaredOfficialBot('anybody', [APP])).toBeNull();
  });
});

describe('canonicalOfficialBotUsername', () => {
  it('keeps every handle’s shape, and nothing else', () => {
    expect(canonicalOfficialBotUsername('alia')).toBe('alia');
    expect(() => canonicalOfficialBotUsername('Alia')).toThrow(BadRequestError);
    expect(() => canonicalOfficialBotUsername('ab')).toThrow(BadRequestError);
    expect(() => canonicalOfficialBotUsername('a--b')).toThrow(BadRequestError);
    expect(() => canonicalOfficialBotUsername('12345')).toThrow(NUMERIC_USERNAME_MESSAGE);
  });
});

describe('officialBotOwnerUsername', () => {
  it('is the bot’s own owner, else its application’s, else nobody', () => {
    expect(officialBotOwnerUsername(ENTRY)).toBe('example-owner');
    const own = officialBotEntries([
      { ...APP, officialBots: [{ ...(APP.officialBots ?? [])[0], ownerAccountUsername: 'oxy' }] },
    ])[0];
    expect(officialBotOwnerUsername(own)).toBe('oxy');
    const none = officialBotEntries([{ ...APP, ownerAccountUsername: undefined }])[0];
    expect(officialBotOwnerUsername(none)).toBeUndefined();
  });
});

describe('computeOfficialBotPlan', () => {
  const holder = (
    over: Partial<NonNullable<Parameters<typeof computeOfficialBotPlan>[1]['usernameHolder']>>,
  ) => ({
    usernameHolder: {
      id: 'bot-1',
      kind: 'bot',
      parentAccountId: OWNER,
      accountStatus: 'active',
      ...over,
    },
  });

  it('mints a handle nobody holds', () => {
    expect(computeOfficialBotPlan(ENTRY, { usernameHolder: null }, OWNER)).toEqual({
      kind: 'create',
    });
  });

  it('adopts the active bot under the owner account, writing nothing', () => {
    expect(computeOfficialBotPlan(ENTRY, holder({}), OWNER)).toEqual({
      kind: 'adopt',
      accountId: 'bot-1',
    });
  });

  it('refuses a handle held by a person, a bot elsewhere or an inactive bot', () => {
    expect(computeOfficialBotPlan(ENTRY, holder({ kind: 'personal' }), OWNER).kind).toBe('refuse');
    expect(
      computeOfficialBotPlan(ENTRY, holder({ parentAccountId: 'someone-else' }), OWNER).kind,
    ).toBe('refuse');
    expect(computeOfficialBotPlan(ENTRY, holder({ accountStatus: 'archived' }), OWNER).kind).toBe(
      'refuse',
    );
  });
});

describe('the declared official bots', () => {
  const entries = officialBotEntries(SEED_APPS);

  it('are Gemies’ Alia, @alia, under Gemies’ owner account', () => {
    const alia = entries.find((entry) => entry.name === 'alia');
    expect(alia?.application.id).toBe(GEMIES_APPLICATION_ID);
    expect(alia?.application.ownerAccountUsername).toBeDefined();
    expect(alia?.bot.displayName).toBe('Alia');
    // Exactly the orchid Gemies draws her in, never a nearest preset.
    expect(alia?.bot.color).toBe('#dd6adc');
    expect(officialBotOwnerUsername(alia as OfficialBotEntry)).toBe(
      alia?.application.ownerAccountUsername,
    );
  });

  it('are Oxana, @oxana, Oxy’s support gemie, under the platform owner and not a product’s project', () => {
    const oxana = entries.find((entry) => entry.name === 'oxana');
    expect(oxana?.application.id).toBe(GEMIES_APPLICATION_ID);
    expect(oxana?.bot.displayName).toBe('Oxana');
    expect(oxana?.bot.bio).toBe("Oxy's support assistant.");
    expect(oxana?.bot.color).toBe('#7c3aed');
    // The look Gemies' `avatarCharacterFor` gives her row's id, with no uploaded image.
    expect(oxana?.bot.character).toEqual(avatarCharacterFor(OXANA_GEMIE_ID));
    expect(oxana?.bot.ownerAccountUsername).toBe(PLATFORM_OWNER_ACCOUNT_USERNAME);
    expect(officialBotOwnerUsername(oxana as OfficialBotEntry)).toBe('oxy');
  });

  it('each has a unique handle of every handle’s shape, a colour Oxy stores and a valid character', () => {
    const names = entries.map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
    for (const entry of entries) {
      expect(canonicalOfficialBotUsername(entry.name)).toBe(entry.name);
      expect(isAssignableUserColor(entry.bot.color)).toBe(true);
      expect(avatarCharacterSchema.safeParse(entry.bot.character).success).toBe(true);
      expect(officialBotOwnerUsername(entry)).toBeDefined();
    }
  });

  it('keep `alia` reserved for everybody else: only the seed’s declared path mints it', () => {
    expect(RESERVED_USERNAMES.has('alia')).toBe(true);
  });
});

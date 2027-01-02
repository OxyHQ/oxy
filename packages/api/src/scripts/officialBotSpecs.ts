/**
 * The official agents Oxy applications run as their own (`officialBots` in
 * `seedOxyApplicationsSpecs.ts`), and the plan `scripts/seed-official-bots.ts`
 * follows for each: mint its `bot` account under the application's owner
 * account, adopt the one already there, or refuse.
 *
 * Pure: what the database holds comes in as an observation, so the dry run and
 * the real run compute the same plan on one code path.
 */

import {
  SEED_APPS,
  type FirstPartyOfficialBot,
  type SeedAppSpec,
} from './seedOxyApplicationsSpecs';

/** One declared official bot with the application that runs it. */
export interface OfficialBotEntry {
  /** The bot's username: the seed's idempotency key and what `ONLY_OFFICIAL_BOTS` names. */
  readonly name: string;
  readonly bot: FirstPartyOfficialBot;
  readonly application: SeedAppSpec;
}

/** Every declared official bot, in registry order. */
export function officialBotEntries(apps: readonly SeedAppSpec[] = SEED_APPS): OfficialBotEntry[] {
  return apps.flatMap((application) =>
    (application.officialBots ?? []).map((bot) => ({ name: bot.username, bot, application })),
  );
}

/**
 * The username of the account the bot is minted under: its own declaration, else
 * its application's owner account, else `undefined` (the seed refuses: an
 * official bot never falls back to an account nobody named).
 */
export function officialBotOwnerUsername(entry: OfficialBotEntry): string | undefined {
  return entry.bot.ownerAccountUsername ?? entry.application.ownerAccountUsername;
}

/**
 * The declared official bot with this exact (stored, lowercase) username, or
 * null. The only way a bot handle without the `bot` suffix, or a reserved one,
 * is admitted: `AccountService.createChildAccount` asks this when its caller
 * says `officialBot`, and refuses any name the registry does not declare.
 */
export function declaredOfficialBot(
  username: string,
  apps: readonly SeedAppSpec[] = SEED_APPS,
): OfficialBotEntry | null {
  return officialBotEntries(apps).find((entry) => entry.name === username) ?? null;
}

/** What the database holds for one official bot today. */
export interface OfficialBotObservation {
  /** The account holding the bot's username (case-folded, as the unique index does), or null. */
  readonly usernameHolder: {
    readonly id: string;
    readonly kind: string;
    readonly parentAccountId: string | null;
    readonly accountStatus: string;
  } | null;
}

export type OfficialBotPlan =
  | { readonly kind: 'create' }
  | { readonly kind: 'adopt'; readonly accountId: string }
  | { readonly kind: 'refuse'; readonly reason: string };

/**
 * The plan for one official bot under `ownerAccountId`, the application's owner
 * account.
 *
 * REFUSES rather than working around a collision: a handle held by anything but
 * an active bot directly under the owner is somebody else's account, and this
 * seed never renames, re-parents or relabels an account it did not create.
 * Adopting writes nothing: an existing bot keeps the look people have edited.
 */
export function computeOfficialBotPlan(
  entry: OfficialBotEntry,
  observation: OfficialBotObservation,
  ownerAccountId: string,
): OfficialBotPlan {
  const holder = observation.usernameHolder;
  if (holder === null) return { kind: 'create' };
  if (holder.kind !== 'bot') {
    return {
      kind: 'refuse',
      reason: `the username "${entry.name}" is held by a "${holder.kind}" account, not a bot.`,
    };
  }
  if (holder.parentAccountId !== ownerAccountId) {
    return {
      kind: 'refuse',
      reason:
        `the username "${entry.name}" is held by a bot outside its owner account. ` +
        'This seed adopts only a bot it could have minted.',
    };
  }
  if (holder.accountStatus !== 'active') {
    return {
      kind: 'refuse',
      reason: `the bot "${entry.name}" exists but is ${holder.accountStatus}; restore it by hand first.`,
    };
  }
  return { kind: 'adopt', accountId: holder.id };
}

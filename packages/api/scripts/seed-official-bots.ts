#!/usr/bin/env bun
/**
 * Idempotent seed: mint the official agents Oxy applications run as their own
 * (`officialBots` in `src/scripts/seedOxyApplicationsSpecs.ts`; Gemies' Alia).
 *
 * For each declared bot this:
 *
 *   - mints a `bot` account under its owner account (the bot's own
 *     `ownerAccountUsername`, else its application's; Alia sits under Gemies'
 *     project account, Oxana under the platform owner `oxy`), born with the declared name, bio, colour and
 *     character, through `AccountService.createChildAccount` with `officialBot`:
 *     the one path that admits a bot handle without the `bot` suffix, or a
 *     reserved one, and only one the registry declares;
 *   - or adopts the bot already there (writing nothing: its look may have been
 *     edited since);
 *   - or REFUSES, aborting the run, when the handle is held by anything else.
 *
 * The owner account becomes the bot's `owner` member, so the owning
 * organization's owners and admins hold it through the tree (ADR 0056), as they
 * hold every account below it.
 *
 * Safety:
 *   - No deletes, renames or re-parents. Re-running writes nothing once seeded.
 *   - DRY_RUN=1|true computes and reports the same plan and writes nothing.
 *   - ONLY_OFFICIAL_BOTS is REQUIRED: a run mints only the bots somebody named.
 *
 * Run (inside the oxy-api image, working dir /app; `seed-official-bots.yml`):
 *   ONLY_OFFICIAL_BOTS='alia,oxana' DRY_RUN=1 bun run packages/api/scripts/seed-official-bots.ts
 *
 * Prints `OXY_OFFICIAL_BOT_MAPPING_JSON=[{ username, application, accountId, created }]`:
 * the account ids the applications record (Gemies' migrations for Alia's and Oxana's rows).
 */

import { sql } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../src/config/postgres';
import { users } from '../src/db/schema/users';
import {
  computeOfficialBotPlan,
  officialBotEntries,
  officialBotOwnerUsername,
  type OfficialBotEntry,
  type OfficialBotObservation,
} from '../src/scripts/officialBotSpecs';
import { selectSeedEntries } from '../src/scripts/seedEntrySelection';
import { accountService } from '../src/services/account.service';
import { logger } from '../src/utils/logger';

const DRY_RUN_PLACEHOLDER_ID = '(dry-run-not-minted)';

async function accountIdOfUsername(username: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(btrim(${users.username})) = lower(btrim(${username}))`)
    .limit(1);
  return row?.id ?? null;
}

async function observe(entry: OfficialBotEntry): Promise<OfficialBotObservation> {
  const [holder] = await getDb()
    .select({
      id: users.id,
      kind: users.kind,
      parentAccountId: users.parentAccountId,
      accountStatus: users.accountStatus,
    })
    .from(users)
    .where(sql`lower(btrim(${users.username})) = lower(btrim(${entry.name}))`)
    .limit(1);
  return { usernameHolder: holder ?? null };
}

async function seed(entries: readonly OfficialBotEntry[]): Promise<void> {
  const dryRun = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
  if (dryRun) logger.info('DRY RUN — no writes will be performed');

  const mapping: { username: string; application: string; accountId: string; created: boolean }[] =
    [];

  for (const entry of entries) {
    const ownerUsername = officialBotOwnerUsername(entry);
    if (ownerUsername === undefined) {
      throw new Error(
        `${entry.application.name} declares the official bot "${entry.name}" but no ` +
          '`ownerAccountUsername`, on the bot or on the application: an official bot lives ' +
          'under an account the registry names.',
      );
    }
    const ownerId = await accountIdOfUsername(ownerUsername);
    if (ownerId === null) {
      throw new Error(
        `The owner account "${ownerUsername}" of the official bot "${entry.name}" does not exist.`,
      );
    }

    const plan = computeOfficialBotPlan(entry, await observe(entry), ownerId);
    logger.info('Official bot plan', {
      username: entry.name,
      application: entry.application.name,
      owner: ownerUsername,
      action: plan.kind,
    });
    if (plan.kind === 'refuse') {
      throw new Error(`Refusing to seed the official bot "${entry.name}": ${plan.reason}`);
    }

    let accountId = plan.kind === 'adopt' ? plan.accountId : DRY_RUN_PLACEHOLDER_ID;
    if (plan.kind === 'create' && !dryRun) {
      const { account } = await accountService.createChildAccount(
        ownerId,
        ownerId,
        {
          kind: 'bot',
          username: entry.bot.username,
          name: { displayName: entry.bot.displayName },
          bio: entry.bot.bio,
          color: entry.bot.color,
          character: entry.bot.character,
        },
        { officialBot: true },
      );
      accountId = account.id;
    }
    mapping.push({
      username: entry.name,
      application: entry.application.name,
      accountId,
      created: plan.kind === 'create',
    });
  }

  console.log(`OXY_OFFICIAL_BOT_MAPPING_JSON=${JSON.stringify(mapping)}`);
}

async function main(): Promise<void> {
  const raw = process.env.ONLY_OFFICIAL_BOTS;
  if (raw === undefined) {
    throw new Error('ONLY_OFFICIAL_BOTS is required: name the official bots this run may mint.');
  }
  const entries = selectSeedEntries(officialBotEntries(), raw, {
    envVar: 'ONLY_OFFICIAL_BOTS',
    singular: 'official bot',
    plural: 'official bots',
  });

  await connectPostgres();
  try {
    await seed(entries);
  } finally {
    await closePostgres();
  }
}

main().catch((error) => {
  logger.error(
    'Official bot seed failed',
    error instanceof Error ? error : new Error(String(error)),
    { component: 'seed-official-bots', method: 'main' },
  );
  process.exit(1);
});

/**
 * The palette a saved colour solves to (`color_palettes`): solved ONCE, where the colour is saved, by Bloom's own paint engine
 * (`@oxy.so/bloom-language/paint-engine`), and sent with the profile (`colorPalette`, of `users.color`) and the account (`themePalette`, of
 * the theme's preset), so an app draws the colour on its first frame with no solving of its own (Bloom's `.colorPalette`).
 *
 * - `saveColorPalettes` runs where a colour is written (a profile's colour, an account's theme, a new account's colour).
 * - `colorPalettesOf` reads them for a response. A colour with no row of the running engine (saved before this table, or before an
 *   engine bump) is solved there and kept, so a response never goes without one; the backfill (`scripts/backfill-color-palettes.ts`)
 *   solves the colours already saved ahead of that.
 */
import { colorPalette, PALETTE_ENGINE, recipeOfColor } from '@oxy.so/bloom-language/paint-engine';
import { and, eq, inArray, sql } from '@oxy.so/db/drizzle';
import { getDb } from '../config/postgres';
import { colorPalettes } from '../db/schema/colorPalettes';
import { logger } from '../utils/logger';

type Palette = Record<string, unknown>;

/** A saved colour as it is keyed: trimmed and lower-cased. */
export const colorKey = (color: string): string => color.trim().toLowerCase();

const keysOf = (colors: readonly (string | null | undefined)[]): string[] => [
  ...new Set(
    colors.filter((c): c is string => typeof c === 'string' && c.trim() !== '').map(colorKey),
  ),
];

/** Solves each colour that has no palette of the running engine yet and keeps it; returns the palettes it solved, by colour. */
async function solveMissing(keys: readonly string[]): Promise<Map<string, Palette>> {
  const solved = new Map<string, Palette>();
  for (const key of keys) {
    const palette = colorPalette(key);
    if (palette) solved.set(key, palette as unknown as Palette);
  }
  if (solved.size === 0) return solved;
  await getDb()
    .insert(colorPalettes)
    .values([...solved].map(([color, palette]) => ({ color, engine: PALETTE_ENGINE, palette })))
    .onConflictDoNothing();
  return solved;
}

/**
 * The palettes read in this process, by colour: a colour's palette under one engine never changes, so once read it is never read again
 * (a profile's response then costs no statement for it). Bounded: the oldest is dropped past `HELD_LIMIT`.
 */
const held = new Map<string, Palette>();
const HELD_LIMIT = 5_000;
/** The colours one read asks for at most. */
const READ_BATCH = 1_000;

/** The palettes of the running engine kept for these colours, by colour. */
async function keptPalettes(keys: readonly string[]): Promise<Map<string, Palette>> {
  const found = new Map<string, Palette>();
  for (const key of keys) {
    const palette = held.get(key);
    if (palette) found.set(key, palette);
  }
  const unread = keys.filter((key) => !found.has(key));
  // In batches: a statement takes at most 65,534 parameters, and the backfill asks for every saved colour at once (a dry run
  // failed with a RangeError).
  for (let at = 0; at < unread.length; at += READ_BATCH) {
    const rows = await getDb()
      .select({ color: colorPalettes.color, palette: colorPalettes.palette })
      .from(colorPalettes)
      .where(
        and(
          eq(colorPalettes.engine, PALETTE_ENGINE),
          inArray(colorPalettes.color, unread.slice(at, at + READ_BATCH)),
        ),
      );
    for (const row of rows) {
      found.set(row.color, row.palette);
      held.set(row.color, row.palette);
      if (held.size > HELD_LIMIT) held.delete(held.keys().next().value as string);
    }
  }
  return found;
}

/** Where a colour is written: its palette is solved now, once, unless it is kept already. A failure never fails the write. */
export async function saveColorPalettes(
  colors: readonly (string | null | undefined)[],
): Promise<void> {
  try {
    const keys = keysOf(colors);
    const kept = await keptPalettes(keys);
    await solveMissing(keys.filter((key) => !kept.has(key)));
  } catch (error) {
    logger.warn('Saving a colour palette failed; it is solved when it is next read', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** The palettes of these colours, by colour (kept, or solved now and kept): what a response sends. */
export async function colorPalettesOf(
  colors: readonly (string | null | undefined)[],
): Promise<Map<string, Palette>> {
  const keys = keysOf(colors);
  try {
    const kept = await keptPalettes(keys);
    const missing = keys.filter((key) => !kept.has(key));
    if (missing.length === 0) return kept;
    // Read back as kept: a response always sends the stored form (`jsonb` orders an object's keys), so a palette's bytes are the same
    // the first time it is sent as every time after.
    await solveMissing(missing);
    return await keptPalettes(keys);
  } catch (error) {
    logger.warn('Reading colour palettes failed; the app solves the colour itself', {
      error: error instanceof Error ? error.message : String(error),
    });
    return new Map();
  }
}

/**
 * A profile or an account response with the palettes of its colours: `colorPalette` (its `color`) and, for the account itself,
 * `themePalette` (its theme's preset). A colour that is no palette (none) adds nothing.
 */
export async function withColorPalettes<T extends Record<string, unknown>>(
  response: T,
  options: { theme?: boolean } = {},
): Promise<T & { colorPalette?: Palette; themePalette?: Palette }> {
  const color = typeof response.color === 'string' ? response.color : undefined;
  const theme = options.theme
    ? (response.themePreference as { colorPreset?: unknown } | undefined)
    : undefined;
  const preset = typeof theme?.colorPreset === 'string' ? theme.colorPreset : undefined;
  const palettes = await colorPalettesOf([color, preset]);
  const colorPaletteValue = color ? palettes.get(colorKey(color)) : undefined;
  const themePaletteValue = preset ? palettes.get(colorKey(preset)) : undefined;
  return {
    ...response,
    ...(colorPaletteValue ? { colorPalette: colorPaletteValue } : {}),
    ...(themePaletteValue ? { themePalette: themePaletteValue } : {}),
  };
}

export interface ColorPaletteBackfillResult {
  /** The distinct colours saved (profiles' colours and themes' presets). */
  colors: number;
  /** Those with a palette of the running engine already. */
  kept: number;
  /** Those solved (in a dry run: that would be solved). */
  solved: number;
  /** Saved colours that are no palette (neither a preset nor a hex colour). */
  unsolvable: number;
}

/** Every colour saved so far, solved and kept unless it is already (`dryRun` counts, writes nothing). */
export async function backfillColorPalettes(
  options: { dryRun?: boolean; onStep?: (step: string) => void } = {},
): Promise<ColorPaletteBackfillResult> {
  const step = options.onStep ?? (() => {});
  step('reading the saved colours');
  // Every saved colour, once: a read of the whole `users` table, which the pool's statement timeout (meant for a request) is too
  // short for, so this one read is given its own, in a transaction of its own.
  const rows = await getDb().transaction(async (tx) => {
    await tx.execute(sql`set local statement_timeout = '600s'`);
    return tx.execute<{ color: string }>(
      sql`select distinct lower(trim(color)) as color from users where color is not null
        union select distinct lower(trim(theme_preference_color_preset)) from users where theme_preference_color_preset is not null`,
    );
  });
  const keys = [...new Set(rows.map((row) => row.color))].filter((color) => color !== '');
  step(`colours=${keys.length}`);
  const kept = await keptPalettes(keys);
  step(`kept=${kept.size}`);
  const missing = keys.filter((key) => !kept.has(key));
  const solvable = missing.filter((key) => recipeOfColor(key) !== undefined);
  step(`missing=${missing.length} solvable=${solvable.length}`);
  if (!options.dryRun) {
    for (let at = 0; at < solvable.length; at += 200) {
      await solveMissing(solvable.slice(at, at + 200));
      step(`solved=${Math.min(at + 200, solvable.length)}`);
    }
  }
  return {
    colors: keys.length,
    kept: kept.size,
    solved: solvable.length,
    unsolvable: missing.length - solvable.length,
  };
}

/**
 * `color_palettes` — the palette each colour a person saves solves to: a profile's `users.color` (a preset's name or a hex colour) and an
 * account's theme (`users.theme_preference_color_preset`). Solved ONCE, where the colour is saved, by Bloom's own paint engine
 * (`@oxy.so/bloom-language/paint-engine`'s `colorPalette`), and sent with the profile and the account
 * (`colorPalette`, `themePalette`), so an app draws the colour on its first frame with no solving of its own (Bloom's `.colorPalette`).
 *
 * A palette depends on its colour alone, so it is kept once per colour, never per person: `users` is not touched. `engine` is the engine
 * that solved it (`PALETTE_ENGINE`); a new engine solves each colour again (a new row), and an app draws no palette of an engine it does
 * not run. `palette` is the engine's wire format: its recipe and each scheme's scope variables and theme colours.
 */

import { sql } from '@oxy.so/db/drizzle';
import { check, jsonb, pgTable, primaryKey, text } from '@oxy.so/db/drizzle/pg-core';
import { timestamptz } from '@oxy.so/db';

export const colorPalettes = pgTable(
  'color_palettes',
  {
    /** The colour as it is saved (`users.color`, a theme's preset), trimmed and lower-cased. */
    color: text().notNull(),
    /** The engine that solved it (`PALETTE_ENGINE`). */
    engine: text().notNull(),
    palette: jsonb().$type<Record<string, unknown>>().notNull(),
    /** When the colour was first solved by this engine. */
    createdAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'color_palettes_pkey', columns: [t.color, t.engine] }),
    check('color_palettes_palette_check', sql`jsonb_typeof(${t.palette}) = 'object'`),
  ],
);

/**
 * A colour a person saves is solved once, where it is saved, into `color_palettes`, and sent with the profile and the account
 * (`colorPalette`, `themePalette`); a colour with no palette of the running engine is solved when it is read; the backfill counts first.
 */
import { colorPalette, PALETTE_ENGINE } from '@oxy.so/bloom-language/paint-engine';
import { and, eq, inArray } from '@oxy.so/db/drizzle';
import { closePostgres, connectPostgres, getDb } from '../../config/postgres';
import { colorPalettes } from '../../db/schema/colorPalettes';
import {
  backfillColorPalettes,
  colorPalettesOf,
  saveColorPalettes,
  withColorPalettes,
} from '../colorPalettes.service';

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

const kept = async (colors: string[]) =>
  getDb()
    .select()
    .from(colorPalettes)
    .where(and(eq(colorPalettes.engine, PALETTE_ENGINE), inArray(colorPalettes.color, colors)));

describe('color palettes', () => {
  it('solves a saved colour once, with the engine apps draw it with', async () => {
    await saveColorPalettes(['#3A7BD5', 'plum', null, 'not-a-colour']);
    const rows = await kept(['#3a7bd5', 'plum', 'not-a-colour']);
    expect(rows.map((row) => row.color).sort()).toEqual(['#3a7bd5', 'plum']);
    const seed = rows.find((row) => row.color === '#3a7bd5');
    expect(seed?.palette).toEqual(JSON.parse(JSON.stringify(colorPalette('#3a7bd5'))));
    // Saved again: kept, not solved twice.
    await saveColorPalettes(['#3a7bd5']);
    expect(await kept(['#3a7bd5'])).toHaveLength(1);
  });

  it('solves a colour read before it was saved, and keeps it', async () => {
    const palettes = await colorPalettesOf(['#00AA88']);
    expect(palettes.get('#00aa88')).toEqual(JSON.parse(JSON.stringify(colorPalette('#00aa88'))));
    expect(await kept(['#00aa88'])).toHaveLength(1);
  });

  it('sends the profile’s palette, and the account’s theme palette with the account only', async () => {
    const profile = await withColorPalettes({
      id: 'u1',
      color: 'mint',
      themePreference: { mode: 'dark', colorPreset: 'navy' },
    });
    expect(profile.colorPalette).toMatchObject({
      engine: PALETTE_ENGINE,
      recipe: { preset: 'mint' },
    });
    expect(profile.themePalette).toBeUndefined();
    const account = await withColorPalettes(
      { id: 'u1', color: 'mint', themePreference: { mode: 'dark', colorPreset: 'navy' } },
      { theme: true },
    );
    expect(account.themePalette).toMatchObject({ recipe: { preset: 'navy' } });
    expect(await withColorPalettes({ id: 'u2', color: null })).not.toHaveProperty('colorPalette');
  });

  it('counts in a dry run and writes nothing; then solves what was missing', async () => {
    const before = (await getDb().select().from(colorPalettes)).length;
    const dry = await backfillColorPalettes({ dryRun: true });
    expect(dry.colors).toBeGreaterThanOrEqual(dry.kept);
    expect((await getDb().select().from(colorPalettes)).length).toBe(before);
    const done = await backfillColorPalettes();
    expect(done.solved).toBe(dry.solved);
    const again = await backfillColorPalettes({ dryRun: true });
    expect(again.solved).toBe(0);
  });
});

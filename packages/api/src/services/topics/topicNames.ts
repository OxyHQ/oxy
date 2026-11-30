import { createHash } from 'node:crypto';

/**
 * The URL handle of a normalized name: accents folded away (`sánchez` → `sanchez`,
 * not `snchez`), everything that is not a letter or digit collapsed to one `-`.
 *
 * A name with no ASCII letter or digit at all (`東京`, an emoji) would slug to the
 * empty string, and the empty string is a single value for the `slug` unique, so
 * every such topic after the first would collide. It gets a stable `t-<hash>` of
 * the name instead: the same name always yields the same handle.
 */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (slug) return slug;
  return `t-${createHash('sha1').update(name.normalize('NFC')).digest('hex').slice(0, 12)}`;
}

/** The stored form of a name: trimmed, lower-cased, one space between words. */
export function normalizeName(name: string): string {
  return name.normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ');
}

/**
 * The places an account saved on its profile, as one line: EVERY one, in the
 * order the editor lists them. The editor keeps an ordered list and marks none
 * as the main one, so showing only the first hides what the person just saved.
 * A middle dot joins them because a place's own name has commas.
 *
 * `locations` is reachable only through the User index signature (`unknown`),
 * and only on the owner's own record, so each entry is narrowed here.
 */
export function savedPlacesLabel(
  user: { readonly [field: string]: unknown } | null | undefined,
): string | undefined {
  const entries: unknown[] = Array.isArray(user?.locations) ? user.locations : [];
  const names = entries.flatMap((entry) => {
    const name =
      entry && typeof entry === 'object' && 'name' in entry && typeof entry.name === 'string'
        ? entry.name.trim()
        : '';
    return name ? [name] : [];
  });
  return [...new Set(names)].join(' · ') || undefined;
}

/**
 * Whether a free text names one account. Aid texts are shown to a jury that
 * must not learn whose case it reads (ADR 0071), so they are refused where
 * they are written.
 *
 * The handle and the full name match in any case. A first or last name alone
 * matches only as it is written on the account, so a person called Will does
 * not make "you will" a name.
 */
export interface NamedAccount {
  readonly username: string | null;
  readonly nameFirst: string | null;
  readonly nameLast: string | null;
  readonly nameDisplay: string | null;
}

const MINIMUM_NAME_LENGTH = 3;

function fold(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '');
}

function containsWord(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'u').test(text);
}

export function namesPerson(text: string, account: NamedAccount): boolean {
  const folded = fold(text);
  const full = [account.nameFirst, account.nameLast].filter(Boolean).join(' ');
  const anyCase = [account.username, account.nameDisplay, full];
  const asWritten = [account.nameFirst, account.nameLast];
  const usable = (name: string | null): name is string =>
    typeof name === 'string' && name.trim().length >= MINIMUM_NAME_LENGTH;
  return (
    anyCase
      .filter(usable)
      .some((name) => containsWord(folded.toLowerCase(), fold(name.trim()).toLowerCase())) ||
    asWritten.filter(usable).some((name) => containsWord(folded, fold(name.trim())))
  );
}

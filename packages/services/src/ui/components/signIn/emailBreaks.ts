/**
 * Where an email address inside a sentence may wrap.
 *
 * An address is one word to a line breaker, so one wider than the line was cut
 * wherever it ran out ("mail.example.co" / "m."). Here it may wrap after its `@`,
 * which keeps the mailbox and the domain whole.
 */

import { Fragment, createElement, type ReactNode } from 'react';
import { Platform } from 'react-native';

/** An address up to its `@`; split on it, every second piece is one. */
const MAILBOX = /([^\s@]+@)(?=[^\s@])/;

/**
 * A break opportunity with no width. On the web it is the element made for it,
 * so the text read, selected and copied is the address itself.
 */
const breakHere = (key: number): ReactNode =>
  Platform.OS === 'web' ? createElement('wbr', { key }) : '\u200b';

/** `text` with its email addresses free to wrap after their `@`. */
export function withEmailBreaks(text: string): ReactNode {
  const pieces = text.split(MAILBOX);
  if (pieces.length === 1) return text;
  return createElement(
    Fragment,
    null,
    ...pieces.flatMap((piece, index) => (index % 2 === 1 ? [piece, breakHere(index)] : [piece])),
  );
}

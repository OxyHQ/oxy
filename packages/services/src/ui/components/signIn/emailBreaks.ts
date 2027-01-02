/**
 * Where an email address inside a sentence may wrap.
 *
 * An address is one word to a line breaker, so one wider than the line was cut
 * wherever it ran out ("mail.example.co" / "m."). Here it may wrap after its `@`,
 * which keeps the mailbox and the domain whole.
 */

import { Fragment, createElement, type ReactNode } from 'react';
import { Platform } from 'react-native';

/**
 * A break opportunity with no width. On the web it is the element made for it,
 * so the text read, selected and copied is the address itself.
 */
const breakHere = (key: number): ReactNode =>
  Platform.OS === 'web' ? createElement('wbr', { key }) : '\u200b';

/** `text` with its email addresses free to wrap after their `@`. */
export function withEmailBreaks(text: string): ReactNode {
  const [start = '', ...rest] = text.split('@');
  const pieces: ReactNode[] = [];
  let piece = start;
  for (const after of rest) {
    // An address has something on both sides of its `@`.
    const inAddress = /\S$/.test(piece) && /^\S/.test(after);
    piece += '@';
    if (inAddress) {
      pieces.push(piece, breakHere(pieces.length));
      piece = '';
    }
    piece += after;
  }
  return pieces.length === 0 ? text : createElement(Fragment, null, ...pieces, piece);
}

import { render } from '@testing-library/react';
import { withEmailBreaks } from '../../../src/ui/components/signIn/emailBreaks';

it('lets an address wrap after its @ only, and keeps its text as it is', () => {
  const sentence = 'We sent a code to ada.b@mail.example.com.';
  const { container } = render(<p>{withEmailBreaks(sentence)}</p>);
  expect(container.textContent).toBe(sentence);
  expect(container.innerHTML).toBe('<p>We sent a code to ada.b@<wbr>mail.example.com.</p>');
});

it('leaves a handle and plain text alone', () => {
  expect(withEmailBreaks('@ada and everything in it')).toBe('@ada and everything in it');
  expect(withEmailBreaks('Choose your username.')).toBe('Choose your username.');
});

it('takes a long text without an address in its stride', () => {
  const long = '!'.repeat(500_000);
  expect(withEmailBreaks(long)).toBe(long);
});

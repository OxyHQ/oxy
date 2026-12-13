import {
  DEVICE_USER_CODE_ALPHABET,
  DEVICE_USER_CODE_LENGTH,
  formatDeviceUserCode,
  formatDeviceUserCodeInput,
  isDeviceUserCode,
  normalizeDeviceUserCode,
} from '../client/deviceUserCode';
import * as root from '../index';
import * as client from '../client/index';

describe('device user code', () => {
  it('draws from consonants and digits only: no vowels, no 0, O, 1 or I', () => {
    expect(DEVICE_USER_CODE_ALPHABET).toHaveLength(28);
    expect(new Set(DEVICE_USER_CODE_ALPHABET).size).toBe(DEVICE_USER_CODE_ALPHABET.length);
    for (const forbidden of ['A', 'E', 'I', 'O', 'U', 'Y', '0', '1']) {
      expect(DEVICE_USER_CODE_ALPHABET).not.toContain(forbidden);
    }
    expect(DEVICE_USER_CODE_ALPHABET).toMatch(/^[B-Z2-9]+$/);
    expect(DEVICE_USER_CODE_LENGTH).toBe(8);
  });

  it('normalizes case, spaces and hyphens to the canonical eight characters', () => {
    for (const typed of [
      'BCDF-2345',
      'bcdf-2345',
      'bcdf2345',
      ' bcdf 2345 ',
      'Bc Df-23 45',
      'BCDF–2345',
    ]) {
      expect(normalizeDeviceUserCode(typed)).toBe('BCDF2345');
      expect(isDeviceUserCode(typed)).toBe(true);
    }
  });

  it('refuses a wrong length or a character outside the alphabet', () => {
    for (const typed of [
      '',
      'BCDF-234',
      'BCDF-23456',
      'BCDF-234O',
      'ABCD-2345',
      'BCDF-2341',
      'BCDF_2345',
      '0123456789abcdef0123456789abcdef',
    ]) {
      expect(normalizeDeviceUserCode(typed)).toBeNull();
      expect(isDeviceUserCode(typed)).toBe(false);
    }
  });

  it('shows a code as XXXX-XXXX and leaves a non-code as typed', () => {
    expect(formatDeviceUserCode('BCDF2345')).toBe('BCDF-2345');
    expect(formatDeviceUserCode('bcdf 2345')).toBe('BCDF-2345');
    expect(formatDeviceUserCode('not a code')).toBe('not a code');
  });

  it('formats a field as the person types', () => {
    expect(formatDeviceUserCodeInput('')).toBe('');
    expect(formatDeviceUserCodeInput('bc')).toBe('BC');
    expect(formatDeviceUserCodeInput('bcdf')).toBe('BCDF');
    expect(formatDeviceUserCodeInput('bcdf2')).toBe('BCDF-2');
    expect(formatDeviceUserCodeInput('bcdf 2345')).toBe('BCDF-2345');
    expect(formatDeviceUserCodeInput('BCDF-2345-XYZ')).toBe('BCDF-2345');
    // A character the alphabet lacks stays visible, and the value is no code.
    expect(formatDeviceUserCodeInput('bcd0')).toBe('BCD0');
    expect(isDeviceUserCode(formatDeviceUserCodeInput('bcd02345'))).toBe(false);
  });

  it('is exported from the root and the client entry', () => {
    expect(root.normalizeDeviceUserCode).toBe(normalizeDeviceUserCode);
    expect(client.normalizeDeviceUserCode).toBe(normalizeDeviceUserCode);
    expect(client.formatDeviceUserCodeInput).toBe(formatDeviceUserCodeInput);
  });
});

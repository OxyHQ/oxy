import {
  DEVICE_USER_CODE_ALPHABET,
  DEVICE_USER_CODE_LENGTH,
  normalizeDeviceUserCode,
} from '@oxy.so/contracts';
import { generateDeviceUserCode, resolveDeviceUserCode } from '../deviceUserCode.service';

describe('generateDeviceUserCode', () => {
  it('draws eight characters of the unambiguous alphabet, in canonical form', () => {
    for (let draw = 0; draw < 500; draw += 1) {
      const code = generateDeviceUserCode();
      expect(code).toHaveLength(DEVICE_USER_CODE_LENGTH);
      for (const char of code) expect(DEVICE_USER_CODE_ALPHABET).toContain(char);
      expect(normalizeDeviceUserCode(code)).toBe(code);
    }
  });

  it('reaches every symbol of the alphabet and never repeats in a small sample', () => {
    const seen = new Set<string>();
    const codes = new Set<string>();
    for (let draw = 0; draw < 1000; draw += 1) {
      const code = generateDeviceUserCode();
      codes.add(code);
      for (const char of code) seen.add(char);
    }
    expect(seen.size).toBe(DEVICE_USER_CODE_ALPHABET.length);
    expect(codes.size).toBe(1000);
  });
});

describe('resolveDeviceUserCode', () => {
  it('answers nothing for a value that is not a code, without asking the database', async () => {
    expect(await resolveDeviceUserCode('0123456789abcdef0123456789abcdef')).toBeNull();
    expect(await resolveDeviceUserCode('ABCD-EFGH')).toBeNull();
    expect(await resolveDeviceUserCode('')).toBeNull();
  });
});

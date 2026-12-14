import { renderHook } from '@testing-library/react';
import { USERNAME_LOWERCASE_MESSAGE } from '@oxy.so/contracts/client';
import { useUsernameValidation } from '@/hooks/auth/useUsernameValidation';

/**
 * Every username is lowercase and a capital is refused, never folded (ADR 0074): the
 * create-identity screen keeps what was typed and says why it is not accepted, before
 * the server is asked anything.
 */
describe('useUsernameValidation', () => {
  it('refuses a capital letter with the lowercase message, and does not ask the server', () => {
    const checkUsername = jest.fn();
    const oxyServices = { auth: { checkUsername } } as never;

    const { result } = renderHook(() => useUsernameValidation('Alice', oxyServices));

    expect(result.current.isValid).toBe(false);
    expect(result.current.isAvailable).toBe(false);
    expect(result.current.error).toBe(USERNAME_LOWERCASE_MESSAGE);
    expect(checkUsername).not.toHaveBeenCalled();
  });

  it('accepts a lowercase name as well formed', () => {
    const { result } = renderHook(() => useUsernameValidation('alice', null));

    expect(result.current.isValid).toBe(true);
    expect(result.current.error).toBeNull();
  });
});

import { useState, useEffect, useCallback } from 'react';
import type { OxyServices } from '@oxy.so/core';
import { USERNAME_MIN_LENGTH, usernameFormatCheck } from '@oxy.so/contracts/client';
import { USERNAME_DEBOUNCE_MS } from '@/constants/auth';
import { isNetworkOrTimeoutError, extractAuthErrorMessage } from '@/utils/auth/errorUtils';
import type { UsernameValidationResult } from '@/types/auth';

// The shape is checked here — lowercase only, a capital is refused and never folded
// (ADR 0074) — and the rule that failed is the message shown. Whether a well-formed
// name is reserved or taken is the server's answer, which the availability check below
// surfaces as the error.
const isValidUsername = (username: string): boolean => usernameFormatCheck(username, []).ok;

/**
 * Hook for username validation with debouncing and availability checking
 *
 * @param username - The username to validate
 * @param oxyServices - OxyServices instance for API calls
 * @returns Username validation state and result
 */
export function useUsernameValidation(
  username: string,
  oxyServices: OxyServices | null,
): UsernameValidationResult {
  const [isAvailable, setIsAvailable] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);

  useEffect(() => {
    // Reset state if username is too short
    if (!username || username.length < USERNAME_MIN_LENGTH) {
      setIsAvailable(null);
      setError(null);
      setIsChecking(false);
      return;
    }

    // Validate format
    const format = usernameFormatCheck(username, []);
    if (!format.ok) {
      setError(format.issue.message);
      setIsAvailable(false);
      setIsChecking(false);
      return;
    }

    setError(null);

    // Debounce API check
    const timer = setTimeout(async () => {
      if (!oxyServices) {
        return;
      }

      setIsChecking(true);
      try {
        const result = await oxyServices.auth.checkUsername(username);
        setIsAvailable(result.available);
        if (!result.available) {
          setError(result.message || 'Username is already taken');
        }
      } catch (err: unknown) {
        // Handle timeout and network errors gracefully
        if (isNetworkOrTimeoutError(err)) {
          // Allow proceeding if offline/network issue
          setIsAvailable(true);
        } else {
          setIsAvailable(false);
          setError(extractAuthErrorMessage(err, 'Failed to check username availability'));
        }
      } finally {
        setIsChecking(false);
      }
    }, USERNAME_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [username, oxyServices]);

  return {
    isValid: isValidUsername(username),
    isAvailable,
    error,
    isChecking,
  };
}

import { useCallback, useEffect, useRef } from 'react';
import type { AvatarCropResult } from '../screens/AvatarCropScreen';
import type { AvatarRemovalResult } from '../screens/ChangeAvatarScreen';
import type { SaveAvatarChoice } from './useAvatarPicker';

/**
 * Ends the `ChangeAvatar` flow from one of its screens: saves the choice, and
 * only then closes the flow with it. A choice that was not saved leaves the
 * screen open.
 *
 * Someone who left the screen meanwhile has already ended it (or the flow), so
 * nothing is closed for them: by then the close would reach what is open now.
 */
export function useSaveAvatarChoice(
  onSave: SaveAvatarChoice | undefined,
  dismiss: ((result?: unknown) => void) | undefined,
): (choice: AvatarCropResult | AvatarRemovalResult) => Promise<void> {
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  return useCallback(
    async (choice) => {
      if (onSave && !(await onSave(choice))) return;
      if (open.current) dismiss?.(choice);
    },
    [onSave, dismiss],
  );
}

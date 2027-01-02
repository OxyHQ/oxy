/**
 * Avatar Picker Hook
 *
 * The ONE write path for a user's profile picture. It owns no UI: the whole
 * choose-and-crop experience is a single surface. {@link changeAvatar} is
 * account-agnostic and also serves a managed account's picture
 * (`AccountSettings`), so there is one picker, one cropper and one upload for
 * every account an app can edit.
 *
 * Flow:
 *   1. `openWithinOrPresent('ChangeAvatar')` opens the source list (device gallery,
 *      camera, existing Oxy files, remove) — MORPHING into the caller's surface
 *      when one is open, else presenting cold. Whichever source the user picks, it
 *      navigates WITHIN to the crop editor — so there is exactly one cropper and
 *      one entry into it.
 *   2. Confirming a crop, or the removal, hands the choice to `onSave` while its
 *      screen stays open and busy: a crop is uploaded as a NEW file via
 *      `oxyServices.assets.upload`, then the account is written.
 *   3. The surface closes once the account has the picture, never before it: a
 *      closed surface used to read as saved while the upload was still running,
 *      and a reload then lost the picture. A failure leaves it open, to retry.
 *
 * `expo-image-manipulator` is required for the crop step and `expo-image-picker`
 * for the device/camera sources (both declared as optional peers in the
 * consuming app) — see AvatarCropScreen / ChangeAvatarScreen.
 */

import { useCallback } from 'react';
import type { OxyServices } from '@oxy.so/core';
import { translate, updateAvatarVisibility } from '@oxy.so/core';
import { toast } from '@oxy.so/bloom/toast';
import { updateProfile } from '../data/account';
import { openWithinOrPresent } from '../navigation/surfaces';
import type { AvatarCropResult } from '../screens/AvatarCropScreen';
import type { AvatarRemovalResult } from '../screens/ChangeAvatarScreen';

interface UseAvatarPickerOptions {
  oxyServices: OxyServices;
  currentLanguage: string | null | undefined;
  activeSessionId: string | null;
}

/** Upload result shape returned by oxyServices.assets.upload (single-file path). */
interface AssetUploadResult {
  file?: { id?: string };
  files?: Array<{ id?: string }>;
  id?: string;
}

function extractUploadedFileId(result: AssetUploadResult | undefined): string | undefined {
  if (!result) return undefined;
  if (typeof result.id === 'string') return result.id;
  if (result.file?.id) return result.file.id;
  const first = result.files?.[0];
  if (first?.id) return first.id;
  return undefined;
}

/**
 * Whose picture the picker is changing, when it is not the signed-in user's —
 * the source list previews it and offers "Remove" only when there is one.
 */
export interface AvatarPickerSubject {
  avatar?: string | null;
  displayName?: string;
}

/**
 * Saves what the person chose in the `ChangeAvatar` surface. Resolves whether it
 * was saved; it never rejects, and tells the person itself when it was not. The
 * screen that called it stays open and busy until then.
 */
export type SaveAvatarChoice = (choice: AvatarCropResult | AvatarRemovalResult) => Promise<boolean>;

export interface ChangeAvatarOptions {
  /** Whose picture it is, when not the signed-in user's. */
  subject?: AvatarPickerSubject;
  /** Makes the uploaded file the account's picture; `null` removes the picture. */
  write: (fileId: string | null) => Promise<void>;
  /** The upload or the write failed; the surface stays open. */
  onError: (error: unknown) => void;
}

/** Uploads a crop as a NEW public file and answers its id. */
async function uploadAvatarFile(oxyServices: OxyServices, crop: AvatarCropResult): Promise<string> {
  const uploadResult = (await oxyServices.assets.upload(
    { uri: crop.uri, type: crop.mime, name: `avatar-${Date.now()}.jpg` },
    { visibility: 'public' },
  )) as AssetUploadResult;
  const fileId = extractUploadedFileId(uploadResult);
  if (!fileId) {
    throw new Error('Avatar upload succeeded but no file ID was returned');
  }
  await updateAvatarVisibility(fileId, oxyServices, 'changeAvatar');
  return fileId;
}

/**
 * The shared choose, crop, upload and write flow; resolves when its surface
 * closes. The caller's `write` decides whose picture the file becomes, which is
 * what lets the signed-in user's profile and a managed account share every step
 * before that.
 */
export async function changeAvatar(
  oxyServices: OxyServices,
  { subject, write, onError }: ChangeAvatarOptions,
): Promise<void> {
  const onSave: SaveAvatarChoice = async (choice) => {
    try {
      await write('removed' in choice ? null : await uploadAvatarFile(oxyServices, choice));
      return true;
    } catch (error) {
      onError(error);
      return false;
    }
  };
  // The source list + crop editor are ONE flow. When triggered from a screen
  // already inside a surface (EditProfile, ManageAccount, WelcomeNewUser,
  // AccountSettings), it MORPHS into that surface and pops back on finish;
  // triggered with no surface open it presents cold.
  await openWithinOrPresent('ChangeAvatar', { subject, onSave });
}

export function useAvatarPicker({
  oxyServices,
  currentLanguage,
  activeSessionId,
}: UseAvatarPickerOptions) {
  const openAvatarPicker = useCallback(async () => {
    const locale = currentLanguage ?? undefined;
    await changeAvatar(oxyServices, {
      write: async (fileId) => {
        // `''` clears the field on `updateMe`, so the profile falls back to the
        // user's initials. The provider calls this outside the data tree, so the
        // action acts on the active account's store.
        await updateProfile(oxyServices, activeSessionId, { avatar: fileId ?? '' });
        toast.success(
          translate(
            locale,
            fileId === null
              ? 'editProfile.toasts.avatarRemoved'
              : 'editProfile.toasts.avatarUpdated',
          ),
        );
      },
      onError: (error) => {
        const message = error instanceof Error ? error.message : undefined;
        toast.error(message || translate(locale, 'editProfile.toasts.updateAvatarFailed'));
      },
    });
  }, [activeSessionId, currentLanguage, oxyServices]);

  return { openAvatarPicker };
}

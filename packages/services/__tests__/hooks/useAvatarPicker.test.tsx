/**
 * `useAvatarPicker` — the ONE write path for a profile picture.
 *
 * The whole choose-and-crop experience is a single `ChangeAvatar` flow (opened
 * via `openWithinOrPresent`). The hook hands it `onSave`, which the surface
 * awaits before it closes: these pin what `onSave` uploads and writes, and that
 * nothing is called saved before the account has it.
 */

import { renderHook, act } from '@testing-library/react';

// Control what the SDK surface layer's openWithinOrPresent() resolves with.
const openWithinOrPresent = jest.fn<Promise<unknown>, [string, ...unknown[]]>();
jest.mock('../../src/ui/navigation/surfaces', () => ({
  openWithinOrPresent: (route: string, ...rest: unknown[]) => openWithinOrPresent(route, ...rest),
}));

// Avatar-set path (the `updateProfile` action) is asserted, not exercised for real.
const updateProfile = jest.fn().mockResolvedValue(undefined);
jest.mock('../../src/ui/data/account', () => ({
  updateProfile: (...args: unknown[]) => updateProfile(...args),
}));

// Minimal core surface used by the hook (types are erased at runtime).
const updateAvatarVisibility = jest.fn().mockResolvedValue(undefined);
jest.mock('@oxy.so/core', () => ({
  translate: (_lang: string | undefined, key: string) => key,
  updateAvatarVisibility: (...args: unknown[]) => updateAvatarVisibility(...args),
}));

import { toast } from '@oxy.so/bloom';
import { type SaveAvatarChoice, useAvatarPicker } from '../../src/ui/hooks/useAvatarPicker';

const croppedResult = {
  uri: 'file:///cropped.jpg',
  width: 512,
  height: 512,
  mime: 'image/jpeg' as const,
};

const makeOxyServices = () => ({
  assets: {
    url: jest.fn().mockResolvedValue({ url: 'https://cdn.example/pic.png' }),
    upload: jest.fn().mockResolvedValue({ id: 'uploaded-1' }),
  },
});

const renderPicker = (oxyServices: ReturnType<typeof makeOxyServices>) =>
  renderHook(() =>
    useAvatarPicker({
      // Only the two async methods are touched by the hook.
      oxyServices: oxyServices as never,
      currentLanguage: 'en-US',
      activeSessionId: 'session-1',
    }),
  );

beforeEach(() => {
  jest.clearAllMocks();
});

/** Opens the picker and answers the `onSave` the surface was given. */
const openPicker = async (oxyServices: ReturnType<typeof makeOxyServices>) => {
  openWithinOrPresent.mockResolvedValue(undefined);
  const { result } = renderPicker(oxyServices);
  await act(async () => {
    await result.current.openAvatarPicker();
  });
  const [, props] = openWithinOrPresent.mock.calls[0] as [string, { onSave: SaveAvatarChoice }];
  return props.onSave;
};

describe('useAvatarPicker', () => {
  it('opens ONE flow, and writes nothing when it is cancelled', async () => {
    const oxyServices = makeOxyServices();
    await openPicker(oxyServices);

    expect(openWithinOrPresent).toHaveBeenCalledTimes(1);
    expect(openWithinOrPresent).toHaveBeenCalledWith('ChangeAvatar', {
      subject: undefined,
      onSave: expect.any(Function),
    });
    expect(oxyServices.assets.upload).not.toHaveBeenCalled();
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it('is saved only once the upload and the profile write have both finished', async () => {
    const oxyServices = makeOxyServices();
    let uploaded: (value: { id: string }) => void = () => undefined;
    oxyServices.assets.upload.mockReturnValue(
      new Promise((resolve) => {
        uploaded = resolve;
      }),
    );
    let written: () => void = () => undefined;
    updateProfile.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        written = resolve;
      }),
    );
    const onSave = await openPicker(oxyServices);

    const settled = jest.fn();
    const saving = onSave(croppedResult).then(settled);
    await act(async () => undefined);
    expect(updateProfile).not.toHaveBeenCalled();

    await act(async () => uploaded({ id: 'uploaded-1' }));
    expect(updateAvatarVisibility).toHaveBeenCalledWith(
      'uploaded-1',
      expect.anything(),
      'changeAvatar',
    );
    expect(updateProfile).toHaveBeenCalledWith(expect.anything(), 'session-1', {
      avatar: 'uploaded-1',
    });
    expect(settled).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();

    written();
    await saving;
    expect(settled).toHaveBeenCalledWith(true);
    expect(toast.success).toHaveBeenCalledWith('editProfile.toasts.avatarUpdated');
  });

  it('clears the avatar on a removal, uploading nothing', async () => {
    const oxyServices = makeOxyServices();
    const onSave = await openPicker(oxyServices);

    expect(await onSave({ removed: true })).toBe(true);
    expect(oxyServices.assets.upload).not.toHaveBeenCalled();
    expect(updateProfile).toHaveBeenCalledWith(expect.anything(), 'session-1', { avatar: '' });
    expect(toast.success).toHaveBeenCalledWith('editProfile.toasts.avatarRemoved');
  });

  it('is not saved, and says so, when the upload returns no file id', async () => {
    const oxyServices = makeOxyServices();
    oxyServices.assets.upload.mockResolvedValue({});
    const onSave = await openPicker(oxyServices);

    expect(await onSave(croppedResult)).toBe(false);
    expect(updateProfile).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
  });

  it('is not saved, and says so, when the profile write fails', async () => {
    updateProfile.mockRejectedValueOnce(new Error('network down'));
    const onSave = await openPicker(makeOxyServices());

    expect(await onSave(croppedResult)).toBe(false);
    expect(toast.error).toHaveBeenCalledWith('network down');
    expect(toast.success).not.toHaveBeenCalled();
  });
});

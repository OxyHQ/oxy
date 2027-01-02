import { act, render } from '@testing-library/react';
import { Platform } from 'react-native';
import * as Reanimated from 'react-native-reanimated';

import AvatarCropScreen from '../../src/ui/screens/AvatarCropScreen';
import {
  type SurfaceHeaderContent,
  SurfaceHeaderContext,
} from '../../src/ui/hooks/useSurfaceHeader';

const manipulateAsync = jest.fn(async () => ({ uri: 'file:///crop.jpg', width: 512, height: 512 }));
jest.mock(
  'expo-image-manipulator',
  () => ({
    manipulateAsync: (...args: unknown[]) => manipulateAsync(...(args as [])),
    SaveFormat: { JPEG: 'jpeg' },
  }),
  { virtual: true },
);

jest.mock('react-native-gesture-handler', () => {
  const gesture = () => ({
    minDistance: jest.fn().mockReturnThis(),
    onStart: jest.fn().mockReturnThis(),
    onUpdate: jest.fn().mockReturnThis(),
    onEnd: jest.fn().mockReturnThis(),
  });
  return {
    Gesture: { Pan: gesture, Pinch: gesture, Simultaneous: jest.fn() },
    GestureDetector: () => null,
  };
});

jest.mock('../../src/ui/components/ExpoImage', () => ({ ExpoImage: () => null }));
jest.mock('../../src/ui/context/oxyRuntimeContext', () => ({
  useOxy: () => ({ oxyServices: {} }),
}));
jest.mock('../../src/ui/hooks/useI18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

it.each(['web', 'android', 'ios', 'macos'])('tracks crop and entrance styles on %s', (platform) => {
  const original = Platform.OS;
  const animated = jest.spyOn(Reanimated, 'useAnimatedStyle');
  try {
    Object.assign(Platform, { OS: platform });
    render(
      <AvatarCropScreen imageUri="file:///local-photo.jpg" sourceWidth={400} sourceHeight={400} />,
    );
    const dependencies = animated.mock.calls.map(([, deps]) => deps);
    expect(dependencies.length).toBeGreaterThanOrEqual(2);
    if (platform === 'web') {
      expect(dependencies).toContainEqual([
        expect.objectContaining({ value: 0 }),
        expect.objectContaining({ value: 0 }),
        expect.objectContaining({ value: 1 }),
      ]);
      expect(dependencies).toContainEqual([expect.objectContaining({ value: expect.any(Number) })]);
    } else {
      expect(dependencies.every((deps) => deps === undefined)).toBe(true);
    }
  } finally {
    Object.assign(Platform, { OS: original });
    animated.mockRestore();
  }
});

it('keeps "Use photo" busy until the picture is saved, then closes', async () => {
  let header: SurfaceHeaderContent | null = null;
  const setContent = (content: SurfaceHeaderContent | null) => {
    header = content;
  };
  const primary = () => {
    if (!header?.primaryAction) throw new Error('no primary action');
    return header.primaryAction;
  };
  let answer: (saved: boolean) => void = () => undefined;
  const onSave = jest.fn(
    () =>
      new Promise<boolean>((resolve) => {
        answer = resolve;
      }),
  );
  const dismiss = jest.fn();
  render(
    <SurfaceHeaderContext.Provider value={{ setContent }}>
      <AvatarCropScreen
        imageUri="file:///local-photo.jpg"
        sourceWidth={400}
        sourceHeight={400}
        onSave={onSave}
        dismiss={dismiss}
      />
    </SurfaceHeaderContext.Provider>,
  );

  // Not saved: the crop stays open, ready to try again.
  await act(async () => primary().onPress());
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ uri: 'file:///crop.jpg' }));
  expect(primary().loading).toBe(true);
  await act(async () => answer(false));
  expect(primary().loading).toBe(false);
  expect(dismiss).not.toHaveBeenCalled();

  await act(async () => primary().onPress());
  expect(dismiss).not.toHaveBeenCalled();
  await act(async () => answer(true));
  expect(dismiss).toHaveBeenCalledWith(expect.objectContaining({ uri: 'file:///crop.jpg' }));
});

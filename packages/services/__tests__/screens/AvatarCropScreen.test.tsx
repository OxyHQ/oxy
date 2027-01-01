import { render } from '@testing-library/react';
import { Platform } from 'react-native';
import * as Reanimated from 'react-native-reanimated';

import AvatarCropScreen from '../../src/ui/screens/AvatarCropScreen';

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

/**
 * Android Back closes the account dialog (sign-in), like its ✕.
 *
 * What shipped: `OxyContext` presents the AccountDialog with `dismissOnBackdrop: false`, so a
 * stray tap outside cannot lose a half-done sign-in, and that same flag refused Back too: on a
 * Pixel 8a the sheet closed only from its ✕. Back is now `dismissOnBack` (Bloom's, and this
 * host's `SurfaceScreen` root-frame back), which the AccountDialog sets; a dialog that does not
 * set it keeps refusing Back exactly as before.
 */
import type React from 'react';
import { act, render } from '@testing-library/react';
import { surfaces } from '@oxy.so/bloom/surfaces';
import { presentDetached } from '../surfaces';
import {
  __invokeTopSurfaceBackForTests,
  __resetSurfaceBackBridgeForTests,
} from '../surfaceBackBridge';

// The shared Bloom stub (every `@oxy.so/bloom/*` subpath) lacks the dialog frame and header hooks the surface
// host calls; it is inert here.
jest.mock('@oxy.so/bloom/dialog', () => ({
  ...jest.requireActual('@oxy.so/bloom/dialog'),
  useDialogFrame: () => undefined,
  useDialogHeader: () => undefined,
}));

jest.mock('../routes', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    screensReady: () => true,
    loadScreens: () => Promise.resolve(),
    getScreenComponent: () => () => <Text>Sign in</Text>,
  };
});

type Render = (controls: { dismiss: jest.Mock }) => React.ReactElement;

/** Present a detached surface and mount what Bloom would mount for it. */
function presentAndMount(opts: Parameters<typeof presentDetached>[2]) {
  jest.mocked(surfaces.present).mockClear();
  const instance = presentDetached('AccountDialog', undefined, opts);
  const [renderSurface, bloomOptions] = jest.mocked(surfaces.present).mock.calls[0] as unknown as [
    Render,
    Record<string, unknown>,
  ];
  const surface = { dismiss: jest.fn() };
  const screen = render(renderSurface(surface));
  return { instance, surface, screen, bloomOptions };
}

afterEach(() => __resetSurfaceBackBridgeForTests());

it('the account dialog refuses the backdrop but closes on Android Back', () => {
  const { surface, screen, bloomOptions } = presentAndMount({
    dismissOnBackdrop: false,
    dismissOnBack: true,
  });
  expect(bloomOptions).toMatchObject({ dismissOnBackdrop: false, dismissOnBack: true });
  let handled = false;
  act(() => {
    handled = __invokeTopSurfaceBackForTests();
  });
  expect(handled).toBe(true);
  expect(surface.dismiss).toHaveBeenCalledTimes(1);
  screen.unmount();
});

it('a surface that refuses the backdrop and sets nothing for Back still refuses Back', () => {
  const { instance, surface, screen } = presentAndMount({ dismissOnBackdrop: false });
  act(() => {
    __invokeTopSurfaceBackForTests();
  });
  expect(surface.dismiss).not.toHaveBeenCalled();
  screen.unmount();
  instance.dismiss();
});

it('OxyContext presents the account dialog with Back allowed and the backdrop refused', () => {
  const source: string = jest
    .requireActual<typeof import('node:fs')>('node:fs')
    .readFileSync(require.resolve('../../context/OxyContext.tsx'), 'utf8');
  const call = source.slice(source.indexOf("presentDetached(\n        'AccountDialog'"));
  const options = call.slice(0, call.indexOf(');'));
  expect(options).toContain('dismissOnBackdrop: false');
  expect(options).toContain('dismissOnBack: true');
});

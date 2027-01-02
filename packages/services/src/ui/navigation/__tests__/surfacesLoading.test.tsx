import { surfaces } from '@oxy.so/bloom/surfaces';
import { presentDetached } from '../surfaces';

jest.mock('../../components/SurfaceScreen', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../routes', () => ({
  screensReady: () => false,
  loadScreens: () => new Promise<void>(() => {}),
}));

it('presents the account surface immediately even when its screens are not loaded', () => {
  jest.mocked(surfaces.present).mockClear();
  const instance = presentDetached('AccountDialog');
  expect(surfaces.present).toHaveBeenCalledTimes(1);
  instance.dismiss();
});

it.each([
  [{ dismissOnBackdrop: false }, false],
  [{ dismissOnBackdrop: false, dismissOnBack: true }, true],
  [{ dismissOnBackdrop: true, dismissOnBack: false }, false],
  [{}, true],
] as const)('passes the same Back policy to the SDK stack as to Bloom (%p)', (options, allowed) => {
  jest.mocked(surfaces.present).mockClear();
  const instance = presentDetached('AccountDialog', {}, options);
  const call = jest.mocked(surfaces.present).mock.calls[0];
  if (!call) throw new Error('Expected Bloom to present the account surface');
  const [render, presentation] = call;
  expect(presentation).toMatchObject(options);
  const screen = render({} as Parameters<typeof render>[0]);
  expect(screen).toMatchObject({ props: { dismissOnBack: allowed } });
  instance.dismiss();
});

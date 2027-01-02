import { render } from '@testing-library/react';
import * as Typography from '@oxy.so/bloom/typography';
import * as Logo from '../../../src/ui/components/logo/LogoIcon';
import { OxyAuthScreenHeader } from '../../../src/ui/components/signIn/OxyAuthScreen';
import { SurfaceHeaderContext } from '../../../src/ui/hooks/useSurfaceHeader';

afterEach(() => {
  jest.restoreAllMocks();
});

it.each([false, true])('keeps the Oxy identity at its full scale (in surface: %s)', (inSurface) => {
  // The host mocks discard SVG dimensions and text styles. Inspect the props
  // passed to the real components, including any overrides later in the array.
  const mark = jest.spyOn(Logo, 'LogoIcon');
  const text = jest.spyOn(Typography, 'Text');
  render(
    <SurfaceHeaderContext.Provider value={inSurface ? { setContent: jest.fn() } : null}>
      <OxyAuthScreenHeader title="Sign in" description="One Oxy account" />
    </SurfaceHeaderContext.Provider>,
  );

  const styleFor = (label: string) => {
    const props = text.mock.calls.find(([item]) => item.children === label)?.[0];
    return Object.assign({}, ...[props?.style].flat());
  };
  expect(mark.mock.calls[0]?.[0].height).toBe(56);
  expect(styleFor('Sign in')).toMatchObject({ fontSize: 48, lineHeight: 48, fontWeight: '800' });
  expect(styleFor('One Oxy account')).toMatchObject({ fontSize: 18, lineHeight: 28 });
});

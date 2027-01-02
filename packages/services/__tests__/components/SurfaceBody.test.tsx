/**
 * `SurfaceBody` — content never shows behind the surface's Back and Close: what
 * the surface has scrolled past its bar is clipped, and nothing is at rest.
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { Text } from 'react-native';
import { SurfaceBody } from '../../src/ui/components/SurfaceBody';

const scrollTo = (top: number) => {
  const scroller = screen.getByTestId('scroller');
  scroller.scrollTop = top;
  fireEvent.scroll(scroller);
};
const clip = () => screen.getByTestId('surface-body').style.clipPath;

it('clips exactly what has scrolled under the bar', () => {
  render(
    <div data-testid="scroller">
      <SurfaceBody>
        <Text>Create your account</Text>
      </SurfaceBody>
    </div>,
  );
  expect(clip()).toBe('');
  scrollTo(70);
  expect(clip()).toContain('inset(70px');
  scrollTo(0);
  expect(clip()).toBe('');
});

it("leaves a titled bar's body alone: its large title scrolls above it", () => {
  render(
    <div data-testid="scroller">
      <SurfaceBody titled>
        <Text>Code</Text>
      </SurfaceBody>
    </div>,
  );
  scrollTo(70);
  expect(clip()).toBe('');
});

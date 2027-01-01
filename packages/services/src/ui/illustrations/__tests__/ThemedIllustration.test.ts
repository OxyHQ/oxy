import { paintIllustration } from '../ThemedIllustration';
import sessions from '../sessions.svg.json';

jest.mock('react-native-svg', () => ({ SvgXml: 'SvgXml' }));
jest.mock('@oxy.so/bloom/theme', () => {
  const { dirname, join } = jest.requireActual('node:path');
  const bloom = dirname(require.resolve('@oxy.so/bloom/package.json'));
  return jest.requireActual(join(bloom, 'lib/commonjs/theme/color-utils.js'));
});

it('blends only marked fills with the active Bloom palette', () => {
  const svg =
    '<svg><path fill="#204060" data-bloom-role="surface" data-bloom-strength="50"/><path fill="#204060"/><path fill="#112233" data-bloom-role="vivid" data-bloom-strength="100"/></svg>';

  expect(
    paintIllustration(svg, {
      surface: 'rgb(224 224 224)',
      vivid: '#e0a4f5',
      secondary: '#005500',
    }),
  ).toBe(
    '<svg><path fill="rgb(128,144,160)"/><path fill="#204060"/><path fill="rgb(224,164,245)"/></svg>',
  );

  expect(
    paintIllustration(svg, {
      surface: 'rgb(32 32 32)',
      vivid: '#c970e0',
      secondary: '#00aa00',
    }),
  ).toBe(
    '<svg><path fill="rgb(32,48,64)"/><path fill="#204060"/><path fill="rgb(201,112,224)"/></svg>',
  );
});

it('retains the asset fill when Bloom supplies a color the SVG parser cannot read', () => {
  const svg =
    '<svg><path fill="#8899aa" data-bloom-role="secondary" data-bloom-strength="60"/></svg>';
  expect(paintIllustration(svg, { surface: '', vivid: '', secondary: 'transparent' })).toBe(
    '<svg><path fill="#8899aa"/></svg>',
  );
});

it('blends each compiled paint property and preserves unmarked colors and stops', () => {
  const svg =
    '<svg><defs><linearGradient id="tint"><stop stop-color="#fff" data-bloom-paints="stop-color:surface:50:#fff"/><stop stop-color="#ffffff"/></linearGradient></defs><path fill="#123" data-bloom-role="vivid" data-bloom-strength="100" stroke="#246" data-bloom-paints="fill:vivid:100:#123;stroke:secondary:50:#246"/><path fill="url(#tint)" stroke="#246"/></svg>';

  expect(paintIllustration(svg, { surface: '#111111', vivid: '#abc', secondary: '#6688aa' })).toBe(
    '<svg><defs><linearGradient id="tint"><stop stop-color="rgb(136,136,136)"/><stop stop-color="#ffffff"/></linearGradient></defs><path fill="rgb(170,187,204)" stroke="rgb(68,102,136)"/><path fill="url(#tint)" stroke="#246"/></svg>',
  );
});

it('prepares the bundled Sessions gradients as native SVG paints', () => {
  expect(sessions).toContain('data-bloom-paints="stop-color:');
  expect(sessions).not.toContain('color-mix(');
  const light = paintIllustration(sessions, {
    surface: '#eeeeee',
    vivid: '#6633cc',
    secondary: '#b82765',
  });
  const dark = paintIllustration(sessions, {
    surface: '#151515',
    vivid: '#ff8811',
    secondary: '#a76622',
  });
  expect(light).toMatch(/stop-color="rgb\(\d+,\d+,\d+\)"/);
  expect(dark).not.toBe(light);
  expect(dark).not.toContain('data-bloom-paints=');
});

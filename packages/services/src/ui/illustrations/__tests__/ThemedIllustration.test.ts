import { paintIllustration } from '../ThemedIllustration';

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

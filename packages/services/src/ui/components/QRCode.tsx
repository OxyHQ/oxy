import { create } from 'qrcode';
import { type ReactNode, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { G, Path, Rect } from 'react-native-svg';

export interface QRCodeProps {
  /** The text the code holds. */
  value: string;
  /** Width and height, in points. */
  size?: number;
  /** The modules' colour. */
  color?: string;
  /** The plate behind them. */
  backgroundColor?: string;
  /** A small centre mark, with high error correction and a four-module quiet zone. */
  renderMark?: (size: number) => ReactNode;
}

/**
 * The QR matrix as one stroked path: a horizontal run per row of dark modules, each `cellSize` wide.
 * Unbranded codes match what react-native-qrcode-svg 6.3 drew (`genMatrix` and `transformMatrixIntoPath`, MIT), at
 * error correction level M on the same `qrcode` encoder, so a code is the same pixels. That package
 * is not imported: its logo support links `react-native-svg/css` (css-tree, css-select, entities:
 * about 200 KB of every Android bundle) whether or not a logo is drawn.
 */
export function qrCodePath(
  value: string,
  size: number,
  branded = false,
): { path: string; cellSize: number } {
  const { modules } = create(value, { errorCorrectionLevel: branded ? 'H' : 'M' });
  const count = modules.size;
  const margin = branded ? 4 : 0;
  const cellSize = size / (count + 2 * margin);
  let path = '';
  for (let i = 0; i < count; i++) {
    const y = cellSize / 2 + cellSize * (i + margin);
    let drawing = false;
    for (let j = 0; j < count; j++) {
      if (modules.get(i, j)) {
        if (!drawing) {
          path += `M${cellSize * (j + margin)} ${y} `;
          drawing = true;
        }
        if (j === count - 1) path += `L${cellSize * (j + 1 + margin)} ${y} `;
      } else if (drawing) {
        path += `L${cellSize * (j + margin)} ${y} `;
        drawing = false;
      }
    }
  }
  return { path, cellSize };
}

/** A QR code drawn with react-native-svg, on its plate. */
export function QRCode({
  value,
  size = 100,
  color = 'black',
  backgroundColor = 'white',
  renderMark,
}: QRCodeProps) {
  const branded = Boolean(renderMark);
  const { path, cellSize } = useMemo(
    () => qrCodePath(value, size, branded),
    [value, size, branded],
  );
  const code = (
    <Svg viewBox={`0 0 ${size} ${size}`} width={size} height={size}>
      <G>
        <Rect x={0} y={0} width={size} height={size} fill={backgroundColor} />
      </G>
      <G>
        <Path d={path} strokeLinecap="butt" stroke={color} strokeWidth={cellSize} />
      </G>
    </Svg>
  );
  if (!renderMark) return code;

  // Limit the obscured area even for a dense code. The mark is decorative.
  const logo = Math.min(size * 0.12, 9 * cellSize);
  return (
    <View>
      {code}
      <View
        style={[StyleSheet.absoluteFill, styles.centre]}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        aria-hidden
      >
        <View style={{ padding: logo / 9, backgroundColor, borderRadius: 4 }}>
          {renderMark(logo)}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  centre: { alignItems: 'center', justifyContent: 'center' },
});

export default QRCode;

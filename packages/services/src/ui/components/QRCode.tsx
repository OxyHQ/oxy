import { create } from 'qrcode';
import { useMemo } from 'react';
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
}

/**
 * The QR matrix as one stroked path: a horizontal run per row of dark modules, each `cellSize` wide.
 * Exactly what react-native-qrcode-svg 6.3 drew (`genMatrix` and `transformMatrixIntoPath`, MIT), at
 * error correction level M on the same `qrcode` encoder, so a code is the same pixels. That package
 * is not imported: its logo support links `react-native-svg/css` (css-tree, css-select, entities:
 * about 200 KB of every Android bundle) whether or not a logo is drawn.
 */
export function qrCodePath(value: string, size: number): { path: string; cellSize: number } {
  const { modules } = create(value, { errorCorrectionLevel: 'M' });
  const count = modules.size;
  const cellSize = size / count;
  let path = '';
  for (let i = 0; i < count; i++) {
    const y = cellSize / 2 + cellSize * i;
    let drawing = false;
    for (let j = 0; j < count; j++) {
      if (modules.get(i, j)) {
        if (!drawing) {
          path += `M${cellSize * j} ${y} `;
          drawing = true;
        }
        if (j === count - 1) path += `L${cellSize * (j + 1)} ${y} `;
      } else if (drawing) {
        path += `L${cellSize * j} ${y} `;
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
}: QRCodeProps) {
  const { path, cellSize } = useMemo(() => qrCodePath(value, size), [value, size]);
  return (
    <Svg viewBox={`0 0 ${size} ${size}`} width={size} height={size}>
      <G>
        <Rect x={0} y={0} width={size} height={size} fill={backgroundColor} />
      </G>
      <G>
        <Path d={path} strokeLinecap="butt" stroke={color} strokeWidth={cellSize} />
      </G>
    </Svg>
  );
}

export default QRCode;

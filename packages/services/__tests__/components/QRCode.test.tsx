/**
 * Services draws its QR codes itself, on the `qrcode` encoder react-native-qrcode-svg used, and
 * draws them exactly as that package did. It no longer imports the package: its logo support links
 * `react-native-svg/css` (css-tree and friends, ~200 KB of every Android bundle) even with no logo.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { create } from 'qrcode';
import { qrCodePath } from '../../src/ui/components/QRCode';

/** react-native-qrcode-svg 6.3.24 `genMatrix` + `transformMatrixIntoPath`, verbatim but for types. */
function reference(value: string, size: number) {
  const arr = Array.prototype.slice.call(
    create(value, { errorCorrectionLevel: 'M' }).modules.data,
    0,
  ) as number[];
  const sqrt = Math.sqrt(arr.length);
  const matrix = arr.reduce<number[][]>(
    (rows, key, index) =>
      (index % sqrt === 0 ? rows.push([key]) : rows[rows.length - 1].push(key)) && rows,
    [],
  );
  const cellSize = size / matrix.length;
  let path = '';
  matrix.forEach((row, i) => {
    let needDraw = false;
    row.forEach((column, j) => {
      if (column) {
        if (!needDraw) {
          path += `M${cellSize * j} ${cellSize / 2 + cellSize * i} `;
          needDraw = true;
        }
        if (needDraw && j === matrix.length - 1) {
          path += `L${cellSize * (j + 1)} ${cellSize / 2 + cellSize * i} `;
        }
      } else if (needDraw) {
        path += `L${cellSize * j} ${cellSize / 2 + cellSize * i} `;
        needDraw = false;
      }
    });
  });
  return { cellSize, path };
}

describe('QRCode', () => {
  it.each([
    ['https://auth.oxy.so/device/approve?code=ABCD-1234', 168],
    ['otpauth://totp/Oxy:nate?secret=JBSWY3DPEHPK3PXP&issuer=Oxy&algorithm=SHA1&digits=6', 200],
    ['oxycommons://link?payload=eyJ2IjoxLCJjIjoiYWJjIn0', 137],
    ['f1abc1234FAIRCOINADDRESS', 99.5],
    ['é ✓ 日本', 64],
  ])('draws %s at %p exactly as react-native-qrcode-svg did', (value, size) => {
    expect(qrCodePath(value, size)).toEqual(reference(value, size));
  });

  it('keeps four quiet modules on every edge of the high-correction branded QR', () => {
    const payload = 'https://example.invalid/approve?code=ABCD-1234';
    const { modules } = create(payload, { errorCorrectionLevel: 'H' });
    const { path, cellSize } = qrCodePath(payload, 231, true);
    expect(cellSize).toBe(231 / (modules.size + 8));
    const rows = Array.from({ length: modules.size }, () => new Uint8Array(modules.size));
    for (const run of path.matchAll(/M([\d.]+) ([\d.]+) L([\d.]+) ([\d.]+)/g)) {
      const row = Math.round(Number(run[2]) / cellSize - 4.5);
      const start = Math.round(Number(run[1]) / cellSize - 4);
      const end = Math.round(Number(run[3]) / cellSize - 4);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeLessThanOrEqual(modules.size);
      rows[row].fill(1, start, end);
    }
    expect(rows.flatMap((row) => [...row])).toEqual([...modules.data]);
  });

  it('is the only QR renderer in src: nothing imports react-native-qrcode-svg', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const file = join(dir, name);
        if (statSync(file).isDirectory()) walk(file);
        else if (
          /\.tsx?$/.test(name) &&
          /from ['"]react-native-qrcode-svg['"]/.test(readFileSync(file, 'utf8'))
        )
          offenders.push(file);
      }
    };
    walk(resolve(__dirname, '../../src'));
    expect(offenders).toEqual([]);
  });
});

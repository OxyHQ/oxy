import { parseSignatureHeader } from '../httpSignature';

/**
 * Parsing the `Signature` header takes time linear in its length, and reads every
 * header as an unanchored `name="value"` scan does.
 */

/** The parameters as an unanchored scan reads them. */
function reference(header: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const match of header.matchAll(/(\w+)="([^"]*)"/g)) params[match[1]] = match[2];
  return params;
}

function expectSameReading(header: string): void {
  const params = reference(header);
  const parsed = parseSignatureHeader(header);
  if (!params.keyId || !params.signature) {
    expect(parsed).toBeNull();
    return;
  }
  expect(parsed).toMatchObject({
    keyId: params.keyId,
    signature: params.signature,
    algorithm: params.algorithm || 'rsa-sha256',
    headers: (params.headers || 'date').split(' '),
  });
  expect(parsed?.declaredAlgorithm).toBe(params.algorithm || undefined);
}

const KEY_ID = 'keyId="https://remote.example/users/alice#main-key"';
const SIGNATURE = 'signature="c2lnbmF0dXJl+/=="';

describe('parseSignatureHeader', () => {
  it.each([
    `${KEY_ID},algorithm="rsa-sha256",headers="(request-target) host date digest",${SIGNATURE}`,
    `${KEY_ID},algorithm="hs2019",created=1700000000,expires=1700003600,headers="(request-target) (created)",${SIGNATURE}`,
    `${KEY_ID}, headers="date", ${SIGNATURE}`,
    `Signature ${KEY_ID},${SIGNATURE}`,
    `${SIGNATURE},${KEY_ID}`,
    `${KEY_ID},keyId="https://remote.example/second",${SIGNATURE}`,
    `${KEY_ID}${SIGNATURE}`,
    `junk${KEY_ID},x-y="z",${SIGNATURE}`,
    `${KEY_ID},note="a=\\"b\\"",${SIGNATURE}`,
    `${KEY_ID},unterminated="${SIGNATURE}`,
    `${KEY_ID},=",a=b,c=="d",${SIGNATURE}`,
    'keyId="",signature=""',
    '',
  ])('reads %j as before', expectSameReading);

  it('reads arbitrary headers as before', () => {
    const pieces = [
      'keyId',
      'signature',
      'headers',
      'algorithm',
      'a',
      '_9',
      '="',
      '"',
      '=',
      ',',
      ' ',
      '(created)',
      '-',
      'é',
      'date',
      KEY_ID,
      SIGNATURE,
    ];
    // A fixed linear congruential sequence: the same headers on every run.
    let state = 1;
    const next = (bound: number): number => {
      state = (state * 48271) % 2147483647;
      return state % bound;
    };
    for (let run = 0; run < 5000; run++) {
      const header = Array.from({ length: next(24) }, () => pieces[next(pieces.length)]).join('');
      expectSameReading(header);
    }
  });

  it.each(
    [
      'a'.repeat(256 * 1024),
      `${'a'.repeat(256 * 1024)}="`,
      'a='.repeat(128 * 1024),
      `,${' '.repeat(64)}`.repeat(4 * 1024),
    ].map((filler) => [filler]),
  )('reads a large header in linear time (%#)', (filler) => {
    const started = performance.now();
    parseSignatureHeader(`${KEY_ID},${SIGNATURE},${filler}`);
    // Milliseconds when linear; the bound is wide enough for a loaded runner.
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

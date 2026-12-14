/**
 * Every screen of console.oxy.so is behind sign-in, so the whole host stays out
 * of search results: `X-Robots-Tag: noindex` from the shared Pages headers, and
 * the same in the head of the one page the export serves.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

describe('console.oxy.so stays out of search results', () => {
  it('sends noindex on every response', () => {
    expect(JSON.parse(read('oxy.pages-headers.json')).noindex).toBe(true);
  });

  it('says noindex in the page head', () => {
    expect(read('public/index.html')).toContain('<meta name="robots" content="noindex" />');
  });

  it('is not disallowed in robots.txt, which would hide the header from crawlers', () => {
    expect(read('public/robots.txt')).not.toMatch(/^Disallow:[ \t]*\S/m);
  });
});

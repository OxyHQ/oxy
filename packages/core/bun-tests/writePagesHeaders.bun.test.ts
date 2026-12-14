/**
 * `writePagesHeaders` and `immutable`: a year-long rule on content-hashed files
 * is only safe where a MISSING hashed file is a real 404. If the miss gets the
 * SPA shell (`index.html`, 200), the rule pins that HTML to the script's name in
 * the browser for a year: an old tab after a deploy, or anyone who fetched the
 * chunk before a rollback.
 *
 * Pages answers a miss with the closest `404.html`, so the script writes one in
 * each immutable directory. Workers Static Assets in single-page-application
 * mode ignore it (measured with `wrangler dev`), so the script refuses
 * `immutable` there.
 */

import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dir, '../scripts/writePagesHeaders.ts');

function app(config: object, wranglerToml?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'pages-headers-'));
  mkdirSync(join(dir, 'dist', 'assets'), { recursive: true });
  writeFileSync(join(dir, 'dist', 'index.html'), '<!doctype html><title>app</title>');
  writeFileSync(join(dir, 'dist', 'assets', 'main-AbC123.js'), 'console.log(1)');
  writeFileSync(join(dir, 'oxy.pages-headers.json'), JSON.stringify(config));
  if (wranglerToml !== undefined) writeFileSync(join(dir, 'wrangler.toml'), wranglerToml);
  return dir;
}

function run(dir: string) {
  return spawnSync(process.execPath, [SCRIPT, 'dist'], { cwd: dir, encoding: 'utf8' });
}

describe('writePagesHeaders immutable', () => {
  it('writes a 404.html in each immutable directory, beside the rule', () => {
    const dir = app({ sensitive: true, immutable: ['/assets/*', '/_expo/static/*'] });
    const result = run(dir);
    expect(result.status).toBe(0);
    for (const prefix of ['assets', '_expo/static']) {
      const notFound = join(dir, 'dist', prefix, '404.html');
      expect(existsSync(notFound)).toBe(true);
      expect(readFileSync(notFound, 'utf8')).toContain('<title>Not found</title>');
    }
    const headers = readFileSync(join(dir, 'dist', '_headers'), 'utf8');
    expect(headers).toContain('/assets/*\n  ! Cache-Control\n');
    // The hashed file itself is untouched.
    expect(readFileSync(join(dir, 'dist', 'assets', 'main-AbC123.js'), 'utf8')).toBe(
      'console.log(1)',
    );
  });

  it('keeps a 404.html the build already wrote', () => {
    const dir = app({ immutable: ['/assets/*'] });
    writeFileSync(join(dir, 'dist', 'assets', '404.html'), 'custom');
    expect(run(dir).status).toBe(0);
    expect(readFileSync(join(dir, 'dist', 'assets', '404.html'), 'utf8')).toBe('custom');
  });

  it('writes no 404.html without immutable', () => {
    const dir = app({ sensitive: true });
    expect(run(dir).status).toBe(0);
    expect(existsSync(join(dir, 'dist', 'assets', '404.html'))).toBe(false);
  });

  it('refuses a pattern a nested 404.html cannot answer for', () => {
    for (const pattern of ['/assets/*.js', '/*', 'assets/*', '/assets/']) {
      const result = run(app({ immutable: [pattern] }));
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('must be a directory');
    }
  });

  it('refuses immutable on a Workers Static Assets app in SPA mode', () => {
    const toml = '[assets]\ndirectory = "./dist"\nnot_found_handling = "single-page-application"\n';
    const result = run(app({ immutable: ['/_expo/static/*'] }, toml));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('single-page-application');
  });

  it('allows the same Worker app without immutable, and a commented-out setting', () => {
    const spa = '[assets]\nnot_found_handling = "single-page-application"\n';
    expect(run(app({}, spa)).status).toBe(0);
    const commented = '[assets]\n# not_found_handling = "single-page-application"\n';
    expect(run(app({ immutable: ['/assets/*'] }, commented)).status).toBe(0);
  });
});

describe('writePagesHeaders noindex', () => {
  it("carries the app's noindex into the deployed _headers", () => {
    const dir = app({ noindex: true });
    expect(run(dir).status).toBe(0);
    expect(readFileSync(join(dir, 'dist', '_headers'), 'utf8')).toContain(
      '  X-Robots-Tag: noindex\n',
    );
  });
});

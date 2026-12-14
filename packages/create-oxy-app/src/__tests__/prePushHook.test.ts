import { describe, expect, test } from 'bun:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderApp } from '../layers';

/**
 * Every generated app ships the pre-push hook, switched on by `bun install`: its
 * root `prepare` script points `core.hooksPath` at the committed `.githooks/`, and
 * the hook runs the app's own fast lint. A push that fails it never reaches
 * GitHub, so it takes no CI slot and expels no merge-queue entry.
 */
const base = {
  name: 'My App',
  slug: 'my-app',
  scheme: 'myapp',
  bundleId: 'com.example.myapp',
  domain: 'api.example.com',
  demo: true,
  install: false,
  git: false,
  register: false,
};

async function render(extra: { backend: boolean; deploy: boolean; language?: boolean }) {
  const targetDir = await fs.mkdtemp(path.join(os.tmpdir(), 'oxy-hook-'));
  await renderApp({ ...base, ...extra, targetDir } as Parameters<typeof renderApp>[0]);
  return targetDir;
}

describe.each([
  ['JSX app with a backend', { backend: true, deploy: true }],
  ['JSX app without a backend', { backend: false, deploy: false }],
  ['language app', { backend: false, deploy: false, language: true }],
])('%s', (_label, extra) => {
  test('ships the hook, its installer and the scripts that switch it on', async () => {
    const dir = await render(extra);
    for (const file of [
      '.githooks/pre-push',
      'scripts/pre-push.mjs',
      'scripts/install-git-hooks.mjs',
      'scripts/test-pre-push.mjs',
    ]) {
      await fs.access(path.join(dir, file));
    }
    const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    expect(pkg.scripts.prepare).toBe('node scripts/install-git-hooks.mjs || true');
    expect(pkg.scripts.verify).toBe('bun scripts/pre-push.mjs --all');
    expect(pkg.scripts['verify:fast']).toBe('bun run --cwd packages/frontend lint');
    // The standard root commands (oxy docs/engineering/standards.md); `check` never writes.
    expect(pkg.scripts.lint).toBe('bun run --cwd packages/frontend lint');
    expect(pkg.scripts.typecheck).toBe(
      extra.backend
        ? 'bun run --cwd packages/frontend typecheck && bun run --cwd packages/backend typecheck'
        : 'bun run --cwd packages/frontend typecheck',
    );
    expect(pkg.scripts.check).toBe(
      `bun run validate:agents-md && bun run lint && bun run typecheck${extra.language ? ' && bun run test' : ''}`,
    );
  });

  test('the hook is executable, or git skips it silently', async () => {
    const dir = await render(extra);
    const { mode } = await fs.stat(path.join(dir, '.githooks/pre-push'));
    expect(mode & 0o111).not.toBe(0);
  });
});

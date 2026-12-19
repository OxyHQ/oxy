// node --test .github/scripts/retry-downloads.test.mjs: a Gradle run that Maven Central refused (429) is run again; a compile error is not.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'retry-downloads.sh');

function run(body) {
  const dir = mkdtempSync(join(tmpdir(), 'retry-downloads-'));
  try {
    const fake = join(dir, 'gradle.sh');
    writeFileSync(
      fake,
      `#!/bin/sh\nn=$(cat "${dir}/count" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${dir}/count"\n${body}\n`,
    );
    chmodSync(fake, 0o755);
    const result = spawnSync('bash', [script, fake], {
      encoding: 'utf8',
      env: { ...process.env, RETRY_PAUSE_SECONDS: '0' },
    });
    return { status: result.status, tries: Number(readFileSync(join(dir, 'count'), 'utf8')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a dependency Maven Central refused is fetched again, and the run passes once it comes', () => {
  const refused =
    'if [ $n -lt 3 ]; then echo "> Could not resolve io.livekit:livekit-android:2.5.0."; echo "Received status code 429 from server"; exit 1; fi';
  assert.deepEqual(run(refused), { status: 0, tries: 3 });
});

test('three refusals fail, and a compile error or a missing artifact fails at once', () => {
  assert.deepEqual(run('echo "Received status code 429 from server"; exit 1'), {
    status: 1,
    tries: 3,
  });
  assert.deepEqual(run('echo "e: App.kt:3:1 Unresolved reference: foo"; exit 1'), {
    status: 1,
    tries: 1,
  });
  assert.deepEqual(
    run(
      'echo "Could not resolve all files"; echo "Could not find io.livekit:livekit-android:9.9.9."; exit 1',
    ),
    {
      status: 1,
      tries: 1,
    },
  );
});

// The consumer jobs check oxy's scripts out sparsely: a script a step runs from .sdk-consumers-tools that the checkout does not
// list is not there, and the step fails with 127 on every consumer.
test('every script sdk-consumers.yml runs from .sdk-consumers-tools is in its sparse checkout', () => {
  const workflow = readFileSync(
    join(import.meta.dirname, '../workflows/sdk-consumers.yml'),
    'utf8',
  );
  const used = new Set(
    [...workflow.matchAll(/\.sdk-consumers-tools\/(\.github\/scripts\/[\w.-]+)/g)].map((m) => m[1]),
  );
  const jobs = workflow
    .split(/\n {2}(?=[\w-]+:\n)/)
    .filter((job) => job.includes('path: .sdk-consumers-tools'));
  assert.ok(used.has('.github/scripts/retry-downloads.sh'));
  for (const job of jobs) {
    const listed = job
      .slice(job.indexOf('path: .sdk-consumers-tools'))
      .split('sparse-checkout-cone-mode')[0];
    const runs = job.split('path: .sdk-consumers-tools')[1];
    for (const file of used)
      if (runs.includes(`.sdk-consumers-tools/${file}`))
        assert.ok(listed.includes(file), `${file} is not checked out`);
  }
});

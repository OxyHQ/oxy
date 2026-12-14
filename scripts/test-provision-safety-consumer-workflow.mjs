#!/usr/bin/env node

/**
 * `.github/workflows/provision-safety-consumer.yml` runs
 * `packages/api/scripts/provision-safety-consumer.ts` against PRODUCTION with
 * the live API task's secrets. What must stay true of it, each with a mutation
 * control:
 *
 *  1. only protected main reaches the production task, at the dispatching sha;
 *  2. `dry-run` is the default, and only `mode=apply` passes APPLY=1 with the
 *     reviewed hash, the actor and the reason;
 *  3. the task runs the script with bun (the API image is Bun, not Node);
 *  4. the input guard refuses a malformed stage/actions pair, and an apply with
 *     no 64-hex hash or no reason, BEFORE any credential is assumed —
 *     exercised by running its own shell;
 *  5. a non-zero exit, or a run that printed no planSha256, fails.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const WORKFLOW = '.github/workflows/provision-safety-consumer.yml';
const SCRIPT = 'packages/api/scripts/provision-safety-consumer.ts';
const workflow = readFileSync(WORKFLOW, 'utf8');
const script = readFileSync(SCRIPT, 'utf8');

/** The `run: |` body of the step named `name`, dedented. */
function stepRun(source, name) {
  const start = source.indexOf(`- name: ${name}`);
  assert.ok(start >= 0, `workflow must have the step "${name}"`);
  const rest = source.slice(start);
  const next = rest.indexOf('\n      - name:', 1);
  const step = next < 0 ? rest : rest.slice(0, next);
  const body = step.split('run: |\n')[1];
  assert.ok(body, `step "${name}" must have a run block`);
  return body
    .split('\n')
    .map((line) => line.replace(/^ {10}/, ''))
    .join('\n');
}

function assertWorkflow(source, scriptSource) {
  assert.match(
    source,
    /\n {2}provision:\n(?: {4}#[^\n]*\n)* {4}if: github\.ref == 'refs\/heads\/main'\n/,
    'the job must run only from protected main',
  );
  assert.match(source, /ref: \$\{\{ github\.sha \}\}/, 'checkout must pin the dispatching sha');
  assert.match(
    source,
    /role-to-assume: arn:aws:iam::237343248947:role\/oxy-github-deploy/,
    'credentials must come from the OIDC deploy role',
  );
  assert.match(
    source,
    /\n {6}mode:\n[\s\S]*?type: choice\n\s+options: \[dry-run, apply\]\n\s+default: dry-run\n/,
    'mode must be a dry-run|apply choice defaulting to dry-run',
  );
  assert.match(
    source,
    /\(if \$mode == "apply" then \[\n\s+\{name:"APPLY", value:"1"\},\n\s+\{name:"EXPECTED_PLAN_SHA256", value:\$sha\},\n\s+\{name:"BOOTSTRAP_ACTOR", value:\("github:" \+ \$actor\)\},\n\s+\{name:"BOOTSTRAP_REASON", value:\$reason\}\n\s+\] else \[\] end\)/,
    'only mode=apply may pass APPLY=1 with the hash, actor and reason',
  );
  assert.equal(source.match(/name:"APPLY"/g)?.length, 1, 'APPLY must be set in one place only');
  assert.match(source, /SCRIPT: packages\/api\/scripts\/provision-safety-consumer\.ts\n/);
  assert.match(
    source,
    /command: \["bun","run",\$script\]/,
    'the task must run the script with bun',
  );
  assert.ok(existsSync(SCRIPT), 'the script the workflow runs must exist');
  for (const variable of [
    'SAFETY_CONSUMER',
    'SAFETY_STAGE',
    'SAFETY_ACTIONS',
    'APPLY',
    'EXPECTED_PLAN_SHA256',
    'BOOTSTRAP_ACTOR',
    'BOOTSTRAP_REASON',
  ]) {
    assert.match(source, new RegExp(`name:"${variable}"`), `the workflow passes ${variable}`);
    assert.ok(
      scriptSource.includes(variable) ||
        readFileSync('packages/api/src/scripts/reviewedPlanApproval.ts', 'utf8').includes(variable),
      `the script must read ${variable}, which the workflow passes`,
    );
  }
  assert.match(
    source,
    /if \[ "\$EXIT_CODE" != "0" \]; then\n\s+echo "::error::Provisioning task exited with \$EXIT_CODE"\n\s+exit 1/,
    'a non-zero task exit must fail the run',
  );
  assert.match(
    source,
    /if \[ -z "\$PLAN_SHA" \]; then\n\s+echo "::error::The task exited 0 but printed no planSha256\."\n\s+exit 1/,
    'a run with no plan hash must fail',
  );
}

/** Runs the input guard with these inputs; true when it accepts them. */
function guardAccepts(source, inputs) {
  const body = stepRun(source, 'Reject malformed inputs before any credential is assumed');
  try {
    execFileSync('bash', ['-c', body], {
      env: {
        PATH: process.env.PATH,
        STAGE: 'capability',
        ACTIONS: 'notification-delivery',
        MODE: 'dry-run',
        EXPECTED_PLAN_SHA256: '',
        REASON: '',
        ...inputs,
      },
      stdio: 'pipe',
    });
    return true;
  } catch {
    return false;
  }
}

const SHA = 'a'.repeat(64);

function assertGuard(source) {
  const accepted = [
    {},
    { ACTIONS: 'content,notification-delivery' },
    { STAGE: 'base', ACTIONS: '' },
    {
      MODE: 'apply',
      EXPECTED_PLAN_SHA256: SHA,
      REASON: 'Mention#2930: live notification delivery',
    },
  ];
  for (const inputs of accepted) {
    assert.ok(guardAccepts(source, inputs), `guard must accept ${JSON.stringify(inputs)}`);
  }
  const refused = [
    { MODE: 'apply-now' },
    { STAGE: 'everything' },
    { STAGE: 'base', ACTIONS: 'notification-delivery' },
    { ACTIONS: '' },
    { ACTIONS: 'notification-delivery; rm -rf /' },
    { ACTIONS: 'Notification-Delivery' },
    { MODE: 'apply', REASON: 'why' },
    { MODE: 'apply', EXPECTED_PLAN_SHA256: 'abc', REASON: 'why' },
    { MODE: 'apply', EXPECTED_PLAN_SHA256: SHA.toUpperCase(), REASON: 'why' },
    { MODE: 'apply', EXPECTED_PLAN_SHA256: SHA, REASON: '' },
    { MODE: 'apply', EXPECTED_PLAN_SHA256: SHA, REASON: ' padded' },
    { MODE: 'apply', EXPECTED_PLAN_SHA256: SHA, REASON: 'x'.repeat(501) },
  ];
  for (const inputs of refused) {
    assert.ok(!guardAccepts(source, inputs), `guard must refuse ${JSON.stringify(inputs)}`);
  }
}

assertWorkflow(workflow, script);
assertGuard(workflow);

// Mutation controls: each property above must be able to fail.
const mutations = [
  [
    workflow.replace("if: github.ref == 'refs/heads/main'", "if: github.ref != ''"),
    /protected main/,
  ],
  [workflow.replace('default: dry-run', 'default: apply'), /defaulting to dry-run/],
  [workflow.replace('(if $mode == "apply" then [', '(if $mode != "" then ['), /only mode=apply/],
  [workflow.replace('command: ["bun","run",$script]', 'command: ["node",$script]'), /with bun/],
  [
    workflow.replace(
      'echo "::error::Provisioning task exited with $EXIT_CODE"\n            exit 1',
      'echo "::error::Provisioning task exited with $EXIT_CODE"\n            true',
    ),
    /non-zero task exit/,
  ],
  [
    workflow.replace(
      'printed no planSha256."\n            exit 1',
      'printed no planSha256."\n            true',
    ),
    /no plan hash/,
  ],
];
for (const [mutated, message] of mutations) {
  assert.notEqual(mutated, workflow, `mutation for ${message} must change the workflow`);
  assert.throws(() => assertWorkflow(mutated, script), message);
}
assert.throws(
  () => assertGuard(workflow.replace('^[0-9a-f]{64}$', '^.+$')),
  /guard must refuse/,
  'mutation control: an apply hash guard that accepts anything must fail',
);

console.log('provision-safety-consumer workflow: ok');

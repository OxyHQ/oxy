import { readFileSync } from 'node:fs';

// The asset-variant worker's rollout lives in .github/scripts/deploy-asset-variant-worker.sh
// (deploy-aws.yml runs it as oxy-api's PRE_ROLLOUT_SCRIPT, then again with `wait`).
const script = readFileSync(
  new URL('../.github/scripts/deploy-asset-variant-worker.sh', import.meta.url),
  'utf8',
);
const workflow = readFileSync(
  new URL('../.github/workflows/deploy-aws.yml', import.meta.url),
  'utf8',
);

// Comments are prose, not behaviour: a rule stated in one must not satisfy a check.
const code = script
  .split('\n')
  .filter((line) => !/^\s*#/.test(line))
  .join('\n');

if (/--desired-count\b/.test(code)) {
  throw new Error('worker deploy must not fight Application Auto Scaling');
}
// The reservation oxy-infra declares (app-oxy-asset-variant-worker.tf): 512 CPU
// shares and 1536 MiB since 2026-11-28. Below 512 a burst of local video encodes
// stops showing up as reservation for EC2 capacity scaling.
if (!/\| \.cpu = 512\b/.test(code)) {
  throw new Error('worker deploy must preserve the half-vCPU infrastructure reservation');
}
if (!/\| \.memoryReservation = 1536\b/.test(code)) {
  throw new Error('worker deploy must assert the 1536 MiB infrastructure memory reservation');
}
if (!/\$service\.desiredCount > 0/.test(code)) {
  throw new Error('worker rollout must require positive autoscaled capacity');
}
if (!/\$service\.runningCount == \$service\.desiredCount/.test(code)) {
  throw new Error('worker rollout must verify every desired task is running');
}
if (!/\(\$service\.deployments \| length\) == 1/.test(code)) {
  throw new Error('worker rollout must require one consolidated deployment');
}
// The `start` phase's own condition: the `wait` phase repeats the clause, so a
// search of the whole script would let `start` lose it.
const startPhase = code.slice(0, code.indexOf('drain_polls='));
if (
  !/all\(\$service\.deployments\[\] \| select\(\.status != "PRIMARY"\); \.desiredCount == 0\)/.test(
    startPhase,
  )
) {
  throw new Error('the API may only move once every old worker deployment is scaled to zero');
}
if (
  !/PRE_ROLLOUT_SCRIPT: \.github\/scripts\/deploy-asset-variant-worker\.sh/.test(workflow) ||
  !/WORKER_ROLLOUT_PHASE: start/.test(workflow)
) {
  throw new Error('deploy-aws.yml must start the worker rollout before the API moves');
}
if (!/deploy-asset-variant-worker\.sh wait/.test(workflow)) {
  throw new Error('deploy-aws.yml must confirm the worker reached its exact steady state');
}

console.log('OK: asset worker rollout preserves and verifies autoscaled capacity');

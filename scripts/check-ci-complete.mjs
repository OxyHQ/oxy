#!/usr/bin/env bun
/**
 * The body of the `CI complete` job — the single check name `main` requires.
 *
 * THE OUTAGE THIS EXISTS FOR
 *
 * This repository's branch protection carried `required_status_checks: null`.
 * Nothing was required, so `gh pr merge --auto` did not wait for anything: it
 * merged the moment the mergeability check cleared. Measured on the last six
 * merged pull requests, #803 merged at 14:09:46Z with `Core Tests`, `API Build`
 * and `Lockfile Sync` all still `queued`, having started at 14:09:45Z — one
 * second of CI, then main. `--auto` in the pull request title reads as "merged
 * after CI passed" and meant nothing of the kind. One of those merges took
 * production down (see scripts/check-migration-phases.mjs for that half).
 *
 * Requiring the test jobs BY NAME is not the fix, and the reason is the whole
 * design of this file:
 *
 *   - A required check that never reports blocks the pull request FOREVER, with
 *     no way to merge short of an admin override. So every name required must be
 *     a job that runs on every pull request, forever, including after edits
 *     nobody has made yet.
 *   - Naming today's nineteen jobs freezes that list into a repository setting
 *     nothing in this tree can see. A job added next month is required by
 *     nothing, and no reviewer looking at the diff has any signal that it is not.
 *
 * One aggregate job avoids both: it always runs, it reports the verdict of every
 * other job, and — because it reads this workflow back and compares — it fails
 * when a job exists that it was not wired to.
 *
 * WHAT IS CHECKED
 *
 *   1. `on.pull_request` still fires this workflow for every pull request into
 *      `main`. A `paths:` filter here, or a `branches:` list that drops `main`,
 *      stops the workflow running at all — and a required check that does not
 *      report is not a lenient gate, it is an unmergeable repository. Branch
 *      protection already fails closed on this; the point of checking is to make
 *      the pull request that would cause it red and legible, instead of every
 *      unrelated pull request afterwards mysteriously unmergeable.
 *   2. Coverage: every job in this workflow is a dependency of this one. This is
 *      the defence against the classic aggregate-gate rot, where the `needs:`
 *      list silently stops covering the repository months after anyone looked.
 *   3. The verdict, per dependency, treating each `needs.*.result` explicitly:
 *        success   pass.
 *        skipped   pass ONLY if that job could legitimately skip — it declares a
 *                  job-level `if:`, or something it `needs` skipped. Reading an
 *                  unexplained `skipped` as "fine" is how a required check stops
 *                  checking: one accidental `if: false` and the gate is green
 *                  over a suite that never ran.
 *        failure   fail.
 *        cancelled fail. A cancelled job verified nothing. Collapsing it into
 *                  success makes this a rubber stamp, and cancellation is common
 *                  precisely when several pushes race — the moment the gate
 *                  matters most.
 *        anything else, including a missing result, fails. Unknown is not good
 *                  news.
 *
 *   4. The event. `pull_request` and `merge_group` runs are SCOPED: a scoped
 *      suite (the API, platform, apps or Android Kotlin jobs) may be skipped
 *      when scripts/ci-scope.mjs proved the change under test cannot reach it
 *      — and a skip of a SCOPED job passes only when the scope job itself
 *      succeeded and said `false` for THAT suite, so a scope job that failed,
 *      was skipped or printed nothing can never excuse one. On `merge_group`
 *      nothing else may skip: not a queue-only job, and not a job merely
 *      because it declares an `if:`. Every other event — `push`, and any event
 *      this file has not heard of — is FULL: a single `skipped` job fails the
 *      gate, whatever the reason. Nothing reaches main unless every suite its
 *      change could reach passed on the exact merged tree: ci-scope.mjs answers
 *      `true` for a queue entry whose diff it cannot attribute to one commit on
 *      the group's base.
 *   5. The wiring of every scoped job, on every event: it `needs` the scope
 *      job and its `if:` consults its own suite's output. A job wired to the
 *      wrong output would be skipped on another suite's word; one wired to none
 *      would be an unexplained conditional.
 *   6. QUEUE-ONLY jobs (ci-scope.mjs QUEUE_ONLY_JOBS, the API image smoke): a
 *      pull request skips them whatever it touches, so their skip passes on a
 *      `pull_request` run with no word from the scope job, and only there. Their
 *      `if:` must be exactly the pull-request test, so they cannot quietly skip
 *      anything else; on `merge_group` and every other event their skip fails
 *      the gate.
 *
 * WHAT IS NOT CHECKED, AND CANNOT BE
 *
 * Jobs in OTHER workflow files. `needs:` cannot cross a workflow, so CodeQL,
 * Socket Security and the scaffold smoke test are invisible here and this gate
 * makes no claim about them. Requiring those separately is a branch-protection
 * decision, not something this file can enforce.
 *
 * Paths resolve from the working directory, so the fixture tests in
 * scripts/test-check-ci-complete.mjs can run this against mutated copies of the
 * real workflow.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { QUEUE_ONLY_JOBS, SCOPED_JOBS_BY_OUTPUT } from './ci-scope.mjs';

const WORKFLOW_PATH = join('.github', 'workflows', 'ci.yml');

/** This job's own id. It is excluded from the coverage set — it cannot need itself. */
const GATE_JOB_ID = 'ci-complete';

/**
 * Vacuity floor. A parse that yields nothing would check nothing and report no
 * problems, which is the shape that lets a broken traversal pass as a clean run.
 * The exact number is not the guard — finding this gate's OWN job id is, because
 * that one cannot legitimately leave the file while this code is running.
 */
const MINIMUM_JOBS = 5;

/** The job that decides the pull-request scope (scripts/ci-scope.mjs). */
const SCOPE_JOB = 'scope';

/**
 * Jobs a pull request may skip on the scope job's word, and only on it:
 * job id -> the scope job and the output that must read exactly `false`.
 * Derived from ci-scope.mjs's own map — the closure suites and the path-decided
 * ones (`android-kotlin` on `android`) — so the two cannot disagree about which
 * job belongs to which output. `api-coverage` is not listed: it needs
 * `api-test` and inherits its skip.
 */
const SCOPED_JOBS = Object.fromEntries(
  Object.entries(SCOPED_JOBS_BY_OUTPUT).flatMap(([suite, ids]) =>
    ids.map((id) => [id, { scopeJob: SCOPE_JOB, output: suite }]),
  ),
);

/** The events that may skip a SCOPED suite on the scope job's word. Everything else runs it all. */
const PULL_REQUEST_EVENT = 'pull_request';
const SCOPED_EVENTS = [PULL_REQUEST_EVENT, 'merge_group'];

const problems = [];

function fail(message) {
  problems.push(message);
}

function read(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    console.error(`Cannot read ${path}: ${error.message}`);
    process.exit(1);
  }
}

// ── The workflow, as GitHub sees it ────────────────────────────────────────
let workflow;
try {
  workflow = Bun.YAML.parse(read(WORKFLOW_PATH));
} catch (error) {
  console.error(
    `${WORKFLOW_PATH} is not parseable YAML (${error.message}); the gate cannot see any job.`,
  );
  process.exit(1);
}

const jobs = workflow?.jobs;
if (jobs === null || typeof jobs !== 'object' || Array.isArray(jobs)) {
  console.error(`${WORKFLOW_PATH} has no \`jobs\` mapping; the gate cannot see any job.`);
  process.exit(1);
}

const jobIds = Object.keys(jobs);

// ── Vacuity guards ─────────────────────────────────────────────────────────
if (!jobIds.includes(GATE_JOB_ID)) {
  fail(
    `\`${GATE_JOB_ID}\` is not among the jobs parsed out of ${WORKFLOW_PATH} (found: ` +
      `${jobIds.join(', ') || 'none'}). This gate is running, so it is in the file — the parse is ` +
      'broken, and every check below it is reading an empty set.',
  );
}
if (jobIds.length < MINIMUM_JOBS) {
  fail(
    `Only ${jobIds.length} job(s) parsed out of ${WORKFLOW_PATH} (expected at least ` +
      `${MINIMUM_JOBS}). The parse is broken, not the workflow.`,
  );
}

// ── 1. This workflow still runs on every pull request into main ────────────
// YAML 1.1 folds a bare `on` key to boolean true; Bun.YAML follows 1.2 and keeps
// the string. Read both rather than let a parser change silently skip this.
const triggers = workflow?.on ?? workflow?.[true];
const pullRequest = triggers?.pull_request;

if (pullRequest === undefined) {
  fail(
    `${WORKFLOW_PATH} no longer declares an \`on.pull_request\` trigger, so it does not run on ` +
      'pull requests at all. The one required check would never report and every pull request ' +
      'would be permanently unmergeable.',
  );
} else if (pullRequest !== null && typeof pullRequest === 'object') {
  for (const key of ['paths', 'paths-ignore']) {
    if (key in pullRequest) {
      fail(
        `${WORKFLOW_PATH} filters \`on.pull_request\` by \`${key}\`. A path-filtered workflow does ` +
          'not run when nothing matches, so the required `CI complete` check never reports and the ' +
          'pull request can never be merged. Path-filter individual JOBS with `if:` instead — a ' +
          'skipped job satisfies this gate, a missing workflow run does not.',
      );
    }
  }

  // A draft pull request runs no scoped suite (the scope job answers false for
  // all of them) and this gate fails it, so marking it ready for review must
  // start a run, and a `types:` list must keep the events GitHub fires by
  // default, or a push to the pull request would run nothing.
  const types = pullRequest.types;
  if (types !== undefined) {
    const missing = ['opened', 'synchronize', 'reopened', 'ready_for_review'].filter(
      (type) => !(Array.isArray(types) && types.includes(type)),
    );
    if (missing.length > 0) {
      fail(
        `${WORKFLOW_PATH} lists \`on.pull_request.types\` without ${missing.join(', ')}. Each one ` +
          'must start a run: the defaults so every push is checked, and ready_for_review so a ' +
          'draft, which skips every scoped suite and fails this gate, is checked when it is ready.',
      );
    }
  }

  const branches = pullRequest.branches;
  if (Array.isArray(branches) && !branches.includes('main')) {
    fail(
      `${WORKFLOW_PATH} restricts \`on.pull_request.branches\` to ${branches.join(', ')}, which ` +
        'excludes `main`. The required check would never report on the branch that requires it.',
    );
  }
}

// The queue is where the full suite is guaranteed. Dropping this trigger would
// leave the queue waiting for a check that never reports, and — worse, if the
// ruleset were then loosened to get merges moving — leave PR-light as the only
// testing anything gets.
if (triggers !== null && typeof triggers === 'object' && !('merge_group' in triggers)) {
  fail(
    `${WORKFLOW_PATH} no longer declares an \`on.merge_group\` trigger. The merge queue is the only ` +
      'place the complete suite is guaranteed to run on the tree that lands.',
  );
}

// ── 5. Every scoped job is wired to its own suite's output ────────────────
for (const [id, { scopeJob, output }] of Object.entries(SCOPED_JOBS)) {
  const job = jobs[id];
  if (!job || typeof job !== 'object') {
    fail(`\`${id}\` is a scoped job in scripts/ci-scope.mjs but not a job in ${WORKFLOW_PATH}.`);
    continue;
  }
  const declaredNeeds =
    typeof job.needs === 'string' ? [job.needs] : Array.isArray(job.needs) ? job.needs : [];
  const condition = typeof job.if === 'string' ? job.if.replace(/\s+/g, ' ') : '';
  const expected = `needs.${scopeJob}.outputs.${output} != 'false'`;
  const eventGuard =
    "github.event_name != 'pull_request' && github.event_name != 'merge_group' || ";
  if (!declaredNeeds.includes(scopeJob) || !condition.includes(`${eventGuard}${expected}`)) {
    fail(
      `\`${id}\` must need \`${scopeJob}\` and run unless a pull request's or queue entry's scope said its own suite is out: ` +
        `its \`if:\` must contain \`${eventGuard}${expected}\` (found ` +
        `${JSON.stringify(job.if ?? null)}, needs ${JSON.stringify(declaredNeeds)}).`,
    );
  }
}

// ── 6. Every queue-only job skips pull requests and nothing else ───────────
const QUEUE_ONLY_CONDITION = "${{ github.event_name != 'pull_request' }}";
for (const id of QUEUE_ONLY_JOBS) {
  const job = jobs[id];
  if (!job || typeof job !== 'object') {
    fail(
      `\`${id}\` is a queue-only job in scripts/ci-scope.mjs but not a job in ${WORKFLOW_PATH}.`,
    );
    continue;
  }
  if (id in SCOPED_JOBS) {
    fail(
      `\`${id}\` is both queue-only and scoped in scripts/ci-scope.mjs; it must be one or the other.`,
    );
  }
  const condition = typeof job.if === 'string' ? job.if.replace(/\s+/g, ' ').trim() : '';
  if (condition !== QUEUE_ONLY_CONDITION) {
    fail(
      `\`${id}\` is queue-only, so its \`if:\` must be exactly \`${QUEUE_ONLY_CONDITION}\` (found ` +
        `${JSON.stringify(job.if ?? null)}).`,
    );
  }
}

// ── The event this run is for ──────────────────────────────────────────────
const eventName = process.env.EVENT_NAME;
if (!eventName) {
  console.error(
    'EVENT_NAME is empty or unset. The job must pass `EVENT_NAME: ${{ github.event_name }}` — without ' +
      'it this gate cannot tell a pull request (where the API suite may be scoped out) from the merge ' +
      'queue (where nothing may be skipped).',
  );
  process.exit(1);
}
const fullSuiteRequired = !SCOPED_EVENTS.includes(eventName);

// ── A draft pull request never passes ──────────────────────────────────────
// A draft's scope job answers false for every suite, to spare the shared
// runners (the org's hosted cap and Seldon). The skips it excuses would read
// as a pass, so the gate fails the draft outright. Marking it ready for review
// starts a full run, and the merge queue runs everything regardless.
if (eventName === PULL_REQUEST_EVENT && process.env.IS_DRAFT === 'true') {
  console.error(
    'Draft pull request: the API, platform, apps and Android Kotlin suites are skipped. Mark it ' +
      'ready for review to run them.',
  );
  process.exit(1);
}

// ── The verdicts this run produced ─────────────────────────────────────────
const rawNeeds = process.env.NEEDS_JSON;
if (!rawNeeds) {
  console.error(
    'NEEDS_JSON is empty or unset. The job must pass `NEEDS_JSON: ${{ toJSON(needs) }}` — without ' +
      'it this gate has no verdicts to read and would pass over a completely red run.',
  );
  process.exit(1);
}

let needs;
try {
  needs = JSON.parse(rawNeeds);
} catch (error) {
  console.error(`NEEDS_JSON is not parseable JSON (${error.message}).`);
  process.exit(1);
}

if (needs === null || typeof needs !== 'object' || Array.isArray(needs)) {
  console.error('NEEDS_JSON did not decode to an object of job results.');
  process.exit(1);
}

const needIds = Object.keys(needs);
if (needIds.length === 0) {
  fail(
    'This job depends on nothing (`needs:` is empty), so it reports the verdict of zero jobs while ' +
      'presenting as the gate for all of them.',
  );
}

// ── 2. Coverage: every job in the workflow is a dependency of this one ─────
const expected = jobIds.filter((id) => id !== GATE_JOB_ID);
const uncovered = expected.filter((id) => !needIds.includes(id));
if (uncovered.length > 0) {
  fail(
    `${uncovered.length} job(s) in ${WORKFLOW_PATH} are not dependencies of \`${GATE_JOB_ID}\`: ` +
      `${uncovered.join(', ')}. \`${GATE_JOB_ID}\` is the only check \`main\` requires, so a job it ` +
      'does not need can fail without blocking anything. Add each one to its `needs:` list.',
  );
}

const unknown = needIds.filter((id) => !jobIds.includes(id));
if (unknown.length > 0) {
  fail(
    `\`${GATE_JOB_ID}\` needs ${unknown.join(', ')}, which the parse of ${WORKFLOW_PATH} did not ` +
      'find. GitHub rejects a `needs:` naming a job that does not exist, so this means the gate is ' +
      'reading a different file than the one that ran.',
  );
}

// ── 3. The verdict, per dependency ─────────────────────────────────────────

/** A `needs:` value is a string or a list of strings. */
function dependenciesOf(jobId) {
  const declared = jobs?.[jobId]?.needs;
  if (typeof declared === 'string') return [declared];
  if (Array.isArray(declared)) return declared.filter((id) => typeof id === 'string');
  return [];
}

/**
 * Whether `skipped` is explicable for this job. Either it declares a job-level
 * `if:` — the supported way to make a job conditional, and the one that keeps
 * this gate satisfiable on a pull request the job does not apply to — or one of
 * its own dependencies did not succeed (skipped, failed, cancelled), which skips
 * it in turn through no choice of its own: `api-coverage` never runs when an
 * `api-test` shard fails. The dependency case needs no recursion: THAT job is
 * already failing this gate on its own line (or skipped for a reason of its
 * own), which names the root of the chain instead of every job downstream of it.
 * The skip is only excused, never passed: a failed dependency still fails here.
 */
// Jobs whose `if:` exists only to take their input from a heavy job or its
// rescue: their skip is excused by a dependency that did not succeed, never by
// the `if:` itself (`api-coverage` must never skip over passing shards).
const DEPENDENCY_ONLY_SKIP = ['api-coverage'];

function maySkip(jobId) {
  // A merge-queue entry excuses no skip by the mere existence of an `if:`: only
  // a scoped suite on the scope job's word (handled before this) or a skip
  // inherited from a dependency that did not succeed.
  if (
    eventName === PULL_REQUEST_EVENT &&
    jobs?.[jobId] !== null &&
    typeof jobs?.[jobId] === 'object' &&
    'if' in jobs[jobId] &&
    !DEPENDENCY_ONLY_SKIP.includes(jobId)
  )
    return true;
  return dependenciesOf(jobId).some((id) => {
    const result = needs?.[id]?.result;
    // A rescue that was not needed (skipped) excuses nothing.
    if (result === 'skipped' && id.endsWith(RESCUE_SUFFIX)) return false;
    return result !== undefined && result !== 'success';
  });
}

/**
 * SELDON-FIRST ROUTING (docs/engineering/build-and-deploy.md#seldon-first-routing).
 * A heavy job `X` runs on the seldon-ci pool while the org variable
 * SELDON_CI_ROUTE says so (the first attempt of a pull request or merge group). When it fails
 * there, whatever the reason (the house network drops connections), its rescue
 * `X-rescue`, a hosted job of the same name, strategy and steps, runs it again
 * and fails again on a genuine failure. A matrix rescue reruns every shard, so
 * a rescue that passed is the whole job proven hosted, and `X`'s own `failure`
 * then means nothing. The rule, the same as `.github/actions/seldon-route`:
 * when the rescue ran, the family passes only when `X` failed and `X-rescue`
 * succeeded; when it did not, `X` is judged as any job and its skipped rescue
 * was simply not needed.
 */
const RESCUE_SUFFIX = '-rescue';
const judgedByRescue = new Set();
const idleRescues = new Set();
for (const rescue of jobIds.filter((id) => id.endsWith(RESCUE_SUFFIX))) {
  const base = rescue.slice(0, -RESCUE_SUFFIX.length);
  if (!jobIds.includes(base)) continue;
  const rescueResult = needs?.[rescue]?.result;
  if (rescueResult === 'skipped') {
    idleRescues.add(rescue);
    continue;
  }
  const baseResult = needs?.[base]?.result;
  if (!(rescueResult === 'success' && baseResult === 'failure')) {
    fail(
      `\`${base}\` was rescued on hosted (\`${rescue}\`), and the family did not pass: ` +
        `\`${base}\` reported ${JSON.stringify(baseResult)} and \`${rescue}\` ` +
        `${JSON.stringify(rescueResult)}. A rescue reruns a job that failed on Seldon, and a ` +
        'genuine failure fails it again.',
    );
  }
  judgedByRescue.add(base);
  judgedByRescue.add(rescue);
}

const counts = { success: 0, skipped: 0, rescueIdle: 0 };

for (const id of needIds.sort()) {
  const result = needs[id]?.result;

  if (judgedByRescue.has(id)) {
    counts.success += 1;
    continue;
  }

  if (idleRescues.has(id)) {
    counts.rescueIdle += 1;
    continue;
  }

  if (result === 'success') {
    counts.success += 1;
    continue;
  }

  if (result === 'skipped') {
    if (fullSuiteRequired) {
      fail(
        `\`${id}\` was skipped on a \`${eventName}\` run. Only pull requests and merge-queue entries may ` +
          "skip a job, and only on the scope job's word; a push (and any unknown event) must run the " +
          'complete suite, so a skip here is a suite that never ran where it matters most.',
      );
      continue;
    }
    if (QUEUE_ONLY_JOBS.includes(id)) {
      if (eventName === PULL_REQUEST_EVENT) {
        counts.skipped += 1;
        continue;
      }
      fail(
        `\`${id}\` is queue-only and was skipped on a \`${eventName}\` run. It skips pull requests and ` +
          'nothing else: every merge-queue entry runs it.',
      );
      continue;
    }
    const scoped = SCOPED_JOBS[id];
    if (scoped) {
      const scope = needs?.[scoped.scopeJob];
      const said = scope?.outputs?.[scoped.output];
      if (scope?.result === 'success' && said === 'false') {
        counts.skipped += 1;
        continue;
      }
      fail(
        `\`${id}\` was skipped, but \`${scoped.scopeJob}\` did not decide it could be: it reported ` +
          `${JSON.stringify(scope?.result)} with ${scoped.output}=${JSON.stringify(said)}. Only a scope job ` +
          'that succeeded and said exactly `false` excuses this skip.',
      );
      continue;
    }
    if (maySkip(id)) {
      counts.skipped += 1;
      continue;
    }
    fail(
      `\`${id}\` was skipped, but it declares no \`if:\` that may skip it and everything it needs succeeded — so nothing ` +
        'explains why it did not run. Treating that as a pass is how a required check stops ' +
        'checking: one `if: false` and this gate is green over a suite that never executed.',
    );
    continue;
  }

  if (result === 'failure') {
    fail(`\`${id}\` failed.`);
    continue;
  }

  if (result === 'cancelled') {
    fail(
      `\`${id}\` was cancelled, so it verified nothing. Cancellation is most common when pushes ` +
        'race, which is exactly when merging on an unverified tree is most likely.',
    );
    continue;
  }

  fail(
    `\`${id}\` reported ${JSON.stringify(result)}, which this gate does not recognise as a pass. ` +
      'An unrecognised result is not good news.',
  );
}

if (problems.length > 0) {
  console.error('CI is NOT complete:\n');
  for (const problem of problems) console.error(`- ${problem}`);
  console.error(
    '\n`CI complete` is the only status check `main` requires. It is red, so this pull request' +
      '\ncannot merge — which is the mechanism working, not a flake to re-run around.',
  );
  process.exit(1);
}

console.log(
  `CI is complete (${eventName}, ${fullSuiteRequired ? 'full suite: nothing skipped' : eventName === PULL_REQUEST_EVENT ? 'pull request' : 'merge queue entry'}): ` +
    `${counts.success} job(s) passed, ${counts.skipped} skipped for a declared ` +
    `reason${counts.rescueIdle ? ` (and ${counts.rescueIdle} Seldon rescue(s) not needed)` : ''}, ` +
    `across all ${expected.length} job(s) in ${WORKFLOW_PATH}.`,
);

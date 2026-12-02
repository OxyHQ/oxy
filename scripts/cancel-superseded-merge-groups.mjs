#!/usr/bin/env node

/**
 * Cancels the runs of merge groups the queue has already replaced.
 *
 * Why (2026-12-01): a merge group is rebuilt whenever main moves under it or an
 * entry ahead of it leaves the queue. The rebuilt group gets a new commit and a
 * new `gh-readonly-queue/main/pr-<n>-<base sha>` branch, and the old branch is
 * deleted, but the old group's runs keep going: ci.yml's concurrency key is the
 * group's ref, unique per group, so nothing cancels them. Four dependabot merges
 * between 21:16 and 21:18Z rebuilt #2444's and #2449's groups each time, and 35
 * runs of dead groups (CI/CD Pipeline, Merge queue image, Forge queue image
 * inspection) sat queued for hosted runners in front of the live ones, on a
 * plan that runs 20 jobs at once across the org.
 *
 * decide() is pure (see scripts/test-cancel-superseded-merge-groups.mjs). It
 * returns the run ids to cancel, and only for a run that is
 *   - a `merge_group` run that has not completed;
 *   - not this run;
 *   - of a commit that no entry of the queue has as its head commit (a rebuilt
 *     group has a new commit, a dequeued entry has none);
 *   - not already on main (a group that merged leaves the queue and its branch is
 *     deleted, but a run of it that is still going, an image build say, belongs
 *     to main now). The caller answers that per run, see `merged` below.
 * It refuses to decide anything (returns []) when this run's own commit is not
 * in the queue it read: the read is then stale or failed, and a stale queue
 * would make every live group look replaced.
 *
 * It force-cancels: a plain cancel still runs the `if: always()` jobs, which
 * then wait for a runner like everything else. rerun-orphaned-merge-group.yml
 * re-runs a force-cancelled CI run only while its commit is still the live
 * entry's head, so it never re-runs what this cancels.
 */

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ACTIVE = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);

/**
 * @param {{ self: { id: number, head_sha: string },
 *           runs: { id: number, event: string, status: string, head_sha: string }[],
 *           queueHeads: string[],
 *           merged: (sha: string) => boolean }} input
 * @returns {number[]} run ids to cancel
 */
export function decide({ self, runs, queueHeads, merged }) {
  const live = new Set(queueHeads);
  if (!live.has(self.head_sha)) return [];
  const out = [];
  for (const run of runs) {
    if (run.event !== 'merge_group' || !ACTIVE.has(run.status)) continue;
    if (run.id === self.id || live.has(run.head_sha)) continue;
    if (merged(run.head_sha)) continue;
    out.push(run.id);
  }
  return out;
}

// ── The CLI: reads GitHub with `gh` (GH_TOKEN), cancels what decide() picks ──

function gh(args) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return execFileSync('gh', args, { encoding: 'utf8' });
    } catch (error) {
      if (attempt >= 3) throw error;
      execFileSync('sleep', [String(attempt * 10)]);
    }
  }
}

function main() {
  // owner/name, this run's id and its commit (GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA).
  const [repo, runId, sha] = process.argv.slice(2);
  const self = { id: Number(runId), head_sha: sha };
  if (!repo || !self.id || !self.head_sha)
    throw new Error('usage: cancel-superseded-merge-groups.mjs <owner/repo> <run id> <head sha>');
  const [owner, name] = repo.split('/');
  const runs = [];
  for (const status of ACTIVE) {
    const page = JSON.parse(
      gh(['api', `repos/${repo}/actions/runs?event=merge_group&status=${status}&per_page=100`]),
    );
    runs.push(...page.workflow_runs);
  }
  const query =
    'query($o:String!,$r:String!,$b:String!){repository(owner:$o,name:$r){mergeQueue(branch:$b){entries(first:100){nodes{headCommit{oid}}}}}}';
  const data = JSON.parse(
    gh([
      'api',
      'graphql',
      '-f',
      `query=${query}`,
      '-f',
      `o=${owner}`,
      '-f',
      `r=${name}`,
      '-f',
      'b=main',
    ]),
  );
  const nodes = data.data?.repository?.mergeQueue?.entries?.nodes;
  if (!Array.isArray(nodes)) throw new Error('could not read the merge queue; nothing cancelled');
  const queueHeads = nodes.map((n) => n.headCommit?.oid).filter(Boolean);
  // `identical` or `ahead`: main contains the commit, so the group merged.
  const merged = (sha) =>
    ['identical', 'ahead'].includes(
      JSON.parse(gh(['api', `repos/${repo}/compare/${sha}...main`])).status,
    );
  const ids = decide({ self, runs, queueHeads, merged });
  console.log(
    `merge_group runs not completed: ${runs.length}; queue entries: ${queueHeads.length}; to cancel: ${ids.join(', ') || 'none'}`,
  );
  for (const id of ids) {
    const run = runs.find((r) => r.id === id);
    try {
      // force-cancel: a plain cancel still runs the `if: always()` jobs (CI
      // complete), so on 2026-12-01 the cancelled runs stayed queued waiting
      // for a runner to report on a group that no longer exists.
      gh(['api', '-X', 'POST', `repos/${repo}/actions/runs/${id}/force-cancel`]);
      console.log(
        `::notice::cancelled run ${id} (${run.name}, ${run.head_branch}): its merge group was replaced`,
      );
    } catch (error) {
      // 409: it completed meanwhile. Not this job's failure.
      console.log(`run ${id}: not cancelled (${String(error.message).split('\n')[0]})`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}

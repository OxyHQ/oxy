#!/usr/bin/env bash
#
# Ships the commits of this worktree to main through the merge queue: main is never pushed to directly
# (its ruleset requires the queue and CI complete). From a clean worktree whose HEAD is on top of
# origin/main:
#
#   bun run ship                    push a short-lived branch, open its pull request, put it in the merge queue once
#                                   its required checks pass, and return
#   bun run ship --wait             … and wait until the queue merged it (or dropped it), then delete the branch
#   bun run ship --no-wait          … only open it with auto-merge on, and return at once
#   bun run ship --title "…"        the pull request's title (default: the last commit's subject)
#   bun run ship --branch name      the branch (default: ship/<first 8 of HEAD>-<slug of the title>)
#
# 1. Refuses a dirty tree or a HEAD that adds nothing to origin/main; rebases onto a newer origin/main
#    (stops, changing nothing, when that conflicts).
#    A pull request on the branch that is already in the merge queue is never pushed to (GitHub refuses it): at this HEAD the run
#    only waits on it (step 5, or exit 0 without --wait); at another HEAD it stops, exit 1, nothing rebased or pushed.
# 2. Pushes HEAD to the branch: the pre-push hook runs its gates as for any push (never skip it).
# 3. Opens the pull request against main (the commits' messages are its body) and turns auto-merge on.
# 4. Polls the base's required checks (its rules) on the pull request and, once they all pass, enqueues it itself
#    (GraphQL enqueuePullRequest): auto-merge alone left a pull request whose required checks were green but whose other
#    checks (the macOS jobs) were still pending UNSTABLE for hours, outside the queue (Bloom #2220). A required check that
#    fails exits 1, and so does a removal from the queue (a failed group under ALLGREEN): it is never enqueued again
#    automatically. Without --wait it returns once the pull request is in the queue (exit 0).
# 5. With --wait, it then polls until it is merged (exit 0, the merge commit printed), closed or dequeued (exit 1). Past
#    SHIP_TIMEOUT minutes (default 90) it exits 2 (still open, or still queued). The branch is deleted after the merge (the
#    repository deletes merged head branches too). Exit 0 means queued (without --wait) or merged (with it), nothing else.
# A call to GitHub that fails for a transient reason (its proxy's 502/503/504, a CONNECT tunnel or connection error) is retried
# up to five times, then fails the script (exit 3 while waiting: the pull request's state cannot be read).
#
# In Bloom, the printed pull request number is what an app's push waits for when it needs this change on main:
#   BLOOM_WAIT_FOR=<number> git push      (Gemies/Mention scripts/check-bloom-against-origin.sh --wait-for)
# After the merge there is nothing to sync: Bloom's mirror updater (scripts/update-mirrors.sh) fast-forwards the shared checkouts.
#
# ONE source for every repository that ships this way: `oxy-queue` of @oxy.so/doctor (OxyHQ/oxy packages/doctor/src/ship.sh),
# run as each repository's `ship` package script, never a copy. The repository is the remote's (SHIP_REPO overrides it), so
# nothing in here names one.
set -euo pipefail
# A UTF-8 locale whatever the caller's: the messages and titles hold non-ASCII text (…, accents), and under another locale bash reads the bytes
# after a bare `$name` as part of its name (`upstream…: unbound variable`) and `tr` splits a title's letters. A variable before text is braced too.
locales="$(locale -a 2>/dev/null || true)"
for utf8 in C.UTF-8 en_US.UTF-8 C.utf8 en_US.utf8; do
  if grep -qx "$utf8" <<<"$locales"; then
    export LC_ALL="$utf8"
    break
  fi
done
case "${LC_ALL:-}" in
  *[Uu][Tt][Ff]-8 | *[Uu][Tt][Ff]8) ;;
  *) echo "ship: no UTF-8 locale on this machine (locale -a)" >&2; exit 2 ;;
esac

wait=false
no_wait=false
title=""
branch=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --wait) wait=true ;;
    --no-wait) no_wait=true ;;
    --title) title="${2:?--title needs a value}"; shift ;;
    --branch) branch="${2:?--branch needs a value}"; shift ;;
    -h | --help) sed -n '2,/^set -euo pipefail/p' "$0" | sed '$d'; exit 0 ;;
    *) echo "ship: unknown argument $1" >&2; exit 2 ;;
  esac
  shift
done

say() { echo "ship: $*" >&2; }
# --- retry (scripts/test-ship.mjs runs this block on its own) ---
# Runs a command (gh, git fetch/push), again after a transient failure of GitHub or the network, at most five times; any other
# failure, or the fifth, is returned at once. Only the error stream is read: a push's pre-push hook output never says these.
SHIP_TRANSIENT='Gateway Timeout|Bad Gateway|Service Unavailable|HTTP 50[234]|returned error: 50[234]|CONNECT tunnel failed|Connection reset|Could not resolve host|i/o timeout|TLS handshake timeout|RPC failed'
retry() {
  local attempt status err
  err="$(mktemp "${TMPDIR:-/tmp}/ship-err.XXXXXX")"
  for attempt in 1 2 3 4 5; do
    if "$@" 2>"$err"; then
      rm -f "$err"
      return 0
    else
      status=$?
    fi
    if ! grep -Eq "$SHIP_TRANSIENT" "$err" || ((attempt == 5)); then
      cat "$err" >&2
      rm -f "$err"
      return "$status"
    fi
    say "$(grep -Eo "$SHIP_TRANSIENT" "$err" | head -1) from GitHub; trying again (${attempt} of 5)…"
    sleep "$((attempt * ${SHIP_RETRY_SECONDS:-10}))"
  done
}
# --- end retry ---
# --- required (scripts/test-ship.mjs runs this block on its own) ---
# pass when every required check's latest result passed, fail when one failed or was cancelled, else pending. $1: the
# required names, one per line; $2: "name<TAB>PASS|FAIL|PENDING" lines, oldest first (the last line of a name is its latest).
required_verdict() {
  local name result all_pass=true
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    result="$(awk -F'\t' -v n="$name" '$1 == n { r = $2 } END { print r }' <<<"$2")"
    case "$result" in
      FAIL) echo fail; return ;;
      PASS) ;;
      *) all_pass=false ;;
    esac
  done <<<"$1"
  if $all_pass && [[ -n "$1" ]]; then echo pass; else echo pending; fi
}
# --- end required ---
remote="${SHIP_REMOTE:-origin}"
# owner/name from the remote's URL (https://github.com/OxyHQ/Bloom.git, git@github.com:OxyHQ/Bloom.git).
origin_url="$(git remote get-url "$remote" 2>/dev/null || true)"
origin_repo="$(sed -E 's#^(https?://[^/]+/|[^@]+@[^:]+:)##; s#\.git$##' <<<"$origin_url")"
repo="${SHIP_REPO:-$origin_repo}"
[[ "$repo" == */* ]] || { say "cannot tell the repository from $remote (${origin_url:-no URL}); set SHIP_REPO=owner/name"; exit 2; }
base="${SHIP_BASE:-main}"

command -v gh >/dev/null 2>&1 || { say "gh is not on PATH"; exit 2; }
root="$(git rev-parse --show-toplevel)"
cd "$root"
if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  say "the worktree has uncommitted changes; commit them (git add <paths> && git commit … -- <paths>) first."
  exit 2
fi

retry git fetch --quiet "$remote" "$base"
upstream="$remote/$base"
if [[ -z "$(git rev-list "$upstream..HEAD")" ]]; then
  say "HEAD adds nothing to $upstream; nothing to ship."
  exit 2
fi
[[ -n "$title" ]] || title="$(git log -1 --format=%s HEAD)"
if [[ -z "$branch" ]]; then
  slug="$(printf '%s' "$title" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9' '-' | tr -s '-' | cut -c1-40 | sed 's/^-//; s/-$//')"
  branch="ship/$(git rev-parse --short=8 HEAD)-${slug:-change}"
fi

# --- already queued ---
# A pull request already in the merge queue is never pushed to: GitHub refuses a push to its branch while the queue holds it
# ("protected branch hook declined", Bloom #2268, 2026-12-17), and a new head would drop it from the queue. At this HEAD it is
# only waited on (nothing is rebased or pushed); at another HEAD this stops before rebasing or pushing anything.
already_queued=false
open_pr="$(retry gh pr list --repo "$repo" --head "$branch" --state open --json number,headRefOid \
  --jq '.[0] // empty | "\(.number) \(.headRefOid)"')"
if [[ -n "$open_pr" ]]; then
  read -r number queued_head <<<"$open_pr"
  in_queue="$(retry gh api graphql -f query="{repository(owner:\"${repo%%/*}\",name:\"${repo##*/}\"){pullRequest(number:$number){isInMergeQueue}}}" \
    --jq .data.repository.pullRequest.isInMergeQueue)"
  if [[ "$in_queue" == true ]]; then
    if [[ "$queued_head" == "$(git rev-parse HEAD)" ]]; then
      say "#$number is already in the merge queue at this HEAD; nothing to push."
      already_queued=true
    else
      say "#$number is already in the merge queue with ${queued_head:0:10}, not this HEAD ($(git rev-parse --short=10 HEAD)): GitHub refuses a push to $branch while it is queued, so nothing was pushed. Wait until the queue merges or removes it, then run again."
      exit 1
    fi
  fi
fi
# --- end already queued ---

if ! $already_queued; then
  if ! git merge-base --is-ancestor "$upstream" HEAD; then
    say "rebasing onto ${upstream}…"
    if ! git rebase --quiet "$upstream"; then
      git rebase --abort || true
      say "the rebase onto $upstream conflicts; resolve it by hand (nothing was changed)."
      exit 1
    fi
  fi

  say "pushing $(git rev-list --count "$upstream..HEAD") commit(s) to $branch (the pre-push hook runs)…"
  # The ship branch is this worktree's alone: a second run after an amend replaces it.
  retry git push --quiet --force "$remote" "HEAD:refs/heads/$branch"

  body="$(mktemp "${TMPDIR:-/tmp}/ship-body.XXXXXX")"
  trap 'rm -f "$body" "$body.log" "$body.err"' EXIT
  # The commits' messages, or only their subjects past 20 commits; GitHub takes at most 65536 characters.
  if (($(git rev-list --count --no-merges "$upstream..HEAD") > 20)); then
    git log --reverse --no-merges --format='- %s' "$upstream..HEAD" >"$body.log"
  else
    git log --reverse --no-merges --format='### %s%n%n%b' "$upstream..HEAD" >"$body.log"
  fi
  {
    head -c 60000 "$body.log"
    printf '\n\nShipped with oxy-queue (@oxy.so/doctor): through the merge queue.\n'
  } >"$body"
  rm -f "$body.log"
  # A second run on the same branch (after a fix) reuses its open pull request.
  number="$(retry gh pr list --repo "$repo" --head "$branch" --state open --json number --jq '.[0].number // empty')"
  if [[ -n "$number" ]]; then
    url="https://github.com/$repo/pull/$number"
  else
    if url="$(retry gh pr create --repo "$repo" --base "$base" --head "$branch" --title "$title" --body-file "$body" 2>"$body.err")"; then
      number="${url##*/}"
    else
      # A create GitHub answered with a timeout may have opened it all the same.
      number="$(retry gh pr list --repo "$repo" --head "$branch" --state open --json number --jq '.[0].number // empty' || true)"
      if [[ -z "$number" ]]; then
        cat "$body.err" >&2
        say "could not open the pull request; $branch is pushed."
        exit 1
      fi
      url="https://github.com/$repo/pull/$number"
    fi
  fi
  retry gh pr merge "$number" --repo "$repo" --auto >/dev/null 2>&1 || retry gh pr merge "$number" --repo "$repo" --auto --squash >/dev/null
  say "pull request #$number ($url): auto-merge on, it joins the queue once its checks pass."
fi
echo "$number"

$no_wait && exit 0

# The checks the base's rules require: the queue takes the pull request once these pass, whatever the others do.
if ! required="$(retry gh api "repos/$repo/rules/branches/$base" \
  --jq '[.[]|select(.type=="required_status_checks")|.parameters.required_status_checks[].context]|unique|.[]')"; then
  say "cannot read $base's required checks; #$number keeps auto-merge."
  exit 3
fi
was_queued=$already_queued
enqueued=false
missing=0
# When this run began: a removal from the queue after it (a failed group, a person's removal) ends it, never a re-enqueue.
started_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

deadline=$((SECONDS + ${SHIP_TIMEOUT:-90} * 60))
while :; do
  if ! state="$(retry gh pr view "$number" --repo "$repo" --json state,mergeCommit,autoMergeRequest \
    --jq '"\(.state) \(.mergeCommit.oid // "") \(if .autoMergeRequest then "auto" else "noauto" end)"')" || [[ -z "$state" ]]; then
    say "cannot read #$number's state from GitHub (above); it is not known to be merged."
    exit 3
  fi
  read -r pr_state merge_commit auto <<<"$state"
  case "$pr_state" in
    MERGED)
      say "#$number merged as ${merge_commit:0:10}."
      git push --quiet "$remote" --delete "$branch" 2>/dev/null || true
      exit 0
      ;;
    CLOSED)
      say "#$number was closed without merging."
      exit 1
      ;;
  esac
  queued="$(retry gh api graphql -f query="{repository(owner:\"${repo%%/*}\",name:\"${repo##*/}\"){pullRequest(number:$number){isInMergeQueue}}}" \
    --jq .data.repository.pullRequest.isInMergeQueue 2>/dev/null || echo unknown)"
  # Each check's latest result, "name<TAB>PASS|FAIL|PENDING" (a check run's conclusion, or a status's state).
  checks="$(retry gh pr view "$number" --repo "$repo" --json statusCheckRollup --jq '.statusCheckRollup[]
    | [(.name // .context), (
        if (.conclusion // .state) == null or (.conclusion // .state) == "" then "PENDING"
        elif ((.conclusion // .state) | IN("SUCCESS", "NEUTRAL", "SKIPPED")) then "PASS"
        elif ((.conclusion // .state) | IN("PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING")) then "PENDING"
        else "FAIL" end)] | @tsv' 2>/dev/null || true)"
  if [[ "$queued" == true ]]; then
    missing=0
    if ! $was_queued; then say "#$number is in the merge queue."; fi
    was_queued=true
    $wait || exit 0
  elif [[ "$queued" == false ]] && { $was_queued || $enqueued; }; then
    # Twice in a row, so a queue that has not shown a new entry yet is not read as a removal.
    missing=$((missing + 1))
    if ((missing >= 2)); then
      say "#$number left the queue without merging; fix it and run it again."
      exit 1
    fi
  elif [[ "$queued" == false ]]; then
    # Every required check passed: enqueue it (auto-merge does not while other checks are pending). One that failed or was
    # cancelled ends here.
    # The queue removed it since this run began (auto-merge had enqueued it, its group failed): never put it back.
    removed="$(retry gh api graphql -f query="{repository(owner:\"${repo%%/*}\",name:\"${repo##*/}\"){pullRequest(number:$number){timelineItems(last:1,itemTypes:[REMOVED_FROM_MERGE_QUEUE_EVENT]){nodes{... on RemovedFromMergeQueueEvent{createdAt reason}}}}}}" \
      --jq '.data.repository.pullRequest.timelineItems.nodes[0] // empty | "\(.createdAt) \(.reason)"' 2>/dev/null || true)"
    if [[ -n "$removed" && ! "${removed%% *}" < "$started_at" ]]; then
      say "#$number was removed from the queue (${removed#* }); fix it and run it again."
      exit 1
    fi
    verdict="$(required_verdict "$required" "$checks")"
    case "$verdict" in
      fail)
        say "a required check of #$number failed ($(tr '\n' ',' <<<"$required" | sed 's/,$//')); fix it and run it again."
        exit 1
        ;;
      pass)
        ids="$(retry gh pr view "$number" --repo "$repo" --json id,headRefOid --jq '"\(.id) \(.headRefOid)"')"
        read -r pr_id head_oid <<<"$ids"
        if out="$(retry gh api graphql -f query='mutation($id:ID!,$sha:GitObjectID){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$sha}){mergeQueueEntry{position}}}' \
          -f id="$pr_id" -f sha="$head_oid" 2>&1)" || grep -q "already in the queue" <<<"$out"; then
          say "#$number's required checks passed: enqueued it."
          enqueued=true
        else
          say "could not enqueue #$number: $out"
        fi
        sleep 5
        continue
        ;;
    esac
  fi
  if ((SECONDS >= deadline)); then
    say "#$number is not merged after ${SHIP_TIMEOUT:-90} minutes (in queue: $queued); it stays open with auto-merge."
    exit 2
  fi
  sleep 30
done

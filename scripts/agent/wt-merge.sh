#!/usr/bin/env bash
# Orchestrator helper: merge one implementer's worktree branch into the current branch, then
# (only after the merge commit exists) remove the worktree and stop the task timer.
#   bash scripts/agent/wt-merge.sh <name> <TASK_ID> "<merge title>"   # merge + clean up
#   bash scripts/agent/wt-merge.sh --finish <name> <TASK_ID>            # clean up after a conflict you resolved and committed
# Exit 0 = merged and cleaned up; 2 = conflict (worktree and branch kept; resolve, commit, then --finish);
# 1 = refused before merging (reason printed). Skill: .agents/skills/worktree-task/SKILL.md
# docs/learnings.md: "Do not chain merge and remove the worktree in one command".
set -euo pipefail

finish=0
if [ "${1:-}" = "--finish" ]; then
  finish=1
  shift
fi
if [ $# -lt 2 ] || { [ $finish -eq 0 ] && [ $# -lt 3 ]; }; then
  echo 'usage: wt-merge.sh <name> <TASK_ID> "<merge title>" | wt-merge.sh --finish <name> <TASK_ID>' >&2
  exit 64
fi
name=$1
task=$2
title=${3:-}
coauthor=${RR_COAUTHOR:-Claude Opus 5.5 <noreply@anthropic.com>}

# Runs in the orchestrator's worktree (the main checkout or a linked worktree): merges into its
# current branch and uses its .harness/state and node_modules. orca's repo is the main repository.
# shellcheck source=wt-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/wt-lib.sh"
wt_resolve_paths
orch=$WT_ORCH
main=$WT_MAIN_REPO
cd "$orch"

read -r path branch < <(orca worktree list --repo "path:$main" --json | python3 -c '
import json, sys
name = sys.argv[1]
r = json.load(sys.stdin)["result"]
ws = r.get("worktrees", r) if isinstance(r, dict) else r
hit = [w for w in ws if not w.get("isMainWorktree") and w["path"].rstrip("/").split("/")[-1] == name]
if len(hit) != 1:
    sys.exit(f"wt-merge: expected one worktree named {name}, found {len(hit)} (orca worktree list)")
print(hit[0]["path"], hit[0]["branch"].removeprefix("refs/heads/"))' "$name")

if [ "$(cd "$path" && pwd -P)" = "$(pwd -P)" ]; then
  echo "wt-merge: worktree $name is the orchestrator worktree you are running from; refusing" >&2
  exit 1
fi

# Test scope (TS03): keep the task's final scope next to its report and show declared vs actual.
# Informational only: never fails the merge. Nothing happens for a task without task-scope.json.
scope_report() {
  [ -f "$path/.harness/state/task-scope.json" ] || return 0
  cp "$path/.harness/state/task-scope.json" ".harness/state/reports/$task-scope.json" || return 0
  git diff --name-only "$1...$branch" | node scripts/agent/scope-diff.mjs ".harness/state/reports/$task-scope.json" || true
  echo "wt-merge: scope saved to .harness/state/reports/$task-scope.json (merge commit: Test-Scope: areas=[...] paths=[...])"
}

cleanup() {
  # Dependencies changed by the merged branch: refresh the orchestrator worktree's node_modules + Electron binary.
  if git diff --quiet "$1" HEAD -- package-lock.json; then :; else
    echo "wt-merge: package-lock.json changed; npm install"
    npm install --no-audit --no-fund --silent || {
      echo "wt-merge: npm install failed; the merge is done, the worktree is kept. Fix it, then: bash scripts/agent/wt-merge.sh --finish $name $task" >&2
      exit 1
    }
  fi
  # crates/ changed by the merged branch: the gitignored WASM here is stale until it is built again.
  if git diff --quiet "$1" HEAD -- crates; then :; else
    echo "wt-merge: crates/ changed; build WASM"
    bash scripts/build-wasm.sh || {
      echo "wt-merge: build-wasm failed; the merge is done, the worktree is kept. Fix it, then: bash scripts/agent/wt-merge.sh --finish $name $task" >&2
      exit 1
    }
  fi
  test -x node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
    || test -x node_modules/electron/dist/electron \
    || node node_modules/electron/install.js
  scope_report "$1"
  out=$(orca worktree rm --worktree "path:$path" --force --delete-branch --json 2>&1) || true
  if printf '%s' "$out" | python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("ok") else 1)' 2>/dev/null; then
    echo "wt-merge: removed worktree $path and branch $branch"
  else
    echo "$out" >&2
    echo "wt-merge: worktree removal failed; the merge is done. Retry: orca worktree rm --worktree path:$path --force --delete-branch" >&2
  fi
  bash .harness/bin/harness task done "$task" | tail -1
  git log --oneline -1
  echo "wt-merge: next: bash .harness/bin/harness check (judge the merged result yourself)"
}

if [ $finish -eq 1 ]; then
  if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    echo "wt-merge: a merge is still open (MERGE_HEAD). Resolve, git add, git commit, then --finish again." >&2
    exit 2
  fi
  git merge-base --is-ancestor "$branch" HEAD || {
    echo "wt-merge: $branch is not merged into HEAD yet; nothing to finish" >&2
    exit 1
  }
  # The merge commit is the first merge on the path from the branch tip to HEAD (commits may follow it).
  m=$(git rev-list --merges --ancestry-path --reverse "$branch..HEAD" | head -1)
  cleanup "$(git rev-parse "${m:-HEAD}^1")"
  exit 0
fi

if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
  echo "wt-merge: a merge is already open (MERGE_HEAD). Finish or abort it first." >&2
  exit 1
fi
dirty=$(git status --porcelain --untracked-files=no)
if [ -n "$dirty" ]; then
  echo "$dirty" >&2
  echo "wt-merge: the orchestrator worktree has uncommitted changes. They may be the user's or another agent's (Codex): ask before moving them; never checkout/reset them away." >&2
  exit 1
fi
wtdirty=$(git -C "$path" status --porcelain --untracked-files=no)
if [ -n "$wtdirty" ]; then
  echo "$wtdirty" >&2
  echo "wt-merge: the worktree has uncommitted changes; the implementer did not finish committing. Not merging." >&2
  exit 1
fi
if [ "$(git rev-list --count "HEAD..$branch")" -eq 0 ]; then
  echo "wt-merge: $branch has no commits that HEAD lacks; nothing to merge" >&2
  exit 1
fi

# The implementer's report (gitignored) may sit in the task worktree instead of the orchestrator worktree.
mkdir -p .harness/state/reports
if [ -f "$path/.harness/state/reports/$task.md" ] && [ ! -f ".harness/state/reports/$task.md" ]; then
  cp "$path/.harness/state/reports/$task.md" .harness/state/reports/
fi

before=$(git rev-parse HEAD)
msg=$(printf 'Merge %s: %s\n\nCo-Authored-By: %s' "$task" "$title" "$coauthor")
set +e
git merge --no-ff -q "$branch" -m "$msg" 2>&1 | tail -20
rc=${PIPESTATUS[0]}
set -e
if [ "$rc" -ne 0 ] || git rev-parse -q --verify MERGE_HEAD >/dev/null; then
  echo "wt-merge: merge stopped (exit $rc). Conflicted files:" >&2
  git diff --name-only --diff-filter=U >&2
  echo "wt-merge: worktree $path and branch $branch are kept. Resolve (skill: worktree-task, Conflicts), commit, then: bash scripts/agent/wt-merge.sh --finish $name $task" >&2
  exit 2
fi
cleanup "$before"

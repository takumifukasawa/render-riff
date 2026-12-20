#!/usr/bin/env bash
# Orchestrator helper: create an Orca worktree for one implementer task and start its timer.
#   bash scripts/agent/wt-new.sh <name> <TASK_ID> [base-branch]
# Prints "path=<worktree> branch=<branch> start_commit=<short sha>" for the implementer prompt.
# Run from the main checkout or from a linked worktree (base defaults to that worktree's branch). Skill: .agents/skills/worktree-task/SKILL.md
set -euo pipefail

if [ $# -lt 2 ]; then
  echo "usage: wt-new.sh <name> <TASK_ID> [base-branch]" >&2
  exit 64
fi
name=$1
task=$2
# shellcheck source=wt-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/wt-lib.sh"
wt_resolve_paths
orch=$WT_ORCH
main=$WT_MAIN_REPO
base=${3:-$(git -C "$orch" branch --show-current)}

json=$(orca worktree create --name "$name" --repo "path:$main" --base-branch "$base" --setup skip --json 2>&1) || {
  echo "$json" >&2
  echo "wt-new: orca worktree create failed (name taken? see: orca worktree list --repo path:$main)" >&2
  exit 1
}
read -r path branch head < <(printf '%s' "$json" | python3 -c '
import json, sys
w = json.load(sys.stdin)["result"]["worktree"]
print(w["path"], w.get("branch", "").removeprefix("refs/heads/"), w["head"][:7])')

(cd "$orch" && bash .harness/bin/harness task start "$task" --worktree "$path") | tail -1
echo "path=$path branch=$branch start_commit=$head"

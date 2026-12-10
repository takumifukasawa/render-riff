#!/usr/bin/env bash
# Orchestrator helper: create an Orca worktree for one implementer task and start its timer.
#   bash scripts/agent/wt-new.sh <name> <TASK_ID> [base-branch]
# Prints "path=<worktree> branch=<branch> start_commit=<short sha>" for the implementer prompt.
# Run from the main checkout. Skill: .agents/skills/worktree-task/SKILL.md
set -euo pipefail

if [ $# -lt 2 ]; then
  echo "usage: wt-new.sh <name> <TASK_ID> [base-branch]" >&2
  exit 64
fi
name=$1
task=$2
main=$(git rev-parse --show-toplevel)
base=${3:-$(git -C "$main" branch --show-current)}

if [ "$(git -C "$main" rev-parse --git-common-dir)" != "$(git -C "$main" rev-parse --git-dir)" ]; then
  echo "wt-new: run this from the main checkout, not from a worktree" >&2
  exit 1
fi

json=$(orca worktree create --name "$name" --repo "path:$main" --base-branch "$base" --setup skip --json 2>&1) || {
  echo "$json" >&2
  echo "wt-new: orca worktree create failed (name taken? see: orca worktree list --repo path:$main)" >&2
  exit 1
}
read -r path branch head < <(printf '%s' "$json" | python3 -c '
import json, sys
w = json.load(sys.stdin)["result"]["worktree"]
print(w["path"], w.get("branch", "").removeprefix("refs/heads/"), w["head"][:7])')

bash "$main/.harness/bin/harness" task start "$task" --worktree "$path" | tail -1
echo "path=$path branch=$branch start_commit=$head"

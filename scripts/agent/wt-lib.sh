#!/usr/bin/env bash
# Shared path resolution for wt-new.sh / wt-merge.sh (source this file).
# The orchestrator may run from the main checkout or from a linked worktree. Resolves:
#   WT_ORCH      the worktree the script runs in (its harness/state, branch and node_modules are used)
#   WT_MAIN_REPO the main repository directory (parent of the shared git common dir); orca's --repo
# Dry check: WT_LIB_PRINT=1 bash scripts/agent/wt-lib.sh
wt_resolve_paths() {
  WT_ORCH=$(git rev-parse --show-toplevel)
  local common
  common=$(git -C "$WT_ORCH" rev-parse --path-format=absolute --git-common-dir)
  WT_MAIN_REPO=$(dirname "$common")
}
if [ "${WT_LIB_PRINT:-}" = 1 ]; then
  set -euo pipefail
  wt_resolve_paths
  echo "orch=$WT_ORCH main_repo=$WT_MAIN_REPO"
fi

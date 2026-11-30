#!/usr/bin/env bash
# Agent helper: start the app in background mode (`npm run dev:bg`), wait until a log line matches,
# print the matching / error lines, then stop only the processes this run started.
#   bash scripts/agent/dev-run.sh --until '<regex>' [--grep '<regex>'] [--timeout 60] [--log <file>] [VAR=value ...]
#   e.g. bash scripts/agent/dev-run.sh --until 'selftest\] done' --grep 'selftest\]' VITE_RENDER_RIFF_SELFTEST=1
# Exit 0 = --until matched; 3 = Electron / RenderRiff became frontmost (focus steal, see AGENTS.md);
# 4 = timed out. The full log stays at --log (default: a mktemp file) for a closer look.
# Skill: .agents/skills/dev-run/SKILL.md
set -uo pipefail

until_re=""
grep_re=""
timeout=60
log=""
envs=()
while [ $# -gt 0 ]; do
  case $1 in
    --until) until_re=$2; shift 2 ;;
    --grep) grep_re=$2; shift 2 ;;
    --timeout) timeout=$2; shift 2 ;;
    --log) log=$2; shift 2 ;;
    *=*) envs+=("$1"); shift ;;
    *) echo "dev-run: unknown argument $1" >&2; exit 64 ;;
  esac
done
if [ -z "$until_re" ]; then
  echo "usage: dev-run.sh --until '<regex>' [--grep '<regex>'] [--timeout 60] [--log <file>] [VAR=value ...]" >&2
  exit 64
fi
[ -n "$log" ] || log=$(mktemp "${TMPDIR:-/tmp}/render-riff-dev.XXXXXX")
root=$(git rev-parse --show-toplevel)

frontmost() {
  [ "$(uname)" = Darwin ] || return 0
  osascript -e 'tell application "System Events" to get name of first application process whose frontmost is true' 2>/dev/null
}
kill_tree() {
  local pid=$1 child
  for child in $(pgrep -P "$pid" 2>/dev/null); do kill_tree "$child"; done
  kill "$pid" 2>/dev/null
}

front0=$(frontmost)
(cd "$root" && exec env RENDER_RIFF_BACKGROUND=1 ELECTRON_ENABLE_LOGGING=1 ${envs[@]+"${envs[@]}"} npm run dev:bg >"$log" 2>&1) &
pid=$!
trap 'kill_tree $pid' EXIT

rc=4
steal=0
end=$((SECONDS + timeout))
while [ $SECONDS -lt $end ]; do
  case $(frontmost) in *Electron* | *RenderRiff*) steal=1 ;; esac
  if grep -Eq -- "$until_re" "$log"; then rc=0; break; fi
  if ! kill -0 "$pid" 2>/dev/null; then echo "dev-run: the app exited before matching" >&2; break; fi
  sleep 0.5
done

echo "dev-run: log=$log frontmost before=$front0 after=$(frontmost)"
show=${grep_re:-$until_re}
grep -E -- "$show|Error|error:" "$log" | sed -E 's/^\[[^]]*\] //' | cut -c1-240 | head -40
[ $rc -eq 4 ] && echo "dev-run: timed out after ${timeout}s waiting for /$until_re/ (tail -50 $log)" >&2
if [ $steal -eq 1 ]; then
  echo "dev-run: Electron/RenderRiff became frontmost during the run (focus steal). See AGENTS.md project rules; verify with scripts/frontmost-watch.sh." >&2
  rc=3
fi
exit $rc

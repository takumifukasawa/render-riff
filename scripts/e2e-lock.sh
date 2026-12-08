#!/usr/bin/env bash
# Machine-wide lock so only one e2e (Playwright + Electron) runs at a time across worktrees (CS01).
# Why: two concurrent e2e runs fight over the GPU and the vsync-budget specs fail (tech-debt RF01).
# Source this file, then call e2e_lock_acquire / e2e_lock_release. flock does not exist on macOS, so
# the lock is a directory created with mkdir (atomic). The owner is the pid of the sourcing shell.
#
# Env:
#   RENDER_RIFF_E2E_LOCK=0            skip the lock (e.g. when you know no other e2e runs, or a stuck
#                                     lock must be bypassed; the vsync specs may then fail by contention).
#   RENDER_RIFF_E2E_LOCK_DIR          lock directory (default ${TMPDIR:-/tmp}/render-riff-e2e-lock/lock)
#   RENDER_RIFF_E2E_LOCK_TIMEOUT      max seconds to wait (default 2700 = 45 min)
#   RENDER_RIFF_E2E_LOCK_POLL         poll interval seconds (default 2)

_e2e_lock_dir() { echo "${RENDER_RIFF_E2E_LOCK_DIR:-${TMPDIR:-/tmp}/render-riff-e2e-lock/lock}"; }

# mtime of a path in epoch seconds. GNU stat first (on macOS `stat -c` fails; on Linux `stat -f` means
# something else, so the order matters). Empty when the path is gone.
_e2e_mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null; }

# Seconds a lock dir may exist without a pid file (the window between mkdir and the pid write).
_E2E_LOCK_PID_GRACE=10

# 0 when the lock dir has a live owner (or was created moments ago and has no pid file yet).
_e2e_lock_owner_alive() {
  local dir=$1 pid mt
  pid=$(cat "$dir/pid" 2>/dev/null)
  if [ -z "$pid" ]; then
    # Between mkdir and the pid write: alive unless the dir is older than the grace (crashed in between).
    mt=$(_e2e_mtime "$dir")
    [ -n "$mt" ] && [ $(($(date +%s) - mt)) -lt "$_E2E_LOCK_PID_GRACE" ] && return 0
    return 1
  fi
  kill -0 "$pid" 2>/dev/null
}

# Remove a lock whose owner is dead. Serialized by a second mkdir lock ("$dir.reap"): inside it the
# pid is read again and must still be the one the caller saw dead, so a lock another waiter just took
# over and re-created is never removed (a plain test-then-mv has that race).
_e2e_lock_reap() {
  local dir=$1 seen=$2 reap="$1.reap" mt cur
  if ! mkdir "$reap" 2>/dev/null; then
    # Another waiter is reaping. A reap lock left by a crashed waiter (older than 30 s) is removed.
    mt=$(_e2e_mtime "$reap")
    [ -n "$mt" ] && [ $(($(date +%s) - mt)) -ge 30 ] && rmdir "$reap" 2>/dev/null
    return 1
  fi
  cur=$(cat "$dir/pid" 2>/dev/null)
  if [ "$cur" = "$seen" ] && ! _e2e_lock_owner_alive "$dir"; then
    rm -rf "$dir"
  fi
  rmdir "$reap" 2>/dev/null
  return 0
}

# Acquire the lock; echo one waiting line when another live e2e holds it. Returns 1 on timeout.
e2e_lock_acquire() {
  [ "${RENDER_RIFF_E2E_LOCK:-1}" = "0" ] && return 0
  local dir timeout poll start=$SECONDS told=0 seen
  dir=$(_e2e_lock_dir)
  timeout=${RENDER_RIFF_E2E_LOCK_TIMEOUT:-2700}
  poll=${RENDER_RIFF_E2E_LOCK_POLL:-2}
  mkdir -p "$(dirname "$dir")" || return 1
  while :; do
    if mkdir "$dir" 2>/dev/null; then
      echo "$$" >"$dir/pid"
      pwd >"$dir/cwd"
      _E2E_LOCK_HELD=$dir
      return 0
    fi
    if ! _e2e_lock_owner_alive "$dir"; then
      # Dead owner: take over (one waiter at a time, see _e2e_lock_reap), then try the mkdir again.
      seen=$(cat "$dir/pid" 2>/dev/null)
      _e2e_lock_reap "$dir" "$seen" && continue
      sleep "$poll"
      continue
    fi
    if [ "$told" = 0 ]; then
      echo "e2e: 別の e2e が走っているので待つ (pid $(cat "$dir/pid" 2>/dev/null), $(cat "$dir/cwd" 2>/dev/null))"
      told=1
    fi
    if [ $((SECONDS - start)) -ge "$timeout" ]; then
      echo "e2e: ロック待ちが ${timeout} 秒を超えた (持ち主 pid $(cat "$dir/pid" 2>/dev/null), $(cat "$dir/cwd" 2>/dev/null))。"
      echo "持ち主の e2e が本当に走っているか ps で確認する。固まっていれば終了させる。ロックが残っているだけなら rm -rf '$dir'。"
      echo "ロックを使わず走らせるなら RENDER_RIFF_E2E_LOCK=0 （他の e2e と GPU を取り合い vsync budget の spec が落ちうる）。"
      return 1
    fi
    sleep "$poll"
  done
}

# Release only a lock this shell took (and still owns).
e2e_lock_release() {
  local dir=${_E2E_LOCK_HELD:-}
  [ -n "$dir" ] || return 0
  if [ "$(cat "$dir/pid" 2>/dev/null)" = "$$" ]; then
    rm -rf "$dir"
  fi
  _E2E_LOCK_HELD=
}

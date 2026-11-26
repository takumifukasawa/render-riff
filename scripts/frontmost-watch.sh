#!/usr/bin/env bash
# Focus-steal detector (T313): sample the frontmost macOS application every 50 ms while a command
# runs, then report the sample count and every change of the frontmost app.
#   bash scripts/frontmost-watch.sh -- <command> [args...]
#   exit code: the command's, or 3 when the command succeeded but the frontmost app changed.
# The sampler is one long-lived JXA process (NSWorkspace.frontmostApplication, refreshed by
# running its run loop for 50 ms per sample): spawning `lsappinfo front` per sample cannot keep
# a 50 ms cadence from an agent shell (100-250 ms jitter). No Accessibility permission needed.
# Do not touch the keyboard/mouse while it runs: a change you cause yourself counts as a steal.
set -u
[ "${1:-}" = "--" ] && shift
[ $# -gt 0 ] || { echo "usage: bash scripts/frontmost-watch.sh -- <command> [args...]"; exit 2; }
if [ "$(uname -s)" != "Darwin" ]; then
  echo "frontmost-watch: not macOS; running the command without sampling"
  exec "$@"
fi

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cat >"$dir/sampler.js" <<'EOF'
ObjC.import('AppKit');
ObjC.import('Foundation');
function run(argv) {
  const stop = argv[0];
  const fm = $.NSFileManager.defaultManager;
  const out = $.NSFileHandle.fileHandleWithStandardError;
  for (;;) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
    const a = $.NSWorkspace.sharedWorkspace.frontmostApplication;
    const line = a.isNil() ? '?\n' : a.processIdentifier + ' ' + a.localizedName.js + '\n';
    out.writeData($(line).dataUsingEncoding($.NSUTF8StringEncoding));
    if (fm.fileExistsAtPath(stop)) return;
  }
}
EOF
osascript -l JavaScript "$dir/sampler.js" "$dir/stop" 2>"$dir/log" &
sampler=$!
sleep 0.5 # a few samples of the "before" state

"$@"
rc=$?

sleep 1 # trailing samples: a late activation still counts
touch "$dir/stop"
wait "$sampler" 2>/dev/null

samples=$(wc -l <"$dir/log" | tr -d ' ')
distinct=$(uniq "$dir/log" | wc -l | tr -d ' ')
echo "frontmost-watch: samples=$samples (every 50 ms) start=[$(head -1 "$dir/log")]"
if [ "$samples" -lt 5 ]; then
  echo "frontmost-watch: sampler produced too few samples; cannot judge"
  exit 4
fi
if [ "$distinct" -le 1 ]; then
  echo "frontmost-watch: frontmost app never changed"
  exit "$rc"
fi
echo "frontmost-watch: frontmost app CHANGED $((distinct - 1)) time(s) (count x pid name):"
uniq -c "$dir/log" | sed 's/^/  /'
[ "$rc" -ne 0 ] && exit "$rc"
exit 3

#!/usr/bin/env bash
# Focus-steal + window-order detector (T313, T318): sample every 50 ms while a command runs
#   (1) the frontmost macOS application (activation / focus), and
#   (2) the owner of the topmost on-screen normal-layer window (window ORDERING: a window can be
#       ordered above the user's windows without its app ever becoming frontmost, e.g. by
#       BrowserWindow.showInactive(); (1) alone misses that).
# then report the sample count and every change of either.
#   bash scripts/frontmost-watch.sh -- <command> [args...]
#   exit code: the command's, or 3 when the command succeeded but the frontmost app or the
#   topmost window owner changed TO an Electron / RenderRiff process (other changes are reported
#   but do not fail: a notification or the user's own app can legitimately come up).
# The sampler is one long-lived JXA process (NSWorkspace.frontmostApplication and
# CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly), front-to-back, first window with
# layer 0, alpha > 0, at least 100x100 and overlapping a display; refreshed by running its run loop for 50 ms per
# sample): spawning `lsappinfo front` per sample cannot keep a 50 ms cadence from an agent shell
# (100-250 ms jitter). No Accessibility or Screen Recording permission needed (owner name/pid
# only, never window titles).
# Do not touch the keyboard/mouse while it runs: a change you cause yourself counts.
set -u
[ "${1:-}" = "--" ] && shift
[ $# -gt 0 ] || { echo "usage: bash scripts/frontmost-watch.sh -- <command> [args...]"; exit 2; }
if [ "$(uname -s)" != "Darwin" ]; then
  echo "frontmost-watch: not macOS; running the command without sampling"
  exec "$@"
fi

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cat >"$dir/sampler.js" <<'JXA'
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
ObjC.import('Foundation');
// Display rects in CG (top-left origin) coordinates, like kCGWindowBounds.
function displays() {
  const screens = $.NSScreen.screens;
  const h = screens.objectAtIndex(0).frame.size.height;
  const out = [];
  for (let i = 0; i < screens.count; i++) {
    const f = screens.objectAtIndex(i).frame;
    out.push({ x: f.origin.x, y: h - (f.origin.y + f.size.height), w: f.size.width, h: f.size.height });
  }
  return out;
}
function onSomeDisplay(x, y, w, h, ds) {
  return ds.some((d) => x < d.x + d.w && x + w > d.x && y < d.y + d.h && y + h > d.y);
}
function topWindowOwner() {
  const ds = displays();
  const ref = $.CGWindowListCopyWindowInfo(
    $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements,
    $.kCGNullWindowID,
  );
  const list = ObjC.castRefToObject(ref);
  const n = list.count;
  for (let i = 0; i < n; i++) {
    const d = list.objectAtIndex(i);
    if (d.objectForKey('kCGWindowLayer').js !== 0) continue;
    if (d.objectForKey('kCGWindowAlpha').js <= 0) continue;
    const b = d.objectForKey('kCGWindowBounds');
    const w = b.objectForKey('Width').js;
    const h = b.objectForKey('Height').js;
    if (w < 100 || h < 100) continue;
    // Ordered in but placed outside every display (background mode's off-screen window): covers
    // nothing, so it is not "on top".
    if (!onSomeDisplay(b.objectForKey('X').js, b.objectForKey('Y').js, w, h, ds)) continue;
    return d.objectForKey('kCGWindowOwnerPID').js + ' ' + d.objectForKey('kCGWindowOwnerName').js;
  }
  return '?';
}
function run(argv) {
  const stop = argv[0];
  const fm = $.NSFileManager.defaultManager;
  const out = $.NSFileHandle.fileHandleWithStandardError;
  for (;;) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
    const a = $.NSWorkspace.sharedWorkspace.frontmostApplication;
    const front = a.isNil() ? '?' : a.processIdentifier + ' ' + a.localizedName.js;
    const line = front + '\t' + topWindowOwner() + '\n';
    out.writeData($(line).dataUsingEncoding($.NSUTF8StringEncoding));
    if (fm.fileExistsAtPath(stop)) return;
  }
}
JXA
osascript -l JavaScript "$dir/sampler.js" "$dir/stop" 2>"$dir/log" &
sampler=$!
# Wait for the sampler's first sample (the JXA bridge can take >1 s to start cold), then a few
# more of the "before" state.
for _ in $(seq 100); do [ -s "$dir/log" ] && break; sleep 0.05; done
sleep 0.5

"$@"
rc=$?

sleep 1 # trailing samples: a late activation / ordering still counts
touch "$dir/stop"
wait "$sampler" 2>/dev/null

grep -v $'\t' "$dir/log" >"$dir/errors" # sampler errors (no tab) would otherwise look like samples
grep $'\t' "$dir/log" >"$dir/samples"
cut -f1 "$dir/samples" >"$dir/front"
cut -f2 "$dir/samples" >"$dir/top"
samples=$(wc -l <"$dir/samples" | tr -d ' ')
echo "frontmost-watch: samples=$samples (every 50 ms) start: frontmost app=[$(head -1 "$dir/front")] topmost window=[$(head -1 "$dir/top")]"
if [ "$samples" -lt 5 ]; then
  echo "frontmost-watch: sampler produced too few samples; cannot judge"
  sed 's/^/  sampler: /' "$dir/errors" | head -5
  exit 4
fi

ours='(Electron|RenderRiff|render-riff)'
bad=0
report() { # <label> <file>
  local distinct
  distinct=$(uniq "$2" | wc -l | tr -d ' ')
  if [ "$distinct" -le 1 ]; then
    echo "frontmost-watch: $1 never changed"
    return
  fi
  echo "frontmost-watch: $1 CHANGED $((distinct - 1)) time(s) (count x pid name):"
  uniq -c "$2" | sed 's/^/  /'
  # The first run is the "before" state; only a later run owned by us is a steal.
  if uniq "$2" | tail -n +2 | grep -Eq "^[0-9]+ $ours"; then
    echo "frontmost-watch: $1 changed TO an Electron/RenderRiff process"
    bad=1
  fi
}
report "frontmost app" "$dir/front"
report "topmost window owner" "$dir/top"
[ "$rc" -ne 0 ] && exit "$rc"
[ "$bad" -ne 0 ] && exit 3
exit 0

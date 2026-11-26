#!/bin/bash
# S08 scripted live capture (one human session, 60 s): Mac app with the capture debug view,
# Wi-Fi for t=0..30 s then USB (usbmux) for t=30..60 s, screenshots at t=10/25/40/55 s.
# Spoken cues (macOS `say`) tell the human what to show the rear camera:
#   0-15 s scene (textured, well lit)   15-30 s person 1-2 m away
#   30-45 s scene                       45-60 s person
# usage: scripts/live-capture-s08.sh <outdir> [usb-device-id=1]
set -u
out=${1:?outdir}; usb=${2:-1}; mkdir -p "$out"
dev=<device-id>
cd "$(dirname "$0")/../apps/desktop" || exit 1
xcrun devicectl device process launch --device "$dev" --terminate-existing dev.renderriff.capture >/dev/null 2>&1
sleep 4
log="$out/capture-run.log"
VITE_CAPTURE_LOG=1 VITE_CAPTURE_DEBUG_AUTOSHOW=1 VITE_CAPTURE_SCRIPT="wifi:30,usb:$usb:30" \
RENDER_RIFF_SHOTS="$out/wifi-scene.png@10000,$out/wifi-person.png@25000,$out/usb-scene.png@40000,$out/usb-person.png@55000" \
RENDER_RIFF_SHOT_QUIT_MS=6000 ELECTRON_ENABLE_LOGGING=1 npm run dev:bg > "$log" 2>&1 &
until grep -q "dev log: connecting" "$log"; do sleep 0.5; done
(say "Scene. Point the rear camera at the textured scene." ;
 sleep 13; say "Person. Person step in front, one to two meters." ;
 sleep 13; say "Scene again." ; sleep 13; say "Person again." ) >/dev/null 2>&1 &
sleep 66
pkill -f "render-riff/node_modules/electron/"; pkill -f "render-riff/node_modules/.bin/electron-vite"; sleep 2
echo "done: $log"

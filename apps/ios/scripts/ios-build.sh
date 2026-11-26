#!/usr/bin/env bash
# Usage: ios-build.sh sim|device
#   sim    iOS Simulator build, no signing (used by `harness check`).
#   live-sync  web build + `cap sync` with CAP_SERVER_URL (live reload; the ONLY mode that honours it), no xcodebuild.
#   device real iPhone build with automatic signing. Needs DEVELOPMENT_TEAM (your personal team ID)
#          and the Apple ID signed in under Xcode > Settings > Accounts. Not a harness check.
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:?usage: ios-build.sh sim|device|live-sync}"
if [ "$mode" = live-sync ]; then
  : "${CAP_SERVER_URL:?Set CAP_SERVER_URL=http://<mac-lan-ip>:5174 for live reload}"
  export RR_IOS_LIVE=1
else
  # Never let a leftover live-reload URL end up in a build (review sec#4).
  if [ -n "${CAP_SERVER_URL:-}" ]; then
    echo "ios-build.sh: WARNING: CAP_SERVER_URL is set but ignored for '$mode' (bundled UI). Use 'npm run ios:dev:live'." >&2
  fi
  unset CAP_SERVER_URL RR_IOS_LIVE
fi
npm run build --silent
npx cap sync ios >/dev/null
[ "$mode" = live-sync ] && { echo "synced with live reload -> $CAP_SERVER_URL (run 'npm run cap:sync' to go back to the bundled UI)"; exit 0; }
common=(-project ios/App/App.xcodeproj -scheme App -configuration Debug -derivedDataPath ios/DerivedData -quiet)
case "$mode" in
  sim)
    xcodebuild "${common[@]}" -destination 'generic/platform=iOS Simulator' \
      CODE_SIGNING_ALLOWED=NO build
    ;;
  device)
    : "${DEVELOPMENT_TEAM:?Set DEVELOPMENT_TEAM to your 10-char personal team ID (see apps/ios/README.md)}"
    xcodebuild "${common[@]}" -destination 'generic/platform=iOS' -allowProvisioningUpdates \
      DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM" build
    ;;
  *) echo "unknown mode: $mode (sim|device|live-sync)" >&2; exit 2 ;;
esac

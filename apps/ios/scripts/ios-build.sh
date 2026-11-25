#!/usr/bin/env bash
# Usage: ios-build.sh sim|device
#   sim    iOS Simulator build, no signing (used by `harness check`).
#   device real iPhone build with automatic signing. Needs DEVELOPMENT_TEAM (your personal team ID)
#          and the Apple ID signed in under Xcode > Settings > Accounts. Not a harness check.
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:?usage: ios-build.sh sim|device}"
npm run build --silent
npx cap sync ios >/dev/null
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
  *) echo "unknown mode: $mode (sim|device)" >&2; exit 2 ;;
esac

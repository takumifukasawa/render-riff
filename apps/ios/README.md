# apps/ios — RenderRiff Capture (iPhone sender)

Capacitor + Vite + React + Tailwind UI, an in-repo Swift plugin (`RcamCapture`), and an ARKit-independent
SwiftPM package (`CaptureCore`). Target device: iPhone 16 Pro only. Decisions: `docs/decisions/0004`, `0005`.

State: scaffold only. The plugin emits a fake heartbeat; ARKit capture (S02/S05) and the frame format
(`packages/frame-format-swift`, S03) are wired in later.

## Layout

- `src/` — web UI (target selector stub, Start/Stop, status panel). `src/rcam-capture.ts` is the TS side of the plugin.
- `ios/App/App/Plugins/` — `RcamCapturePlugin` (methods `start`, `stop`, `getStatus`; event `status`) and
  `RcamBridgeViewController` (registers the local plugin; app-local plugins are not auto-discovered).
- `CaptureCore/` — SwiftPM library + tests; `swift test` runs on the Mac. Consumed by the app target as a local package.
- Capacitor uses Swift Package Manager (no CocoaPods). `ios/App/CapApp-SPM` is managed by the Capacitor CLI.
- Bundle id `dev.renderriff.capture`. Info.plist declares camera, local network, Bonjour `_renderriff._tcp`, arm64.

## One-time setup (free Apple ID)

1. `npm ci` at the repo root.
2. Xcode > Settings > Accounts: add your Apple ID. A "Personal Team" appears.
3. Find the team ID (10 characters): Xcode > Settings > Accounts > select the team, or
   `security find-certificate -c "Apple Development" -p | openssl x509 -noout -subject` (the `OU=` field).
   `export DEVELOPMENT_TEAM=<team id>`.
4. Connect the iPhone by cable, unlock it, "Trust This Computer". Enable Settings > Privacy & Security > Developer Mode.
5. First install only: open `ios/App/App.xcodeproj` in Xcode once, select the App target > Signing & Capabilities,
   choose the Personal Team, and Run on the iPhone (registers the device and creates the profile).
   Then on the iPhone: Settings > General > VPN & Device Management > trust the developer app.
6. Free-account provisioning expires after 7 days; re-run the install to renew.

## Scripts (`cd apps/ios`)

| Script                     | What                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`              | Vite dev server on port 5174, bound to all interfaces (for live reload)                                              |
| `npm run build`            | typecheck + `vite build` to `dist/`                                                                                  |
| `npm run cap:sync`         | build + `cap sync ios` (copies `dist/` and `capacitor.config.json` into the app)                                     |
| `npm run ios:build:sim`    | web build + sync + `xcodebuild` for iOS Simulator, no signing (a harness check)                                      |
| `npm run ios:build:device` | same for a real device with `-allowProvisioningUpdates` and `DEVELOPMENT_TEAM` from env (not a check; needs signing) |
| `npm run swift:test`       | `swift test` for `CaptureCore`                                                                                       |

The device build product is `ios/DerivedData/Build/Products/Debug-iphoneos/App.app`. To install it from the CLI:
`xcrun devicectl device install app --device <name-or-udid> <path to App.app>` (`xcrun devicectl list devices`).
Run from Xcode (Cmd+R) for debugging.

## Live reload (UI changes without rebuilding native)

`capacitor.config.ts` reads `CAP_SERVER_URL`; nothing is hard-coded.

```sh
cd apps/ios
npm run dev                      # Mac: Vite on :5174
CAP_SERVER_URL=http://<mac-lan-ip>:5174 npx cap sync ios   # writes server.url into the app's capacitor.config.json
# build and run the app once (Xcode or ios:build:device); afterwards UI edits reload on the iPhone.
```

The iPhone and the Mac must be on the same network (cleartext http is enabled automatically for `http://` URLs).
Rebuild native only when Swift changes. Unset the variable and run `npm run cap:sync` to go back to the bundled UI
(do this before a standalone install: a leftover `server.url` makes the app blank without the dev server).

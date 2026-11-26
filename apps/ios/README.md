# apps/ios — RenderRiff Capture (iPhone sender)

Capacitor + Vite + React + Tailwind UI, an in-repo Swift plugin (`RcamCapture`), and an ARKit-independent
SwiftPM package (`CaptureCore`). Target device: iPhone 16 Pro only. Decisions: `docs/decisions/0004`, `0005`.

State (S05): streaming sender. ARKit (sceneDepth + personSegmentationWithDepth, fallback sceneDepth only) ->
frame-format v1 (`packages/frame-format-swift`, re-exported by `CaptureCore`) -> TCP listener on port **47800**,
advertised as Bonjour `_renderriff._tcp`. The Mac connects (Wi-Fi, or USB via usbmux to the same port).

## Streaming behaviour

- The listener runs while the app is in the foreground. One client at a time: a new connection replaces the old one.
- Capture starts/stops from the UI buttons or from the Mac (`start` / `stop` messages). Going to the background stops
  capture and closes the listener; it listens again on return to the foreground. The screen stays awake while capturing.
- Defaults: RGB JPEG 960x720 q0.7 (CoreImage on a background queue), depth 256x192 Float32, confidence u8,
  personMask u8 (0/255), 30 fps (every other ARKit frame). `config` changes rgb size/quality, fps (1-60) and personMask;
  `depthEncoding` other than `f32` is answered with an `error` (not implemented) and f32 is kept.
- Every frame carries `sessionId` (a new UUID each time capture starts) and a monotonic `frameId`.
- Send queue: control messages are never dropped; at most one frame waits (latest wins), two writes in flight.
  Queued frames are discarded on stop, settings change and ARSession failure.
- `ping` -> `pong` with t1/t2 (device-unix-ms). `status` goes to the Mac every second (fps, framesSent, framesDropped,
  personMaskSupported, thermalState, link). `link` = `usb` when the peer is loopback (usbmux), `wifi` on Wi-Fi.
- Only control/status cross the Capacitor bridge (`start`, `stop`, `getStatus`, `status` event); frames never do.

## Layout

- `src/` — web UI (target selector stub, Start/Stop, status panel). `src/rcam-capture.ts` is the TS side of the plugin.
- `ios/App/App/Plugins/` — `RcamCapturePlugin` (methods `start`, `stop`, `getStatus`; event `status`),
  `CaptureSession` (ARKit + encoding), `StreamServer` (NWListener + Bonjour + send queue) and
  `RcamBridgeViewController` (registers the local plugin; app-local plugins are not auto-discovered).
- `CaptureCore/` — ARKit-independent SwiftPM library + tests (plane packing, metadata builder, send queue, fps
  throttle, control/clock responder, port constants); `swift test` runs on the Mac. Depends on `FrameFormat`.
- `tools/stream-check.ts` — Node client that checks a running phone without the Mac app (see below).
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
| `npm run stream:check`     | connect to the phone over Wi-Fi, receive ~10 s of frames, validate, write previews (below)                           |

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

## Checking a running phone without the Mac app

Start the app on the iPhone (foreground; allow Local Network on first run), same Wi-Fi as the Mac, then:

```sh
cd apps/ios
npm run stream:check                      # finds the phone via dns-sd -B/-L _renderriff._tcp
npm run stream:check -- --host <phone-ip> # or the address shown in the app ("Listening on")
```

It sends `start` and pings, receives frames for `--seconds` (default 10), checks sections (rgb jpeg 960x720,
depth f32 / confidence / personMask 256x192), monotonic ids, one sessionId, fps ~30, at least `--min-frames`
(default 250), estimates the clock offset from pongs and the sentAt->arrival latency, then sends `stop`. One RGB JPEG
and depth / confidence / personMask PNG previews go to a temp dir (printed). Exit code 0 = PASS.
USB (usbmux) is checked with the Mac receiver (S04/S08), not by this tool.

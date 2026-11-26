# apps/ios — RenderRiff Capture (iPhone sender)

Capacitor + Vite + React + Tailwind UI, an in-repo Swift plugin (`RcamCapture`), and an ARKit-independent
SwiftPM package (`CaptureCore`). Target device: iPhone 16 Pro only. Decisions: `docs/decisions/0004`, `0005`.

State (S05): streaming sender. ARKit (sceneDepth + personSegmentationWithDepth, fallback sceneDepth only) ->
frame-format v1 (`packages/frame-format-swift`, re-exported by `CaptureCore`) -> TCP listener on port **47800**.
The Mac connects over USB (usbmux to the same port, default) or, only when enabled on the phone, Wi-Fi.

## Link policy (S12, decision 0006)

- **Default: USB only.** The listener binds `127.0.0.1:47800` (`requiredLocalEndpoint`), which is where usbmux connections
  arrive (PeerTalk listens on `INADDR_LOOPBACK` for the same reason). Wi-Fi and the CoreDevice link-local interface cannot
  reach it, and Bonjour is NOT advertised (no Local Network prompt needed for the default path).
- **"Wi-Fi (insecure)" switch** in the app UI (persisted in `UserDefaults`, key `dev.renderriff.capture.wifiEnabled`,
  default off). On: the listener is rebuilt on all interfaces (still serves loopback/USB) and `_renderriff._tcp` is advertised;
  the UI shows an amber "WI-FI IS ON (INSECURE)" banner and the status lists the active listeners. Off: back to loopback-only,
  Bonjour withdrawn, and a Wi-Fi client is dropped (a USB client stays). There is one listener at a time (an all-interfaces
  socket plus a loopback one on the same port would conflict).
- Status shows the current client's endpoint and link (`usb` = loopback peer, `wifi`).
- Pure logic (`ListenerPlan`, `LinkSettingsStore`, `LinkClassifier`) is in `CaptureCore/LinkPolicy.swift` with tests.
- Still single-client (a new connection replaces the old one); pairing, encryption and rejecting a second client are the
  deferred hardening in decision 0006.
- Fallback if a device test shows USB does not connect to the loopback-only listener: also bind `::1` or use
  `requiredInterfaceType = .loopback`. Do not fall back to all interfaces.

## Streaming behaviour

- The listener (loopback-only unless Wi-Fi is enabled, see Link policy) runs while the app is in the foreground. One client at a time: a new connection replaces the old one.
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
- Only control/status cross the Capacitor bridge (`start`, `stop`, `getStatus`, `setPreview`, `setWifiEnabled`, `status` event); frames never do.

## On-device preview

A native Metal view (`PreviewView`, an `MTKView`) sits BEHIND the Capacitor WKWebView. `RcamBridgeViewController` wraps
both in a black container; the web view is non-opaque with a clear background (and the web CSS background is transparent),
so the React UI floats over the preview, stays interactive, and uses semi-transparent panels. The preview is fed from the
SAME `ARSession` / `ARFrame` as the sender: `CaptureSession.didUpdate` hands each frame to `PreviewView.submit` (a lock plus
a store of the latest frame). No second session, no JPEG encode, no pixels over the bridge.

| Mode         | Shows                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `rgb`        | `capturedImage` (420f YCbCr -> RGB through `CVMetalTextureCache`), aspect-fill, landscape                                  |
| `depth`      | `sceneDepth.depthMap` (r32Float) in a Turbo colormap over `near..far` m; near = warm, far = cool; 0/NaN/inf = dark magenta |
| `mask`       | RGB with the person mask tinted pink at `maskAlpha` (needs `personSegmentationWithDepth`)                                  |
| `confidence` | `sceneDepth.confidenceMap`: 0 red, 1 yellow, 2 green                                                                       |
| `off`        | view hidden, `submit` returns immediately: no GPU work                                                                     |

- Plugin: `RcamCapture.setPreview({mode?, near?, far?, maskAlpha?})` (partial update; native clamps near to 0..9.9 m, far to
  near+0.1..10 m, alpha to 0..1; unknown mode rejects). `status.preview` carries the current values. Default `rgb`.
- Orientation: the camera is landscape-native; the shader maps viewport UV to image UV with the inverse of
  `ARFrame.displayTransform(for:viewportSize:)` (rotation + aspect-fill crop). Depth, confidence and segmentation share the
  image's orientation (identity mapping, `docs/references/arkit-iphone16pro.md`), so one UV serves all textures.
- **Landscape-only** (T314): `UISupportedInterfaceOrientations` (and `~ipad`) = LandscapeLeft + LandscapeRight; the web UI
  is laid out in two columns for the landscape viewport (iPhone 16 Pro: 874 x 402 CSS px, safe-area padding for the
  Dynamic Island and the home indicator). Projection is landscape, so the phone is held landscape.
- Stream orientation (stage 3): every frame carries `orientation` (UIInterfaceOrientation semantics) and `displayTransform`
  (`ARFrame.displayTransform(for:viewportSize:)` as `[a,b,c,d,tx,ty]`; viewport = the upright image size, so no crop), see
  `packages/frame-format/README.md` "Orientation". Pixels stay in sensor orientation; the Mac rotates. The orientation is read
  from `windowScene.interfaceOrientation` on the main thread (`RcamBridgeViewController`, on layout / transition) into an
  `OrientationSnapshot` (`CaptureCore/Orientation.swift`); the ARKit pipeline queue only reads the snapshot. Omitted until the
  first layout pass has run. This is a **hint only**: the rotation lock keeps the UI (and so this value) from following the
  phone (T310 recordings said `portrait` while held landscape), so the Mac derives the orientation from gravity in the
  camera pose and uses the metadata only without a usable pose (`docs/architecture.md` "Orientation source of truth").
- Cost model: draws happen on the main thread only when a new ARFrame arrived (`isPaused`, `setNeedsDisplay`, coalesced to
  one pending redraw). The pipeline queue only pays a lock + pointer store per frame, and only while the mode is not `off`;
  the send path (throttle, copy, encode queue, TCP) is untouched. At most one extra ARFrame is retained.
- The preview needs a running ARSession: it is empty until capture starts (Start button or the Mac's `start`), and blanks on
  stop. On the Simulator ARKit is unavailable, so the preview stays black (no crash).
- UI: segmented mode control, near/far sliders (depth) and alpha slider (mask), "Hide UI" (tap the screen to bring panels
  back).
- Pure, tested parts live in `CaptureCore/Preview.swift` (`PreviewMode`, `PreviewSettings` clamping, `PreviewMath`: turbo,
  depth/confidence colours, YCbCr, mask blend). The shader source in `PreviewView.swift` (`PreviewShader`) mirrors that math;
  change both together. The shader is compiled at runtime (no `.metal` build phase).

## Layout

- `src/` — web UI (target selector stub, Start/Stop, status panel). `src/rcam-capture.ts` is the TS side of the plugin.
- `ios/App/App/Plugins/` — `RcamCapturePlugin` (methods `start`, `stop`, `getStatus`, `setPreview`; event `status`),
  `CaptureSession` (ARKit + encoding), `PreviewView` (Metal preview), `StreamServer` (NWListener + Bonjour + send queue) and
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
| `npm run cap:sync`         | build + `cap sync ios` (copies `dist/` and `capacitor.config.json` into the app; always the bundled UI)              |
| `npm run ios:dev:live`     | build + sync with `CAP_SERVER_URL` (live reload; the only script that honours it, see below)                         |
| `npm run ios:build:sim`    | web build + sync + `xcodebuild` for iOS Simulator, no signing (a harness check)                                      |
| `npm run ios:build:device` | same for a real device with `-allowProvisioningUpdates` and `DEVELOPMENT_TEAM` from env (not a check; needs signing) |
| `npm run swift:test`       | `swift test` for `CaptureCore`                                                                                       |
| `npm run stream:check`     | connect to the phone over Wi-Fi, receive ~10 s of frames, validate, write previews (below)                           |

The device build product is `ios/DerivedData/Build/Products/Debug-iphoneos/App.app`. To install it from the CLI
(`xcrun devicectl list devices` shows the id):

```sh
xcrun devicectl device install app --device <id> ios/DerivedData/Build/Products/Debug-iphoneos/App.app
xcrun devicectl device process launch --device <id> --terminate-existing dev.renderriff.capture
```

The launch needs the iPhone unlocked. Run from Xcode (Cmd+R) for debugging.

The app starts in the USB-default link mode (loopback-only listener, no Bonjour). To use Wi-Fi (development on a trusted
network only), turn on the "Wi-Fi (insecure)" switch in the app; see "Link policy" above and decision 0006.

## Live reload (UI changes without rebuilding native)

`CAP_SERVER_URL` is honoured only by `npm run ios:dev:live` (it also sets `RR_IOS_LIVE=1`). `cap:sync` and
`ios:build:*` ignore it and print a warning, so an exported variable cannot leak a cleartext remote `server.url` into a
normal build. Nothing is hard-coded.

```sh
cd apps/ios
npm run dev                      # Mac: Vite on :5174
CAP_SERVER_URL=http://<mac-lan-ip>:5174 npm run ios:dev:live   # writes server.url into the app's capacitor.config.json
# build and run the app once from Xcode (ios:build:device would re-sync the bundled UI); afterwards UI edits reload on the iPhone.
```

The iPhone and the Mac must be on the same network (cleartext http is enabled automatically for `http://` URLs).
Rebuild native only when Swift changes. Run `npm run cap:sync` to go back to the bundled UI
(do this before a standalone install: a leftover `server.url` makes the app blank without the dev server).

## Checking a running phone without the Mac app

Enable the "Wi-Fi (insecure)" switch in the app first (the default listener is USB-only). Start the app on the iPhone
(foreground; allow Local Network on first run), same Wi-Fi as the Mac, then:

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

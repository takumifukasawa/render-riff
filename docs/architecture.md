# architecture — 境界と不変条件

<!-- 目的: エージェントが「どこに何を置き、何に依存してよいか」をリポジトリだけから推論できるようにする。
     実装の細部は縛らない。境界・依存の向き・データの検証点といった不変条件だけを書き、
     可能な限り機械的に強制する（リンタ・構造テスト）。強制手段が無い不変条件は「未強制」と明記する。 -->

## Map

| Path | Role |
|---|---|
| `apps/desktop/src/main` | Electron main: windows, IPC handlers, sketch files + watcher, compiler host (spawns the utility process), measure writer, packaged smoke |
| `apps/desktop/src/preload` | CJS, sandboxed. Exposes the fixed `window.api` (versions, compiler.compile, sketch.load/save/onExternalChange) |
| `apps/desktop/src/utility` | utilityProcess entries: `compiler.ts` (WASM compiler, compile requests) and `capture.ts` (iPhone receiver: discovery, links, queue; logic in `utility/capture/`) |
| `apps/desktop/src/shared` | Pure TS shared by main/preload/renderer: channels, protocol types, RevisionGate |
| `apps/desktop/src/renderer/src/engine` | WebGPU Engine (outside React): device, particle buffers, fixed layouts, compute + render, pipeline swap |
| `apps/desktop/src/renderer/src/editor` | CodeMirror 6 wrapper, GLSL language, diagnostics panel |
| `apps/desktop/src/renderer/src/live` | Apply controller (compile -> engine -> diagnostics), WGSL->GLSL mapping, metrics, measure, test hooks |
| `apps/desktop/src/renderer/src/stage3` | Stage-3 rendering. `camera/` = pure camera math (ARKit conventions, intrinsics projection + 16:9 fit, pose interpolation, free camera, transition, Camera uniform block; no React, no GPU). `view/` = the imperative camera-check view (own canvas on the Engine device). `Stage3View.tsx` = React shell |
| `apps/desktop/src/renderer/src/capture` | `CaptureSource` input seam (live + recorded over one frame port, NDI reserved), `CaptureControls`, dev frame logger |
| `apps/desktop/src/renderer/src/layout`, `look`, `styles` | Stage (overlay/split), operator panel, presets, `--vj-*` tokens |
| `crates/shader-compiler` | GLSL template assembly, Naga (=30.0.2) + vendored/patched WGSL writer recording the source map |
| `crates/shader-compiler-wasm` | wasm-bindgen exports (`compile`, `templateLayout`) |
| `packages/shader-compiler-wasm` | Built WASM (gitignored `dist/`) + Node loader |
| `packages/frame-format` | Wire format v1 source of truth (TS): length-prefixed messages, frame encode/decode, streaming reader, golden fixtures. Spec: `packages/frame-format/README.md`. `tools/`: fake iPhone sender + synthetic frames (dev/test only) |
| `packages/frame-format-swift` | Swift mirror of the wire format (SwiftPM `FrameFormat`, stdlib only) used by the iOS app |
| `apps/ios` | iPhone capture app: Capacitor 8 (SPM) + React/Tailwind UI, Swift plugin `RcamCapture`, `CaptureCore` SwiftPM package; the on-device preview is a native Metal view behind the transparent web view, fed from the sender's ARFrame, and never crosses the bridge |
| Stage-2 device port (constant) | iPhone listens on TCP **47800**, bound to loopback by default (usbmux), and on all interfaces + Bonjour `_renderriff._tcp` only while the phone's Wi-Fi (insecure) switch is on (decision 0006); the Mac connects (usbmux by default, Wi-Fi only when chosen). One constant per side: device `StreamPort` in `apps/ios/CaptureCore/Sources/CaptureCore/StreamController.swift`, Mac in the S04 receiver |

## Dependency direction

`crates/shader-compiler` -> `crates/shader-compiler-wasm` -> `packages/shader-compiler-wasm` -> `apps/desktop/src/utility` (runtime) and `shared` (types only).
Renderer reaches main only through `window.api` (preload). Renderer never imports `node:*` at runtime (type-only imports exist: see tech-debt).

## Invariants and how they are enforced

| Invariant | Enforcement | Status |
|---|---|---|
| Preload is CJS and sandboxed | `apps/desktop/src/main/preload-build.test.ts` | enforced |
| TS GPU layout mirrors the Rust template layout | `engine/layout.test.ts` vs `templateLayout()` | enforced |
| Patched WGSL writer output == stock naga output | `crates/shader-compiler` cargo test | enforced |
| No `backdrop-filter` in renderer styles | `styles/no-backdrop-filter.test.ts` | enforced |
| Only the latest revision's result/diagnostics surface | RevisionGate + apply-controller tests, e2e item 5 | enforced |
| Agents/tests never bring Electron to the front | `window-options.test.ts` (CLAUDECODE / RENDER_RIFF_BACKGROUND) | enforced |
| WASM lives outside app.asar in the package | `scripts/smoke-packaged.sh` | enforced |
| Capture: no duplicate frame ids across reconnect / link switch; bounded inbound queue (oldest frames dropped, control never); discovery not started at launch | `utility/capture/{session,forwarder,queue,service,e2e}.test.ts` | enforced |
| Capture: recording never stalls live forwarding (bounded async write queue); playback uses the live forwarder / port and decode path; clip format round-trips and recovers without footer | `utility/capture/{recorder,player,recording-e2e}.test.ts`, `packages/frame-format/src/recording.test.ts` | enforced |
| TS and Swift wire format produce identical bytes | golden fixtures decoded/encoded by both vitest and `swift test (FrameFormat)` | enforced |

## Deliberate freedoms

Implementation inside each module is free as long as the invariants hold.

## Dev / test flags (renderer, Vite env)

| Flag | Effect | Used by |
|---|---|---|
| `VITE_COMPILER_SMOKE=1` | Runs 5 compiles through the utilityProcess at startup and logs timings | manual check (T04) |
| `VITE_RENDER_RIFF_TEST_HOOKS=1` | Exposes `window.__renderRiffTest` (apply / diagnostics / underlines / readParticles) | E2E (T10) |
| `VITE_RENDER_RIFF_SELFTEST=1` | Implies test hooks and runs the scripted scenario in `live/dev-selftest.ts` (edit, Naga error, substitution tests, natural WebGPU errors, stale overlap, metrics) | manual end-to-end check |
| `RENDER_RIFF_BACKGROUND=1` (main-process env, not Vite); also implied when `CLAUDECODE` is set (Claude Code agent shells), unless `RENDER_RIFF_BACKGROUND=0` | Background launch: macOS accessory activation policy (no activation, no Dock icon), window created hidden then `showInactive()`, `backgroundThrottling: false`. Use `npm run dev:bg` | agents, self-test, E2E |
| `VITE_APPLY_METRICS=1` | Logs apply timing samples (`live/apply-metrics.ts`) | T09 |
| `VITE_CAPTURE_LOG=1` (+ `VITE_CAPTURE_TARGET=auto\|host[:port]\|usb:<id>[:port]`, default auto) | Injects `capture/dev-log.ts` into index.html (plugin in `electron.vite.config.ts`): connects and logs `[capture] frames= fps= lastId= ...` once a second from the frame MessagePort | manual capture check (S04) |
| `VITE_CAPTURE_DEBUG_AUTOSHOW=1` (+ `VITE_CAPTURE_TARGET`), `VITE_CAPTURE_DECODER=bitmap`, `VITE_CAPTURE_DECODER_BENCH=1`; main: `RENDER_RIFF_SHOT_PATH=<png>` `RENDER_RIFF_SHOT_DELAY_MS` | Opens the capture debug view at startup and connects; forces the createImageBitmap decoder; logs both JPEG decoders' ms once; saves `webContents.capturePage()` to the path then quits (`main/dev-screenshot.ts`, ignored when packaged) | manual capture-view check (S07) |
| `VITE_CAMERA_VIEW=1` (+ `VITE_CAPTURE_TARGET` to auto-connect, `VITE_CAMERA_VIEW_AUTOSWITCH_MS=N` to toggle phone/free every N ms) | Opens the stage-3 camera view at startup (`stage3/Stage3View.tsx`) | manual stage-3 camera check (T302) |

Renderer console output appears in the terminal only with `ELECTRON_ENABLE_LOGGING=1 npm run dev`. Source of truth for the hooks: `apps/desktop/src/renderer/src/live/test-hooks.ts`.

## Apply path (stage 1)

Editor Cmd/Ctrl+Enter -> `live/apply-controller.ts` (RevisionGate) -> `window.api.compiler.compile` (preload -> main -> utilityProcess, WASM reused) -> Naga diagnostics, or `Engine.applyCompute(wgsl, rev)` (getCompilationInfo + createComputePipelineAsync, swap at frame boundary, keep last good) -> WebGPU messages mapped back via the WGSL->GLSL map -> fragment UTF-16 ranges -> CodeMirror lint / diagnostics panel. Stale revisions are dropped at every await.

## Packaging (T11)

`npm run package:dir` builds the WASM, runs `electron-vite build` and `electron-builder --dir` (config: `apps/desktop/electron-builder.yml`; macOS arm64, unsigned, no notarization, no dmg). Output: `apps/desktop/dist/package/mac-arm64/RenderRiff.app` (under the gitignored, lint-ignored `dist/`).

- `app.asar` holds only `out/**` and `package.json` (all runtime deps are bundled by Vite).
- WASM + CJS glue live **outside** the asar, as an `extraResources` copy of `packages/shader-compiler-wasm/dist`: `RenderRiff.app/Contents/Resources/shader-compiler-wasm/{shader_compiler_wasm.js,shader_compiler_wasm_bg.wasm,package.json}`. `resolveWasmEntry()` (main/compiler-ipc.ts) uses `process.resourcesPath` when `app.isPackaged` and passes the path to the compiler utility as `--wasm-entry`. `RENDER_RIFF_WASM_ENTRY` overrides it.
- Sketches: dev uses `<repo>/sketches`; packaged uses `<userData>/sketches` (`~/Library/Application Support/RenderRiff/sketches`). The default sketch is created there on first load from the built-in `DEFAULT_ACCELERATION` constant (`main/sketch-files.ts`); the external-change watcher works on that directory the same way.
- Smoke: `RENDER_RIFF_SMOKE=1` (main-process env, runtime, same artifact as shipped) compiles the default sketch once through the real utility process, prints `[smoke] ok=... wgslLen=... wasm=<path>` and exits 0/1 without opening a window. `npm run smoke:packaged` (`scripts/smoke-packaged.sh`) packages, launches the binary directly with `RENDER_RIFF_BACKGROUND=1` and a throwaway `--user-data-dir`, and asserts ok=true, packaged=true and a WASM path under `Contents/Resources` and not in `app.asar`.

## Capture (stage 2, S04)

iPhone -> Mac stream (decision 0005, wire format `packages/frame-format/README.md`).

- **Port**: the iPhone app listens on TCP **47800** (`CAPTURE_DEFAULT_PORT`, `src/shared/capture.ts`); Bonjour type `_renderriff._tcp` (`CAPTURE_BONJOUR_TYPE`) is advertised only while Wi-Fi is enabled (see Link policy). The Mac always connects.
- **Link policy** (decision 0006, S12): USB (usbmux) is the default. The phone listens on `127.0.0.1:47800` only (what usbmux reaches) and does not advertise Bonjour; Wi-Fi (all-interfaces listener + Bonjour) exists only behind the persisted "Wi-Fi (insecure)" switch (default off, UI banner while on). On the Mac `auto` = USB only, with no silent Wi-Fi fallback; Wi-Fi is used only for an explicit `wifi` / host:port / candidate target. Invariant: **Wi-Fi listener off by default**, enforced by `ListenerPlan` / `LinkSettings.defaults` (CaptureCore `LinkPolicyTests`), `StreamServer` taking its spec only from the plan, and Mac `session.test.ts` / `e2e.test.ts` (auto never dials Wi-Fi).
- **Process layout**: main spawns one capture utility (`src/utility/capture.ts`) via `main/capture-host.ts` (compiler-host pattern: respawn with backoff, crash cap, then "unavailable" until `restart()`; after a respawn the renderer gets a new frame port and the last connect target is re-applied). Requests `list / connect / disconnect` go renderer -> preload (`window.api.capture`) -> main (`guardedHandle`, `assertCaptureTarget`) -> utility (parentPort). Status: utility -> main -> `capture:status` (state changes immediately, stats every 500 ms).
- **Frames**: per renderer load main creates a `MessageChannelMain`, gives one end to the utility (`frame-port` message) and the other to the preload (`capture:port`), which hands it to the main world with `window.postMessage(CAPTURE_PORT_TAG)` once the page called `requestFramePort()`. The utility posts `{type:'frame', frameId, receivedAt, clockOffsetMs, payload: ArrayBuffer}`; the renderer decodes it with `decodeFramePayload` (sections are views, no copy) and acks. `MessagePortMain` can only transfer ports, so the payload is copied once into an exact-size ArrayBuffer and serialised once across the process boundary.
- **Queue** (`utility/capture/forwarder.ts`): at most 2 frames in flight to the renderer (credit = ack); waiting frames sit in a `BoundedQueue` of 2 that drops the **oldest frame**; control messages (device status / error) are never dropped.
- **Links** (`utility/capture/link.ts`): `CaptureLink` = one socket + `MessageReader`. TCP (`net.connect`, Wi-Fi/LAN/localhost) or USB through our own usbmuxd client (`usbmux.ts`: plist protocol v1 over `/var/run/usbmuxd`, ListDevices / Listen / Connect with the port in network byte order; after Connect the socket is a raw pipe). XML plist codec is in-repo (`plist.ts`, small subset, no XML DOM dependency).
- **Discovery** (`discovery.ts`): usbmuxd Listen (USB only, re-subscribes if usbmuxd restarts) and `bonjour-service` browsing. Starts on the first `list()` or non-tcp `connect()`, not at launch (mDNS can raise the macOS Local Network prompt).
- **Session** (`session.ts`): `auto` tries USB devices whose port answers and nothing else (no Wi-Fi fallback; with no device the error says to connect by USB or enable Wi-Fi on the phone and pick Wi-Fi); `wifi` uses Bonjour addresses (routable IPv4 first). Link loss or 3 s without bytes -> redial with backoff 250 ms .. 3 s. Sends `start` on connect, `ping` every 1 s; offset/RTT from `estimateClockOffset` over the last 16 pongs; latency = receive time - (sentAt - offset).
- **No duplicate frames**: a frame id not newer than the last forwarded one is dropped (`duplicatesDropped`). Phone-app restarts are detected by `meta.sessionId` (optional, S05): a new sessionId resets the id sequence, the same sessionId never does. Without a sessionId (older app) the old heuristic applies: an id more than 30 below the last one is accepted as a restart.
- **Input seam** (`renderer/src/capture/capture-source.ts`): renderer code consumes `CaptureSource` (`onFrame({meta, sections, source, receivedAt, clockOffsetMs})`). Kinds are explicit in `shared/capture.ts` (`CaptureInputKind = 'live' | 'recorded' | 'ndi'`) with one selector `createCaptureSource(kind, hub)`; `ndi` is reserved (adding it = one more implementation there; revisit conditions: decision 0005). Live and recorded share the single frame MessagePort: the utility tags frames `source`, a `PortHub` owns the port and acks every frame once, and both sources use the same decode code. The port is single-consumer, so every renderer module gets its source from `renderer/src/capture/shared-sources.ts` (`getCaptureSource('live' | 'recorded')`, one hub per window) and never calls `requestFramePort` / `createLiveCaptureSource` itself.
- **Recording** (S06, `utility/capture/recorder.ts`, format: `packages/frame-format/README.md` "Recording (.rrclip)"): `window.api.capture.startRecording({maxSeconds=60}) / stopRecording()`. The utility appends each received FRAME message verbatim to `<userData>/recordings/<ISO timestamp>.rrclip` and writes a footer index on stop (an interrupted clip is recovered by scanning). `push()` is synchronous; disk writes run in one async drain loop behind a 48 MiB bounded queue, so a slow disk never delays live forwarding (frames that do not fit are counted in `droppedToDisk`). Auto-stops at `maxSeconds`. Status (`CaptureStatus.recording`) rides the normal status push.
- **Playback** (S06, `utility/capture/player.ts`): `listRecordings() / play({file, loop}) / stopPlayback() / pausePlayback / seekPlayback`. Playback runs **in the utility** and pushes frames into the same `FrameForwarder` and MessagePort as live (tag `source: 'recorded'`), paced by the `timestamps.arkit` deltas, so the renderer decodes them through the identical path; this is why it is not a renderer-side file reader. While a clip plays, live frames are not forwarded (still recorded if recording). Loops repeat the frame ids (the receiver dedup applies to the live link only). `CaptureStatus.playback` carries index / count / loops. File names are validated (`RECORDING_FILE_RE`) in main and the utility.
- **Operator controls**: `renderer/src/capture/CaptureControls.tsx` (Record / Stop with elapsed time, clip list, Play / Loop / Stop), mounted in `App.tsx`. Dev check: `VITE_CAPTURE_LOG=1 VITE_CAPTURE_RECORD_SECONDS=5 npm run dev:bg` against `node scripts/fake-sender.mjs` records 5 s, then loops the clip and logs the `recorded` source.
- **Debug view + playback** (S06/S07 integration): `capture/view/source.ts` `getDebugSource()` merges `getCaptureSource('live')` and `getCaptureSource('recorded')` (same hub, one `requestFramePort`); the view shows `frame.source` in its text block and a "live paused during playback" line while `CaptureStatus.playback.active`. App code never creates its own source.
- **Without an iPhone**: `node scripts/fake-sender.mjs [--port N --fps N --no-bonjour --drop-after N --overlap N --clock-skew MS]` (source `packages/frame-format/tools/fake-sender.ts`, also used by `utility/capture/e2e.test.ts`). USB smoke: `node scripts/usbmux-list.mjs [--watch]`.

### Capture debug view (S07)

- **What**: operator-layer panel (Tailwind, `renderer/src/capture/view/`), toggled with Cmd/Ctrl+Shift+D or the operator-panel button; never part of the audience overlay. Shows RGB, depth colormap (+ legend, adjustable near/far, invalid depth = dark magenta), confidence (red/amber/green for 0/1/2), person mask standalone and as an alpha overlay on RGB, a camera-axes gizmo, and text (frameId, sessionId if the sender provides one, tracking, intrinsics + reference size, cameraToWorld translation, fps received, decode ms, latency, dropped counts). Minimal connection bar (list / manual target / Connect / Disconnect / status line).
- **Structure**: `debug-view.ts` is the imperative controller (`show()` / `hide()`); `CaptureDebugView.tsx` is the small React shell, mounted only while open. `LatestScheduler` keeps only the newest frame (replaced frames are counted as view-skipped; at most one frame in processing, no backlog). Latency = `receivedAt - (sentAt - clockOffsetMs)` (offset = device - Mac clock; null until the first pong).
- **GPU**: depth only (`depth-gpu.ts`: r32float texture + `textureLoad` shader, WGSL `turbo` mirrors `colormap.ts`). It uses the Engine's device (`Engine.getDevice()`), no second device. Hidden = unsubscribed from the source, scheduler stopped, texture/buffer destroyed and canvas unconfigured: zero GPU work (`debug-view.test.ts`).
- **JPEG decode**: WebCodecs `ImageDecoder` is the default (fallback `createImageBitmap` when absent). Measured in the app (Electron 45, M-series Mac, decode only): 256x192 fake frame 0.12 ms vs 0.70-1.2 ms; synthetic 1920x1440 (400 KB) 3.65 ms vs 5.87 ms. Re-measure with real iPhone frames via `VITE_CAPTURE_DECODER_BENCH=1`.
- **Source**: `capture/view/source.ts` keeps one live `CaptureSource` per window (the frame port has one consumer).

## MIDI (stage 3, T303)

- **Input**: `renderer/src/midi/` (`MidiInput`, singleton via `getMidi()`). Web MIDI (`navigator.requestMIDIAccess({sysex:false})`) in the renderer; works on macOS and Windows. CC messages (status 0xB0..0xBF) are normalized (`value/127`) into 16 slots, the uniform `midi[16]`. Hot-plug: `access.onstatechange` rescans, handlers attach to every connected input, so unplug/replug keeps working; slot values persist across replug.
- **Permission**: main installs `main/midi-permission.ts` on the default session: plain `midi` only (never `midiSysex`), only for the app's own origin (dev server URL or the packaged `file://` page); every other permission is denied.
- **Mapping**: 16 slots, each bound to `(channel, cc)` or unbound. Default is KORG nanoKONTROL2 scene 1 (ch1): knobs CC 16..23 -> slots 0..7, faders CC 0..7 -> slots 8..15. Learn: click a slot in the operator MIDI panel, then move a control; binding a CC that another slot holds moves it. Persisted as JSON (`{version:1, slots}`) in renderer `localStorage` key `render-riff.midi.mapping.v1` (chosen over a preload file API: tiny, per-app origin, no IPC surface); garbage or missing -> default.
- **Engine feed**: `Engine.setMidiSource(() => slots)`; `writeParams` copies the 16 values into the Params uniform every frame (`getMidi()` wires it). No source = zeros (stage-1 behaviour).
- **Lanes**: `onMidiSlots(cb)` (`midi/index.ts`) fires on every slot change with the shared `Float32Array(16)` (read-only; copy if retained). Throttle bindings (T304) subscribe here.
- **Operator UI**: `midi/MidiPanel.tsx` (device name, 16 meters that double as learn buttons, reset to default) mounted in `OperatorPanel`. Tests use a fake `MIDIAccess` (`midi-input.test.ts`); no hardware needed.

## Stage-3 camera (T302)

Code: `renderer/src/stage3/camera/` (math, vitest) and `renderer/src/stage3/view/` (check view).

- **Conventions, one place** (`camera/conventions.ts`): renderer world space = ARKit world space (right-handed, +Y up, metres), view space = ARKit camera space (looks down -Z), so `cameraToWorld` from the wire is used as is (column-major = WGSL `mat4x4f`). The only conversion is to WebGPU clip space (depth 0..1, w = -z_view) and image uv (top-left) <-> NDC (`ndc = (2u - 1, 1 - 2v)`). No other module flips axes. Frames whose `conventions` differ are rejected (`assertArkitConventions`).
- **Projection** (`camera/projection.ts`): capture projection from intrinsics (pixels of `referenceWidth x referenceHeight`) then the orientation clip transform then the output fit: `proj = Fit * Orient * P_sensor`. Output is 16:9; `crop` (default) fills and crops the 4:3 image (offset -1..1 along the cropped axis, +1 = top), `letterbox` shows bars. The background pass samples the RGB with the inverse chain, so a world point and its RGB pixel always land on the same output pixel (tested for crop/offset/letterbox/portrait).
- **Orientation seam**: `UvAffine` (display uv -> sensor uv, row-major 2x3, `CameraRig.uvTransform`, identity = sensor-native landscape). `Stage3View` takes `uvTransformFor(meta)` and sets it per frame; T301's `orientationUvTransform(meta)` (`shared/orientation.ts`) has this shape and is passed there.
- **Rcam4 unprojection**: `captureInvProj` float4: `s = (uv - .5) * 2; p.xy = s * invProj.xy + invProj.zw; camera point = (p.xy * d, -d); world = captureCameraToWorld * point` (uv top-left; -d because the view looks down -Z, unlike Unity).
- **Rig** (`camera/camera-rig.ts`): modes `phone` (pose interpolated between the last two capture poses by ARKit time, rendered one capture interval behind the newest; resets on a timestamp that does not advance or a gap > 0.25 s) and `free` (orbit / pan / zoom, FOV 40). Switch: linear weight 1 -> 0 in 2 s (to free) and 0 -> 1 in 0.5 s (back), reversible mid-way; the camera blends with smoothstep(weight) (pose slerp + projection lerp). `firstPersonWeight` (eased) is exported for later passes to fade the background. The first switch to free frames the phone (target 1.5 m ahead, eye behind/above); F re-frames.
- **Uniform block** (`camera/uniforms.ts`, 416 bytes): `viewProj, view, invView, proj, captureCameraToWorld, captureInvProj, fit, uvRow0/1, nearFarSize (near, far, out w, out h), misc (firstPersonWeight, mode, hasCapture)`. Later passes paste `CAMERA_WGSL` and bind one buffer; offsets are tested against the WGSL field order.
- **Check view** (`view/stage3-view.ts`): own canvas on the **Engine device** (no second device), mounted in the Stage visual slot **over** `EngineView` only while open (Cmd/Ctrl+Shift+3, or `VITE_CAMERA_VIEW=1`); closed = no subscription, no GPU resources. The stage-1 Engine keeps running underneath (the stage-3 canvas is opaque); stage-1 E2E and editor are untouched. Passes: RGB background fitted to the largest 16:9 rect in the slot (faded by `firstPersonWeight`), ground grid (y = 0) + world axes + capture frustum (fades in as the view leaves first person), and a test pattern of 128x96 depth points unprojected with the Rcam4 math (person mask magenta, else cyan): in the phone view they must sit on the RGB they were measured at. Capture frames are latest-only; pose, RGB and depth of one frame go live together after the JPEG decode.
- **Keys**: V (when the editor / a text field does not have focus) or Cmd/Ctrl+Shift+V (always) switches phone / free. Free camera: drag = orbit, right-drag or Shift+drag = pan, wheel = zoom, W/S dolly, A/D orbit, Q/E down/up, F re-frame. Mouse input reaches the canvas only where the editor overlay does not cover it (use split layout, Cmd/Ctrl+Shift+L).
- **Dev check**: `node scripts/fake-sender.mjs --no-bonjour` and `VITE_CAMERA_VIEW=1 VITE_CAPTURE_TARGET=127.0.0.1:47800 VITE_CAMERA_VIEW_AUTOSWITCH_MS=6000 RENDER_RIFF_SHOTS=/tmp/phone.png@5000,/tmp/free.png@10000 npm run dev:bg`.

## Planned: separate debug / projection windows
- A dedicated debug window (and later the projection window) is expected. Keep capture consumption per window: main hands each window (page load) its own frame port; within a window all consumers share one hub (`renderer/src/capture/shared-sources.ts`). Do not introduce app-global renderer singletons that assume a single window.

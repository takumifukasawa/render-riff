# Stage 4: own render pipeline (4a look foundation -> 4b lit -> 4c SDF)

- Started: 2026-11-27
- Status: in progress (4a)
- Related: docs/spec/lidar-livecoding.md 段階4, docs/decisions/0010, 0011, references/multiwindow-webgpu-spike.md (S401), references/stage4-probes-s402.md (S402), references/look-gap-limixer-rcam4.md. Detailed design draft (v2) and its review live in the private notes folder (they quote PaleGL, a private repo).

## Goal
4a: one host (device + frame loop) for stage 1 and stage 3, a declarative render graph, linear HDR, bloom, ACES, grade stage, emissive HDR, scene view + game view, live editing of `grade()` and of whole fragment passes, failure recovery, then the output/editor window split. 4b: hybrid deferred lighting + one directional shadow. 4c: object-space raymarched SDF objects. Decisions: decisions/0011.

## Acceptance (4a unless noted)
Measurement: M4 Pro, built-in 120 Hz display, render resolution 1920x1080, synthetic demo clip, 5 s warm-up then 30 s, background mode. GPU time = frame span (submit -> GPU done), not the sum of per-pass timestamps (S402).

| # | Condition | How |
|---|---|---|
| A1 | HDR kept: an emissive 4.0 pixel reads 4.0 +-1% in the scene target | debug tap readback, 256x144 |
| A2 | Bloom: (i) below threshold output = input +-1/255, (ii) impulse 90%-energy radius grows monotonically with spread, (iii) added energy linear in intensity (+-2%), (iv) NaN/Inf input -> all output finite | readback + vitest CPU reference |
| A3 | Tonemap: inputs 0 / 0.18 / 1 / 10 / 100 match the CPU ACES fit +-1/255 | full-screen readback |
| A4 | (4b) Shadow mask IoU >= 0.9 against a CPU mask (2 px border excluded) | readback + script |
| A5 | (4c) SDF sphere is hidden by nearer real depth and hides the wall behind | like the stage-3 occlusion test |
| A6 | Budget: 3 lanes + bloom + tonemap, game view, 1080p: frame interval p95 <= baseline row (stage 1 alone, same run) + 0.5 ms; 0 intervals over 2 vsync in 30 s; GPU busy time (compute + post, GPU timestamps) <= half a frame (4.2 ms at 120 Hz). Frame span is recorded but not judged (it includes vsync waiting). Scene view open (960x540, half rate) as a separate row, judged on the game view's interval. Measured at low machine load | `npm run measure:budget` stage-4 version |
| A7 | Apply latency: apply -> first frame with the new pipeline p95 <= N ms (20 runs, N filled per slot kind); no interval over 2 vsync during the swap; errors map to GLSL lines; both slot mode and full-pass mode | e2e |
| A8 | Stage-1 and stage-3 e2e green (thresholds changed on purpose in the linear step come with a diff list) | `harness check --full` |
| A9 | Focus: e2e wrapped in `frontmost-watch.sh` shows 0 frontmost / topmost changes; human checklist for the projector placement | script + human |
| A10 | Look comparison sheet vs LiMixer (fixed clip times x fixed params), user sign-off, residuals classified PIPELINE / EFFECT in this log | human |
| A11 | (after split) Editor busy loop 200 ms/s for 10 s -> output frame-interval p95 changes < 1 ms, 0 intervals over 2 vsync | Playwright, 2 pages |
| A12 | (after split) Editor reload: output frame counter keeps advancing, params unchanged | Playwright |
| A13 | Failure: NaN-producing `grade()` does not break the whole frame; `device.destroy()` -> drawing resumes from last-good without restart (<= 2 s); panic action bypasses post + user code / blacks out | e2e |

## Tasks (dependency order)

| # | Task | Depends | Status | Model |
|---|---|---|---|---|
| T401 | shader-compiler: vertex/fragment stages if missing, slot host templates with explicit-LOD sampling helpers, Tint probe set ("naga ok / Tint rejects") compiled in e2e with errors on GLSL lines, re-run on Electron update | - | done | sonnet |
| T402 | `packages/render-graph`: resource declaration + allocation, linear execute, queue list, per-pass timers + frame span, debug tap readback, graph JSON, multi-view (a view = camera + resolution scale + which passes), example + vitest | - | done | opus |
| T403 | Integrated host (one window): device + frame loop out of Engine, TimeSkipper (render, time-based) + TimeAccumulator (simulation, fixed dt, catch-up <= 2), one command/event interface for editor -> engine (in-process transport), no visual change | - | done | opus |
| T418 | `packages/scene`: flat entity/component types (state) + behaviour registry per component type (start / fixedUpdate(dt) / update(time)), example + tests; dep-direction check | - | done | sonnet |
| T404 | Migration 1b: existing passes on the graph, pixel-identical; render resolution param (720p/1080p/4K/native) + letterboxed canvas blit | T402, T403 | done | opus |
| T405 | Migration 1c: linear HDR target, capture linearisation (CaptureTextures contract), encode pass, overlay/hud queues, list of changed looks + intended e2e threshold updates | T404 | done | opus |
| T406 | VFX: compute node + per-queue draw hooks (transparent first), emissive HDR on output blocks | T405 | done | sonnet |
| T407 | Bloom (decision 0011 #17) + tonemap (enum) + grade stage frame, NaN/Inf guard, CPU reference vitest (A1-A3) | T405 | done | opus |
| T408 | Look comparison sheet vs LiMixer (A10) -> feedback into T407 and the effect fix list | T406, T407 | todo | human |
| T409 | Live editing: `grade()` slot + Recolor/Blackout/Vignette/CA/LUT params; full fragment-pass mode (scene source or post stage; time, resolution, previous frame, capture, params) | T401, T407 | done | sonnet |
| T410 | Failure modes (A13): device-lost recovery, panic action, fallback blit, atomic multi-pipeline swap, last-good persistence | T407 | done | sonnet |
| T421 | Scene view: second view on the same pipeline (lower res, half rate, post toggle), free-camera input, rendered into a monitor child window; game view monitor window | T404 | done | opus |
| T411 | Window split: output page + editor page, transport -> MessagePort, MIDI + capture on the output side, test hooks split (A11, A12) | T403, T410 | done | opus |
| T412 | Output window placement (decision 0011 #5) + human checklist (A9) | T411 | done (human checklist pending) | sonnet + human |
| T413 | Budget measurement stage-4 version (A6), projector row | T407, T411 | done | sonnet |
| T422 | Convert remaining classes to plain data + functions (packages first: gpu-pass, vfx, field, params, render-graph, scene; then apps/desktop), behaviour unchanged | T411 | done (part 1 d9b0857, part 2 merged) | sonnet |
| T423 | Output window: draggable in windowed mode (hidden title bar, drag strip + traffic lights only when windowed), manual borderless fullscreen toggle on the current display (key + panel button), decision 0011 #5 amendment; e2e: background mode stays off-screen, no focus change | T412, T422 | done (human checklist 17-24 pending) | sonnet |
| T424 | Budget script judges the revised A6 (interval vs baseline row, over-2-vsync, GPU busy), re-measure | T423 | done | sonnet |
| R401 | Review fixes, output engine side: device-restore re-applies last-good lane/field sources (concurrency F4, confirmed); applies during device loss wait for recovery (F2); last-good restore does not overwrite newer user applies (F3); failed passes re-enabled on re-apply / panic off (completeness); last-good also saves LUT path + resolution preset; paramState read before save/close; dev.measure only in dev builds; crash-loop breaker for last-good restore; monitors refused/closed while stage-3 view is closed | review | todo | opus |
| R402 | Review fixes, main/IPC side: placer disposed when the output window is recreated (concurrency F1); role-aware IPC (editor cannot call output-only APIs); windowed rect upper bound; sketch read size cap; LUT watch limit; output closed / reloading -> editor told, pending requests rejected with timeout | review | todo | sonnet |
| R403 | Review fixes, tests + docs: A7 test asserts p95/N and swap intervals; A13 test with a NaN `grade()`; A11 threshold 2 vsync; capturePage not-black smoke per window; tonemap provenance (Hill ACES MIT, Narkowicz, Khronos PBR Neutral Apache-2.0) in code + THIRD_PARTY_NOTICES; decision 0011 #24 + spec A6 rewritten; budget doc wording (loaded, GPU busy partial); A9 full e2e under frontmost-watch; vfx README; native preset wording | review | todo | sonnet |
| R404 | Review fixes, UI/params: post params reachable from the operator panel and listed as MIDI targets (not bound by default); LUT path input controlled; per-pass GPU time + frame span in the HUD; unused protocol messages removed or sent, docs aligned; T422 dead code removed | R401 | todo | sonnet |
| F402 | Flaky e2e: stage3 M3 (world-persistent particles) and T406 emissive (max ratio near its 1.3x threshold), sketch-files 'external save once' under load; fix the timing/sampling, not the assertions | T421 | done | sonnet |
| T419 | Dynamic resolution (opt-in, viewport-only, hysteresis) | T404 | backlog-4a | sonnet |
| T420 | FXAA param (default off until compared) | T407 | backlog-4a | sonnet |
| T414 | (4b) G-buffer layout + deferred lighting, light buffer, PBR-lite BRDF (WGSL), `surface()` slot, background as unlit id, lit voxels | T406, T409 | todo | opus |
| T415 | (4b) Directional shadow, A4 | T414 | todo | sonnet |
| T416 | (4c) SDF: proxy box + march template + `map(p)` writing the G-buffer, real-depth early-out measurement, shadow, A5 | T401, T415 | todo | opus |

Parallel batches: {T401, T402, T403, T418} -> T404 -> {T405, T421} -> {T406, T407} -> {T409, T410, T408} -> T411 -> {T412, T413}. Worktrees via Orca CLI, each with its own Cargo target.

## Decision log
- 2026-11-27: grilling on draft v2 settled 4a (decisions/0011). Changes from the draft: scene view + game view (UE-like) instead of "one view blitted to N canvases"; full fragment-pass live-coding mode next to function slots; TimeSkipper / TimeAccumulator time model; native resolution preset + per-view scale + opt-in dynamic resolution; bloom as Kawase multi-resolution Gaussian in mips (no URP code); hybrid deferred for 4b (object-space raymarching, SSAO/SSR) instead of forward; scene data = state (entities/components) separate from behaviours (PaleGL actor/behaviour split).
- 2026-11-27: 4b/4c settled: lighting ported from PaleGL (decision 0012) with the Smith k / x PI fixes, cube-mip IBL for now behind a swappable ambient interface; shadow as a swappable provider (single map first, CSM later, the author may write CSM / motion blur themselves: every built-in pass uses the same Pass API, previous-frame camera matrices in frame uniforms, a velocity slot in the G-buffer); VFX compute once + per-queue draw hooks (G-buffer, transparent, shadow) + emissive; SDF in two modes (object-space proxy boxes and screen-space full-screen march), both writing G-buffer + depth with real-depth early-out.
- 2026-11-27: FXAA / fog provenance confirmed (catlikecoding MIT-0 code, Simon Rodriguez blog, NVIDIA white paper; fog from KAYAC blog, hiryma/UnitySamples, a third party's Hatena blog): re-implement from the algorithms.

- 2026-11-27: T401: slot templates are written in GLSL (one naga compile, one span map); the WGSL library (bloom, tonemap, encode, BRDF) stays WGSL as decided. Bind group 0 contract for fragment passes and the Tint probe list: docs/references/tint-probes.md (`npm run test:tint-probes -w @render-riff/desktop` after Electron updates).

- 2026-11-27: T402 queue order is opaque < background < transparent < overlay < post < encode < hud (background after opaque, as in stage 3, because it writes frag_depth). T403: device + loop live only in host/render-host.ts; UI talks to the engine only through host/protocol.ts (a test fails on .tsx value-imports of engine modules). Follow-ups: per-step simulation dispatch moves to T406 (compute node); the two clocks (stage-3 rAF clock vs host elapsed) are unified in T404.

- 2026-11-27: T404: RenderHost owns one RenderGraph (scene / depth / external output, present last); native preset is pixel-identical (maxDiff 0), 1080p default letterboxes. Follow-ups: the Engine compute still has its own submit (merge in T406); measure-budget frame times now include stage 1's draw (T413).
- 2026-11-27: T405: scene = rgba16float linear; capture RGB linearised by an rgba8unorm-srgb view (not a shader decode); `encode` (clamp + hand-written OETF) -> `encoded` (canvas format) -> `hud` -> `present` (own last queue). sRGB-authored constants linearised; weights (alpha, gain, additive 0.08, Lambert) now act in linear (expected looks: brighter cube shading / blended lines / sparse additive particles, softer additive overlaps). e2e thresholds: none changed (M1/M2/M3/T315/T316/stage 1 green as before); structural updates only (pass lists gain `encode`, native pixel identity compares `encoded` instead of `scene`); added A1 + capture round-trip + encodeMaxDiff <= 1.
- 2026-11-27: T407: post = bloom (Kawase multi-res Gaussian, levels = mips of one rgba16float texture at half size, Karis-weighted prefilter, spread = URP scatter -> level weights (1-s)s^i summing to 1) -> tonemap (ACES Hill fit default, no 1/0.6 pre-scale: 0.18 -> 0.106; enum aces / narkowicz / neutral (Khronos PBR Neutral, chosen over AgX) / none; exposure in EV) -> grade (pass-through + guard; T409 fills it) -> encode (OETF only). NaN/Inf guard by bit pattern at the bloom prefilter, on the tonemap inputs, after grade. Params `bloom.*` / `tonemap.*` on RenderHost.post (default intensity 1; T408 tunes against LiMixer). Cost 0.4 ms at 1080p, ~1.8 ms at 4K (GPU timestamps). Stage-3 M2 runs with post off (its colour classifier is tuned on untonemapped colours; it checks occlusion geometry, not look).

- 2026-11-27: classes -> functions (user left it to the orchestrator): convert a class when a task substantially rewrites it; the rest in one dedicated task T422 after the window split (T411), when no parallel task touches those files, to avoid merge conflicts mid-4a.

- 2026-11-27: T410: device-lost recovery 89-114 ms to first frame; panic Cmd/Ctrl+Shift+P (bypass post + user passes, `GraphPass.user`) / Cmd/Ctrl+Shift+K (blackout), MIDI slot 11; post-fallback pass between grade and encode; last-good in `<userData>/last-good.json` ({version, sources, params}). Open: the editor does not show restored sources yet (T411).

- 2026-11-27: T411: two windows / two renderer processes (output owns GPU, graph, Engine, capture, MIDI, compiler, last-good; editor owns CodeMirror + operator panel), MessageChannelMain port re-created on reload, main reloads a crashed window; A11 p95 change 0.0 ms, A12 output kept 601 frames in 5 s during editor reload; editor shows restored last-good sources as drafts. F402: M3 retries on the next clip loop when the cohort is too young; T406 emissive now asserts base <= 1.01, hdr4 > 1, hdr8 > 1.6 x hdr4; remaining flake: T421 'no double simulation' alive band fails ~1/5 (tech-debt).
- 2026-11-27 T413: A6 measured (`npm run measure:budget`, `docs/references/stage4-budget.md`), machine load 7-17 throughout (other agents), so not a clean reading: medians ~1 vsync (8.3 ms), span p95 10-12 ms and interval p95 ~1.2 x vsync in every 1080p row incl. post off and stage 1 alone, wall p95 within 12 ms in rows a/b, scene monitor row p95 15-16 ms. Verdict: A6 span/interval not shown to hold; repeat on a quiet machine and decide the interval criterion (1.05 x vsync vs measured baseline). Stage 3 with stage 1 hidden needs a test hook.

- 2026-11-27: T412: placement in main/output-placement.ts (pure decidePlacement + createOutputPlacer), editor -> main over IPC (the BrowserWindow lives in main), choice persisted in <userData>/output-placement.json (foreground only, no display ids), default beside the editor, the editor display is never covered; human checklist docs/references/output-placement-checklist.md.

## Open questions
- (none for 4a/4b/4c design) G-buffer layout and count are decided at the start of 4b after measuring bandwidth.

## Progress
- 2026-11-27: plan created; starting T401, T402, T403, T418 in parallel.
- 2026-11-27: T406: compute is a graph node (`GraphPass.compute`, once per frame before any view, one dispatch set per fixed step; per-step uniforms staged and copied in the encoder); draw hooks (`drawTransparent`, shape for `drawOpaque` / `drawShadow`) take the calling view's camera buffer and never simulate, so the scene view (T421) can draw lanes / field / free particles after both branches land (free particles' `prepare` still game-only). One submit per frame (the Engine's compute is `stage1-particles.compute`). Output blocks got a live `emissive` multiplier (default 1).
- 2026-11-27: T409: grade stage = built-in pass (CA -> Recolor -> LUT in sRGB-encoded space -> Vignette -> Blackout; `grade.*` params, `.cube` via the `grade.lut` command) then the user `grade(color, uv)` slot pass (copy until applied); full fragment pass registered as `fullPass.scene` (before bloom, linear HDR) and `fullPass.post` (after tonemap), params `fullpass.*` (mode / blend / own scale / p0..p7), per-view `cur` + guarded `prev` textures (NaN never feeds back), capture inputs still 1x1 zero. Both go through the normal apply path (`UserFragment` pipeline slot as the apply controller's target, last-good keeps drawing); functions `post.grade` / `post.fullpass`; the three user passes carry `GraphPass.user` (panic bypass), pipelines are rebuilt from last-good on device restore. Apply latency (press -> swap, quiet machine): grade slot ~90 ms, full pass ~15 ms (Tint + pipeline creation dominate).

- 2026-11-28: Q33: the output window becomes draggable when windowed and gets a manual borderless fullscreen toggle (user: provisional, may change once they try it). Added T423 after T422 part 2 (both touch the window code).
- 2026-11-28: Q32: A6 criteria changed (user ok): judged on frame interval vs the same-run baseline + GPU busy time, not on frame span (span median = 1 vsync, so it measures vsync waiting). Q31: re-measure at low load after T422 part 2 / T423 merge (user ok). T408 look comparison: the user will check later together.
- 2026-11-28: T423: fullscreen toggle Cmd/Ctrl+Shift+F (output page) + editor panel button, both via IPC `placement:toggle-fullscreen` to main (main owns the window; placement get/set already IPC). macOS foreground output uses `titleBarStyle: 'hidden'` (traffic lights shown only when windowed), background mode stays frameless. Windowed bounds persisted (no display ids), reused by 'beside' unless a fallback. Manual override runtime-only. Risk for the projector check: macOS may clamp a hidden-title-bar window covering a display (fallback: frameless + drag strip); open: toggling on the editor's display covers the editor.
- 2026-11-28: T424: A6 holds (run marked loaded, 1-min load 3-8): row a interval p95 10.00 ms = baseline +0.00, 0 over 2 vsync, GPU busy p95 0.65 ms (limit 4.15); scene view open row c 9.90 ms, 0 over. 4K (reference) GPU busy 2.6 ms. Caveat: rAF timestamps quantise (8.3 / 10.4 ms), so interval p95 reads ~10 ms in every row incl. the baseline; the baseline row itself had 1 interval over 2 vsync. GPU busy = lane compute (rolling mean) + post chain median.
- 2026-11-28: final review 4a (4 viewpoints, reports in .harness/state/reports/review-*.md): 0 high, 8 medium, 25 low. Concurrency F4 (device restore hands a failed source to the rebuilt layer) was single-reporter + high cost -> disproof reviewer CONFIRMED it, fix cost low. Fix tasks R401-R404 grouped by files to avoid merge conflicts. Deferred to tech-debt: colour params declaring their space (#9, convention only), packages/scene unused until 4b.

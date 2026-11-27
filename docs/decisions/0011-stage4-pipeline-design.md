# 0011: Stage-4 pipeline design (windows, shader languages, color, graph, time, lighting, scene data)

- Date: 2026-11-27
- Status: adopted (4a decisions final; 4b/4c details open, see plan)
- Related: 0010 (own pipeline), 0008 (VFX), spec 段階4, plans/active/stage4-render-pipeline.md, references/multiwindow-webgpu-spike.md (S401), references/stage4-probes-s402.md (S402), references/look-gap-limixer-rcam4.md

## Context
Stage 4 replaces the stage-1 Engine + stage-3 display with one pipeline and splits output and editor windows. Inputs: design draft v2 (private notes, reviewed by an independent Fable reviewer, 31 findings), S401 (multi-window WebGPU spike), S402 (shader language / Tint / std140 / bandwidth probes). Decided with the user in a grilling on 2026-11-27.

## Decisions
1. **Scope split**: 4a look foundation (host, render graph, linear HDR, bloom, tonemap, grade, emissive, look comparison, window split) -> 4b lit + shadow (deferred) -> 4c SDF objects. 4c may slip without blocking stage 5.
2. **Windows (B)**: the output renderer is the only owner of the GPUDevice, Engine, VFX, capture port, MIDI and the frame loop. The editor is a separate BrowserWindow talking over a direct `MessageChannelMain` port. The output side compiles shaders (apply path and RevisionGate stay in one process); the editor sends source strings, param values and input events, and receives diagnostics and stats.
3. **When to split**: build the integrated host in one window first, with every editor -> engine call behind one command/event interface (in-process transport); swap the transport for a MessagePort after the look work.
4. **Views (UE-like scene view / game view)**: the graph renders several views (cameras). The game view is the full pipeline (output). The scene view uses the same pipeline and look by default (post can be toggled), at lower resolution / half rate, rendered by the output renderer into a monitor child window it opens; the editor sends camera input. Simulation runs once; both views draw the same state; camera-dependent simulation uses the game camera. The budget is judged on the game view, with "scene view open" measured as a separate row. Gizmo / selection UI is stage 5.
5. **Output window placement**: frameless + `enableLargerThanScreen` + `setBounds(display.bounds)` + `showInactive()`, optional always-on-top; never `setFullScreen` / kiosk. Re-place on display add/remove. Human check on a real projector late in 4a.
6. **Platform**: 4a/4b/4c acceptance on macOS only; packages stay portable; placement and background mode live in one per-platform function in `apps/desktop`.
7. **Shader languages**: the non-edited library (bloom, tonemap, encode, BRDF, shadow) is WGSL; user-edited code is GLSL (S402: naga output and hand-written WGSL give identical pixels).
8. **Live-edit scope, two modes**: (a) function slots (`grade(color, uv)`, `surface()`, `map(p)`) inside templates that own loops and texture sampling (explicit-LOD helpers, so Tint uniformity errors cannot be hit from the slot); (b) a full fragment-shader pass (VEDA/KodeLife-like) with fixed inputs (time, resolution, previous frame, capture RGB/depth, params) that can sit as the scene source or as a post stage; Tint errors map to GLSL lines; last-good keeps drawing. A probe set of "naga ok / Tint rejects" shapes is compiled in e2e and on every Electron update.
9. **Color**: scene-linear Rec.709 everywhere. Capture RGB is linearised at sampling; color params declare their space; one final encode pass writes sRGB; canvas `colorSpace: 'srgb'`. Reason: light addition, blur and bloom are only correct on linear values, HDR > 1 only means something in linear, Rec.709 = sRGB primaries = ARKit BT.709 = typical projectors (no gamut conversion).
10. **Render graph**: declarative and linear (no reordering, no pooling / aliasing); removing a pass never reorders the rest.
11. **Formats**: scene and bloom chain `rgba16float`, depth `depth32float` (S402: rg11b10ufloat saves ~6% at 4K, loses alpha).
12. **Time (Unity Update / FixedUpdate)**: rendering uses a TimeSkipper (render only on frames that reach the target interval; target = display rate or an integer divisor); per-frame updates depend on time. Simulation (VFX lanes, field) uses a TimeAccumulator (fixed dt, catch-up at most 2 steps, the rest dropped) and depends on dt only. The output window rAF drives everything; `backgroundThrottling: false`.
13. **Resolution**: render resolution is independent of the window (presets 720p / 1080p / 4K / native = the output display's pixels; default 1080p, 16:9 kept); every canvas gets a letterboxed scaled blit; changing it is an explicit action. Each view and the full-shader pass carry their own resolution scale. Dynamic resolution (opt-in, default off): targets allocated at the maximum, only the viewport shrinks (no reallocation), with hysteresis; built after the look work. Acceptance is judged at 1080p.
14. **Overlay**: depth-tested gizmos draw into the HDR target before bloom with values <= 1; depth-less HUD draws after encode.
15. **Failure modes**: clamp to finite + replace NaN at the bloom prefilter and after user slots; device-lost recovery without restart from last-good; panic action (MIDI / key, handled on the output side) bypasses post + user code or blacks out; fallback blit when a post pass is disabled; multi-pipeline edits swap atomically; the output side persists last-good sources + params after each successful apply and restores them at start.
16. **Image tests**: no golden images. A debug tap reads back any named graph resource; property tests against CPU reference implementations (tonemap, bloom weights); GPU tests at 256x144 with fixed dt and seeds; one `capturePage` "not black" smoke per window.
17. **Bloom**: multi-resolution Gaussian bloom (Kawase, GDC 2004; as described in KAYAC's lightweight-bloom article) in HDR, with the levels as mips of one texture (written level by level; WebGPU has no automatic mip generation), threshold bright pass, Karis-weighted first downsample against fireflies (Jimenez, SIGGRAPH 2014), level weights from a spread param, intensity, tint. Written from the published algorithms; no URP code (Unity Companion License) and no article code is copied. Param names follow URP; values are tuned against LiMixer in the look comparison.
18. **Tonemap / grade**: ACES (Hill fit) default, enum for others; after it a `grade` stage (Recolor, Blackout, Vignette, CA, LUT, user GLSL); LensDistortion in the backlog.
19. **Lighting (hybrid deferred)**: opaque geometry (meshes, SDF, lit voxels) goes to a G-buffer; the camera background is written with an "unlit" shading id; lighting runs once full-screen; transparent / additive (particles, point cloud) draw forward on top. Lights live in a storage-buffer array; tiled / clustered selection when lights grow. Reasons: object-space raymarching marches once and skips shading for hidden pixels (the PaleGL / demo experience), SSAO / SSR need depth + normal buffers, `surface()` only writes material values. 4a stays forward (no lighting needed); the graph must allow inserting the G-buffer; its layout is decided at the start of 4b.
20. **AA**: none at first, FXAA as a param later (default off until compared); no MSAA (deferred, background `frag_depth`, bandwidth); TAA possibly later.
21. **Scene data**: a flat entity list (id, name, parent id, transform, typed components: mesh, sdf, light, vfxLane, camera, output). State and behaviour are separate: entity/component data is plain serializable state; behaviours are functions registered per component type on the output side (start / fixedUpdate(dt) / update(time)). Stage 4 ships only the drawable types; validation and versioning are stage 5 (E2).
22. **Packages**: `packages/render-graph` (resources, execute, per-pass timers, debug tap, graph JSON; standard passes in a separate entry), `packages/scene` (types only); device, loop, windows, capture and compiler host stay in `apps/desktop`. Dependency direction enforced by `check-package-deps.mjs`.
23. **Migration order**: host out of Engine (no visual change) -> existing passes on the graph (pixel-identical) -> linear HDR + capture linearisation + encode (expected changes listed first, e2e thresholds updated on purpose) -> bloom + tonemap -> look comparison -> window split -> 4b -> 4c. Stage-1 and stage-3 e2e stay green at every step.
24. **Budget measurement**: use the frame span (submit -> GPU done) instead of summing per-pass timestamps (S402: per-pass sums over-count 9-10x on Apple).

## Rejected
- Windows A (editor as a `window.open` child of the output renderer) as the final shape: an editor reload or long task kills or stalls the output. Kept only as a temporary projection window if one is needed before the split.
- Windows C (both windows simulate) / D (shared textures): 17 fps under load and diverging particles (S401); no WebGPU path for D.
- Splitting first: the split and HDR breakage would land together.
- Editor-side compilation: diagnostics mapping would be split across two processes.
- Single forward pipeline with a depth prepass for SDF: marches twice; SSAO / SSR need a normal buffer anyway.
- MSAA: conflicts with deferred and the background depth write.
- URP bloom code: Unity Companion License restricts it to Unity.
- Golden images: not portable across GPUs and drivers.
- Class hierarchy (Object3D-like) for the scene: lets the editor touch renderer internals; full ECS: too much for one person.

## Revisit when
- Many lights or SSAO/SSR arrive (tiled/clustered lighting, G-buffer layout).
- Windows becomes an acceptance platform.
- The G-buffer bandwidth at 1080p measured at the start of 4b is over budget.

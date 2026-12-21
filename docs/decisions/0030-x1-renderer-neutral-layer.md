# 0030: X1 renderer-neutral layer: export targets declare features, a backend-free feature catalogue, ratchets against new WebGPU coupling (A1-A3 now; protocol DTOs and gating with F6)

- Date: 2026-12-13
- Status: adopted (user answers to design draft r2, 2026-12-13; draft reviewed by Fable)
- Related: stage5-roadmap X1 / F6, 0002 (GLSL bodies), 0010 (own pipeline), 0011 (#2 / #3 / #12 window split; #22 amended here), 0012 (PaleGL porting), 0015 Q72-Q75 (export; Q74 WebGL2 subset), 0021 (API), 0022 D (module registry), 0026 (frame budget), 0028 / 0029 (§3 mirror free of render-host, §6 `problem: unsupported`)

## Context

- User, 2026-12-12: switching the renderer side (e.g. a WebGL build on PaleGL) is likely; code written from now on should assume it: a defined middle layer and a defined set of what a renderer can and cannot do.
- User, 2026-12-13, on the purpose: "paleglのwebgl版やthreejsは、書き出す用途（広くweb公開したい時）が主" / "配る用途ですねデモを". The second renderer is an **export / distribution player target** (F6, Q72-Q75), not an in-app backend switch. The editor stays on WebGPU.
- State on `stage4` (verified in the tree for this decision):
  - Neutral already: `packages/{scene,timeline,params}`; scripts (`burst(lane)` returns a boolean); F7 capture (reads canvases); Scene / Game tab streaming (ImageBitmap); the timeline mirror (0029 §3); `sceneViewPartsOf`.
  - The editor's value graph (`host/window-split.test.ts` walker, which skips `import type`) reaches `render-graph` / `vfx` / `field` from 9 files: `editor/functions/app-functions.ts`, `host/post-params.ts`, `show/show-deck-model.ts`, `engine/EngineView.tsx`, `stage3/scene/{sdf,shadow}-params.ts`, `stage3/vfx/{VfxHud.tsx,lane-controls.ts,lane-config.ts}`. `frame-debugger/*` import `GraphCapture` type-only. The test forbids only `@render-riff/gpu-pass` and a hand list of 16 output files.
  - Main imports default GLSL from `render-graph/standard` (`main/project-files-ipc.ts`, `main/smoke.ts`).
  - `host/protocol.ts` imports types from `field`, `render-graph`, `vfx`, `stage3/**`, `host/render-host`, and from neutral-but-misplaced modules (`engine/status`, `midi/mapping`, `play/play-mode`, `scene-view/*`, `editor/diagnostics`, `live/apply-metrics`).
  - Diagnostics `stage: 'WebGPU'` (`editor/diagnostics.ts` `UiStage`, produced in `live/apply-controller.ts`) is asserted in `e2e/stage1.spec.ts` / `e2e/grade.spec.ts` and returned by the F7 API / MCP `diagnostics_get`.
  - `TimelineClock` / `timelineFieldsOf` (neutral time) live in `@render-riff/gpu-pass` (`timeline-clock.ts`).
  - `scripts/check-package-deps.mjs` `RUNTIME_ALLOWLIST`: `render-graph -> gpu-pass`, `timeline -> scene`; `scene` and `params` have no runtime dependencies.
  - Registries: scene (`ComponentTypeDef`; unregistered = Missing: kept, not rendered, not editable; `requires` = components), modules (0022 D, `moduleState`), commands (`enabled` / `disabledReason`), params. Post values exist in `packages/scene/src/post-process.ts` (`NEUTRAL_POST_VALUES`) and in render-graph's `DEFAULT_*_SETTINGS`.
- PaleGL (the owner's WebGL2 engine, read for this decision): deferred shading with 4 G-buffer targets; GPU particles and trails by transform feedback; float targets requiring `EXT_color_buffer_float`; UBOs; GLSL ES 3.00 with its own `#include` / `#pragma` preprocessing; post chain with bloom, DoF, SSAO, SSR, fog. Its tree has **no LICENSE file**.

## Decision

### 1. Goal and scope

Goal: scene, timeline, scripts and authored shader bodies stay data any renderer can play; each export target declares which renderer features it has; the editor can later say "this scene does not fit target X". New code must not deepen the WebGPU coupling meanwhile.

- **Now (A1-A3)**: ratchets (§4), the `packages/features` catalogue with target declarations (§2, §3), moving neutral data out of the renderer packages. No behaviour change.
- **With F6 (A4, A5)**: protocol DTOs, the diagnostics `'Backend'` stage, `sceneFit` / export report, the gating UI, the "view as export target" preview. §4 lists the rules introduced now that keep A4 / A5 cheap (the user's condition: "A4A5が今後の実装でも想定された作りを保てるなら").
- **Later, only if an in-app renderer switch is ever wanted**: the render-host split (`FrameLoop` / `RenderBackend` / `RendererRuntime`, §6). Not planned.
- WebGPU stays the editor's renderer (0010, Q73). Nothing here may cost the WebGPU path frame time.

### 2. Layers and the catalogue

```
 authored data (scene, timeline, scripts, GLSL bodies, lane config) -- packages/{scene,timeline,params}, sketches
 feature catalogue (packages/features)                               -- ids, declarations, defaults, slots, target profiles
 renderers: WebGPU (editor + output, this repo)  |  export players: PaleGL WebGL2, three.js (F6)
```

- **`packages/features`** (new; backend-free plain data, no live state): feature ids + labels; renderer param declarations and defaults (post, lighting, shadow, SDF, field, VFX throttles, background, camera); editable-slot ids + default GLSL bodies; the lane-config schema + parser and lane ids / effect names; `TargetProfile`s (§3). No GPU identifiers (ratchet C5).
- **Package graph** (`RUNTIME_ALLOWLIST`): `features -> params, scene`; `scene -> none`; `params -> none`; `render-graph -> gpu-pass, features` (**amends 0011 #22**: the render-graph contract may read neutral declarations; still no Electron / capture / React / vfx); `vfx`, `field` add `features`. One source for defaults, no copies kept equal by tests.
- `scene/post-process.ts` keeps owning the Post Process Volume component data and `NEUTRAL_POST_VALUES`; the catalogue owns the param declarations and defaults; a test asserts every post field id there is a catalogue param.
- `ComponentTypeDef.feature?: string` (in `packages/scene`; ids validated by a `features` test) names the renderer feature that gives a component meaning. Not `requires` (that means components).
- **Registries**: scene registry = component types (naming a feature); module registry = script modules (state fed by features with F6); command registry = commands (enabled from features with F6); params registry = live values (renderer declarations come from the catalogue); catalogue = feature ids, declarations, defaults, slots, profiles.
- **Clip-space convention** (for matrices / coordinates crossing any boundary, incl. an export format): right-handed world, y up, clip depth z/w in 0..1, NDC (-1,-1) bottom-left, image / texture uv top-left with v down. The text moves from `stage3/camera/conventions.ts` to `packages/scene` (next to `math.ts` / `pose.ts`); `conventions.ts` keeps the ARKit mapping. A GL player remaps internally (z' = 2z - w, y flip on render-target sampling); WebGL2 has no `clipControl`, so it loses depth precision and cannot use reversed-z. Accepted.
- **Shaders** (user answer): one GLSL body per slot shared by all targets (0002); each target wraps it in its own template (WGSL via naga here; GLSL ES 3.00 for a WebGL2 player); compile errors are shown per target (F6). Which slots a target has is in its declaration (`slot:<id>`), never derived from a GPU capability: a lane `update` body can be wrapped by a transform-feedback or ping-pong template.
- **Same scene on every target** (user answer): data shared, the look may differ (each renderer's own lighting / post); no pixel-match check.

### 3. Feature declarations

The target's `features` list (plus `limits`) is the only truth: what a feature needs depends on the implementation (PaleGL runs particles by transform feedback, without compute), so the catalogue does not encode `needs`.

```ts
type FeatureId = string;   // 'vfx.lane', 'vfx.module.<Module>' (was 'vfx.effect.<name>' until G0d), 'slot:lane.update', ...
type TargetProfile = {
  id: string;              // 'webgpu', 'webgl2-palegl', 'three'
  label: string;
  shaderTarget: 'wgsl' | 'glsl-es-300' | 'three';
  features: readonly FeatureId[];
  unavailable?: Readonly<Record<FeatureId, string>>;   // reason text, e.g. 'needs compute shaders'
  limits?: { maxParticlesPerLane?: number; maxRenderTargetSize?: number };
};
```

- **Feature ids** (granularity = what an export report must name and what a player may add later): `lighting.deferred`, `shadows.directional`, `sdf`, `post.bloom`, `post.tonemap`, `post.grade`, `post.lut`, `post.fullPass`, `vfx.lane`, ~~`vfx.effect.<name>` (one per effect / block family in `lanes.config.json`)~~ `vfx.module.<Module>` (one per VFX module type; revised by G0d, see "C8 revised" below), `vfx.trails`, `vfx.fieldCoupling`, `vfx.freeParticles`, `field.grid`, `capture.background`, `capture.occlusion`, `slot:<id>` per editable slot (`surface`, `sdf.map`, `grade`, `fullPass`, `lane.update`, `lane.acceleration`, `fieldUpdate`), `debug.frameCapture`, `debug.gpuTimings`.
- Profiles now: `webgpu` (every feature) and provisional `webgl2-palegl` / `three` (fixed in F6). GPU capability words (`compute`, `timestampQuery`) appear only in reason texts; no capability flag set (r1's 20 candidates are implementation details of a renderer).
- `limits` fields exist only with a consumer (`maxParticlesPerLane`: lane capacity; `maxRenderTargetSize`: resolution presets).
- **A feature a target lacks** (user answer; compute VFX, field, ...): not exported at first, reported at export (A5 / F6). Scene data that uses it is kept and saved unchanged. Per-effect ids let a WebGL implementation be added later by listing the id.
- Later (A5, F6): `sceneFit(scene, profile) -> FitProblem[]` (pure, in the catalogue; "lane Sparks uses effect trails, not in WebGL 2"), the export report, the per-target compile, the "view as export target X" preview (UE-style: the editor stays on WebGPU and emulates the target by switching off its missing features), modules / commands / timeline rows (`problem: 'unsupported'`) fed by the active profile.

### 4. Ratchets (A1) and rules that keep A4 / A5 cheap

All checks are ratchets: the baseline is **generated** by the check (`--update-baseline` writes a JSON next to the test), split into `leak` and `misplaced` entries; a new hit fails; a fixed hit fails until it is removed from the baseline, so baselines only shrink. Error texts name the fix (move to `packages/features`, add a DTO, keep it in the renderer). Test files (`*.test.ts`, `e2e/**`) are skipped. Each check gets a row in `docs/architecture.md` Invariants.

| # | Check | Scope | Keeps cheap |
|---|---|---|---|
| C1 | No value import of `@render-riff/{gpu-pass,render-graph,vfx,field}` | editor value graph (existing walker) | A5 (editor reads only the catalogue) |
| C2 | No direct `import type` of those packages (type edges recorded, not followed) | files in the editor value graph | A4 |
| C3 | Same packages not imported | `src/main`, `src/shared`, `src/preload`, `src/utility` | F6 (main-side export reads the catalogue) |
| C4 | Protocol imports only `@render-riff/{scene,timeline,params,features}`, `shared/**`, protocol-owned DTO files: **no new backend-package or renderer-directory types in the protocol** | `host/protocol.ts` (+ `host/protocol/**`) | A4 |
| C5 | Per-file count of `\bGPU[A-Z]\w*`, `navigator.gpu`, `wgsl` / `WGSL` and the string literal `'WebGPU'` may not grow; new files have zero (comments stripped): **no new `'WebGPU'` / WGSL in editor-visible data** | editor value graph, `src/{main,shared,preload}`, `host/protocol.ts`, `packages/{features,scene,timeline,params}` | A4 (diagnostics `stage`, `generated` text) |
| C6 | The editor value graph reaches no file under the renderer directories (`stage3/**`, `engine/**`, `capture/view/**`, `host/{render-host,app-host,host-graph,encode-pass,present-pass,canvas-target,surfaces,monitor-windows,frame-capture,user-passes,sdf-maps,gbuffer-probe,graph-test-hook}.ts`); supersedes the hand list `OUTPUT_ONLY` for those folders | editor value graph | A5 |
| C7 | Package graph (§2) | `check-package-deps.mjs` | player reuse in F6 |
| C8 | Feature coverage: every core component type with a renderer meaning, every VFX module type the effect files use (was: every effect in `lanes.config.json`, until G0d), every editable slot id maps to a catalogue feature id (or is listed as core) | `packages/features` test (+ `packages/vfx` `catalogue-defaults.test.ts`: the block registry equals `VFX_MODULES`) | A5 (**new features carry a feature id**) |

Not extended: `ui-boundary.test.ts` to `.ts` (C1 / C6 walk every `.ts` the editor entry reaches).

**Rule for new code** (architecture.md, "Renderer neutrality (X1)"):
- Outside the renderer directories, refer to renderer features by catalogue feature / param / slot id, never by renderer module or GPU type.
- A new renderer feature: catalogue entry first (id, label, params, slots, defaults), then the WebGPU implementation, then the id in the `webgpu` profile (C8).
- A new scene component that only a renderer feature gives meaning sets `feature`.
- Protocol additions are plain DTOs: no GPU identifiers or format strings; shader text tagged with its language (`{language, text}`); matrices in the clip convention.
- Authored shader code stays GLSL function bodies; target-specific code lives in templates.

#### C8 revised (G0d, 2026-12-22): per-module feature ids, user effects need none

F4 (decision 0043 #1) makes an effect a project file `vfx/<id>.vfx.json` that people and the AI write, so the set of effects is open and no longer the catalogue's to list.

- **Adopted:** the feature unit is the VFX module type. `VFX_MODULES` (`packages/features/src/catalogue.ts`, the 21 ids of the WebGPU block registry) gives one feature `vfx.module.<Module>` each (`vfxModuleFeature`); the `webgpu` profile lists them all, the players lack them with the lanes' reason. An effect file (built-in or user) is supported by a target when every module of its stacks is; it carries no feature id of its own. C8 checks that every module type used by the built-in effect files has its feature (`coverage.test.ts` reads `packages/vfx/src/effects/*.vfx.json`), and the vfx side checks that the block registry equals `VFX_MODULES` (the catalogue cannot import the renderer). `LANE_EFFECTS` / `LANE_EFFECT_NAMES` stay as the editor's lane list (until G1d moves lanes to scene references), not as feature ids. `vfx.effect.<name>` is removed; no app code, export report or saved file used those ids.
- **Rejected:** (a) keep `vfx.effect.<name>` and add an id per user effect: every user file would need a catalogue edit, which the catalogue (shipped code) cannot get. (b) one id `vfx.effect` for all effects: an export report could not say which part of an effect a player lacks; module ids name exactly that. (c) an id per block family (`vfx.trails`, `vfx.fieldCoupling` only): too coarse for WebGL2, where per-particle pure modules can be ported one by one (transform feedback) and the atomics / shared-buffer ones cannot.
- **Later:** custom GLSL modules (G2a) are compiled per target from the authored GLSL; their feature is the slot they fill (a slot id, decided with G2a), not a module id.

### 5. Plan: A1-A3 tasks

Each task is mergeable on its own and changes no behaviour; done = `harness check --since auto` green (e2e by related selection) plus the acceptance below.

| Id | Task | Files | Acceptance |
|---|---|---|---|
| X1-1 | Ratchet harness + import / directory ratchets C1, C2, C3, C6 with generated baselines | `renderer/src/host/window-split.test.ts` (walker shared), new `renderer/src/host/x1-boundary.test.ts` + `x1-boundary.baseline.json`, `docs/architecture.md` | baselines generated (C1 lists the 9 files above, C3 `project-files-ipc.ts` / `smoke.ts`); a fixture import of `@render-riff/vfx` from an editor file fails with a message naming the fix; removing a baseline hit without updating the baseline fails; `*.test.ts` ignored |
| X1-2 | Protocol and identifier ratchets C4, C5 + the rule text | `x1-boundary.test.ts` (or a sibling), baseline JSON, `docs/architecture.md` ("Renderer neutrality (X1)", Invariants rows) | C4 baseline split leak / misplaced; C5 per-file counts; adding `'WebGPU'` or a `GPUTextureFormat` field to `protocol.ts` fails; a new file under `packages/scene` with `wgsl` fails |
| X1-3 | `packages/features` skeleton: `FeatureId`, `TargetProfile`, profiles `webgpu` / provisional `webgl2-palegl` / `three`; package graph C7 (incl. 0011 #22 amendment in `check-package-deps.mjs`); `ComponentTypeDef.feature` with core types filled; C8 coverage test; clip-convention text into `packages/scene` | new `packages/features/**`, `scripts/check-package-deps.mjs`, `packages/scene/src/registry.ts`, `core.ts`, `math.ts` (doc), `stage3/camera/conventions.ts` (pointer), workspace config | `npm run` package checks green; C7 fails for `features -> gpu-pass`; C8 fails for an unmapped lane effect; `webgpu` lists every feature id |
| X1-4 | Move post / lighting / shadow / SDF param declarations + defaults and the default GLSL bodies (`DEFAULT_{SURFACE,SDF_MAP,GRADE,FULL_PASS}_GLSL`) into the catalogue; render-graph imports them; post-field test (§2) | `packages/render-graph/src/standard/*`, `host/post-params.ts`, `stage3/scene/{lighting,shadow,sdf}-params.ts`, `editor/functions/app-functions.ts`, `main/project-files-ipc.ts`, `main/smoke.ts`, `packages/features/**` | C1 / C3 baselines lose `post-params.ts`, `sdf-params.ts`, `shadow-params.ts`, `project-files-ipc.ts`, `smoke.ts` (and the render-graph part of `app-functions.ts`); inspector / Show deck / sketch defaults unchanged (existing tests) |
| X1-5 | Move field / VFX neutral data: `FIELD_PARAMS`, `DEFAULT_FIELD_UPDATE`, `THROTTLE_PARAM`, lane-config schema + `parseLaneConfig`, `effectForLane`, lane ids (`FREE_PARTICLES_LANE_ID`), background / camera param declarations; decide `FREE_LAYOUT` (`engine/EngineView.tsx`: move if neutral, else keep as a named baseline entry with the reason) | `packages/{vfx,field}/src/**`, `packages/features/**`, `stage3/vfx/{lane-config,lane-controls,VfxHud}.ts(x)`, `stage3/background/params.ts`, `stage3/camera/camera-params.ts`, `show/show-deck-model.ts`, `editor/functions/app-functions.ts` | C1 / C6 baselines lose the moved files; lane config round-trips (`lanes.config.json` parse tests); C8 lists every lane effect |
| X1-6 | `TimelineClock` / `TimelineClockFields` / `timelineFieldsOf` to `packages/timeline`; `gpu-pass` keeps a structural type with an assignability type test (gpu-pass stays dependency-free) | `packages/gpu-pass/src/timeline-clock.ts`, `packages/timeline/src/**`, `host/render-host.ts`, `host/engine-service/timeline.ts` | timeline / render-host tests unchanged; no new dependency in `gpu-pass` |

Order: X1-1 -> X1-2 -> X1-3 -> X1-4 / X1-5 / X1-6 (the last three are independent). Later with F6: A4 (protocol DTOs: HUD / timing types the renderer's stats `satisfies`; diagnostics `stage: 'Backend'` + `generated: {language, text, range}`, an API change under 0021 with the e2e / MCP updates) and A5 (`sceneFit`, export report, profile-fed UI and modules, a `no-vfx` test profile + e2e, "view as export target").

### 6. Deferred, with the reasons

- **Render-host split** (`FrameLoop` with phases update / simulate / render; `RenderBackend` with a reported declaration after acquire / restore; `RendererRuntime` from `Stage3Runtime` taking source + slot ids instead of GPU pipelines, `applySource` async with 0026 budgets unchanged; a null backend as its acceptance test): only if an in-app renderer switch is wanted. Export players do not need it.
- **Output-side GPU-identifier ratchet** (engine-service, `user-passes.ts`, `sdf-maps.ts`): it only keeps that split cheap; deferred with it.
- **UI hide vs disable** (not asked; F6): proposal to start from: disabled with the reason in palette / Add menus, hidden in dense toggles (view modes, show flags), always listed in the export report.
- **Where a WebGL2 player lives / PaleGL licence** (not asked; F6): PaleGL has no LICENSE file. Before any PaleGL code is reused in a player or in this repo, the licence is settled (0012: the owner's own code may be ported under MIT, third-party snippets checked per file); this repo is public with leak-audit hooks.
- **Frame Debugger**: WebGPU-only feature `debug.frameCapture`; `GraphCapture` stays a named C2 / C4 baseline entry.
- **Scripts**: no capability API; with F6 a module whose feature is missing reports "unavailable: <reason>" through `moduleState`, and its exports stay importable and return false / no-op (`burst` already returns false).

## Rejected

- **In-app backend switch as the goal** (draft r1 / r2 framing): the user's purpose is distribution (export players); the editor stays WebGPU.
- **Editor parts as a neutral draw list now** (draft r2 §2.2): only needed if another renderer must draw the editor; the editor stays WebGPU and the "view as target" preview runs on WebGPU. Revisit with an in-app switch.
- **Low-level GPU abstraction (RHI)** (UE RHI / wgpu style): forces one rendering design on every target; players implement features their own way (PaleGL's deferred / transform-feedback design).
- **An existing cross-API engine** (three.js WebGPURenderer + TSL, Babylon, luma.gl) inside the editor: replaces the own pipeline (0010). three.js stays an export target.
- **WebGPU-on-WebGL polyfill**: no compute / storage / atomics.
- **Capability flags with `needs` per feature** (draft r1): encodes the WebGPU implementation in the neutral catalogue and forbids the transform-feedback / ping-pong VFX a WebGL player can do.
- **All 20 survey capability candidates**: implementation details that change nothing a target declaration must say.
- **Hand-listed baselines / hard bans**: the hand list in r1 missed 6 of 9 files; hard bans block every task until all leaks are gone.
- **A tagged wrapper around `GraphCapture`** (r1): moves a type, keeps WebGPU strings in the panel.
- **Per-target shader bodies**: one GLSL body shared (user answer); per-target templates.
- **Pixel-match parity between targets**: not wanted (user answer); would push toward one shared low-level design.
- **GL clip convention as the interface**: every current consumer uses the WebGPU convention.
- **Doing A4 / A5 now**: no consumer before F6; the ratchets C2 / C4 / C5 / C8 keep them cheap.

## Consequences

- A new renderer feature costs a catalogue entry and an id in the `webgpu` profile (C8); the editor, main and protocol cannot gain new WebGPU coupling (C1-C6).
- `render-graph`, `vfx`, `field` depend on `@render-riff/features` (0011 #22 amended).
- The export work in F6 starts from: provisional target profiles, per-effect feature ids, neutral defaults and GLSL bodies in one package, and baselines that show what is still coupled.
- Revisit when:
  - an in-app renderer switch is wanted (then §6 split + draw list);
  - F6 finds the feature granularity too coarse for the export report;
  - the PaleGL licence question blocks the WebGL2 player.

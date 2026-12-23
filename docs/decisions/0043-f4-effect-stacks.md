# 0043: F4 is text-first effect stacks, not a node canvas (VFX, materials, post insertion points)

- Date: 2026-12-21
- Status: adopted (user answers 2026-12-21 to draft r2, after a Fable review; the plan is [f4-node-graph.md](../plans/active/f4-node-graph.md))
- Related: 0008 (VFX framework, graph-shaped data), 0011 #22 (render graph as code), 0021 (AI API), 0029 §1 / §4 (doc-ops, `<doc>.apply`), 0030 (X1 catalogue, GLSL bodies), stage5-roadmap F4 / X1 / X2

## Context

- The user wants new VFX effects, mesh materials, post / look and render-graph changes, edited mostly by AI agents. Niagara-style concepts (spawn / initialize / update / render) and AI-friendliness are required; whether humans need a node editor at all was open. Room for VJ-style direct GLSL must stay.
- Today `EffectDef` (`packages/vfx/src/schema.ts:56`) is graph-shaped but used as per-stage stacks (each built-in has one edge, a kernel-local `spawn.uv`). The 20 blocks are WGSL; 0008 / 0030 say GLSL. Effects are hard-coded TS plus the app's `lanes.config.json`; lanes are built once. The user GLSL `update` is a separate kernel with a fixed signature. There is no material system (one global `scene.surface` slot). Post is two GLSL slots; the render graph is a pass list in code.
- UE5 (survey 2026-12-21, sources in the plan): built-in post order is fixed and only tuned; custom post materials are inserted at a Blendable Location with a Blendable Priority; multi-pass post goes through `ISceneViewExtension::SubscribeToPostProcessingPass` in C++; RDG orders passes by `AddPass` in code with no editing UI.

## Decision

1. **Text files are the source of truth.** Effects (`vfx/<name>.vfx.json`), materials (`materials/<name>.material.json`) and post passes (`post/<name>.post.json`) are project files an AI reads and writes (stable ids, long keys, X2). Every feature works through files and the AI API without UI.
2. **An effect is a Niagara-like stack**, not a canvas: stages `emitter` (CPU: rate / burst / capture sync / script `burst`, no shader), `initialize` (first module = spawn position source, may reject), `update`, `render`. `SpawnFromDepth` is split into emitter rate and an initialize position module. The Trails GPU-event triple stays a privileged closed set.
3. **Modules pass data through attributes, edges are removed.** Namespaces `particle.*` (stored) and `local.*` (kernel-local). Every module declares `reads` / `writes` (added to the 20 built-ins, kept in sync by a test); order = stack order; validation names the module. User attributes in v1: one spare `vec4 user` with named aliases.
4. **Param values can be `constant | {bind: attribute} | {expr: GLSL expression}`** (Niagara dynamic inputs).
5. **Custom GLSL modules** sit anywhere in a stack; the interface (reads / writes / params) is declared in the GLSL file header only. The current `update.glsl` becomes one. How they compile (one kernel per module, whole kernel in GLSL through Naga, or per-function transpile) is decided by spike G-S1, and so is the language of the built-in blocks (expected: pure per-particle modules in GLSL, atomics / shared-buffer modules stay privileged WGSL).
6. **Instancing**: each entity that references an effect file has its own pool and params; param ids become entity-based and existing MIDI / timeline bindings are migrated.
7. **Edits rebuild at once**: a whole new lane is built asynchronously and swapped by revision; on failure the last good lane stays; live param values carry over by `<module id>.<param>`; particles survive only when capacity, render kind and codegen params match, otherwise they reset.
8. **free-particles becomes an emitter mode** (prefilled, no kill) in an ordinary effect file; `acceleration()` becomes a custom module. Stage-1 acceptance e2e must stay green.
9. **Post and render graph follow UE5**: built-in post keeps a fixed order and is tuned by params; user passes are inserted at named points (e.g. `beforeBloom`, `afterTonemap`, `final`) with a priority number, one pass = GLSL fullscreen function + params; multi-pass / compute post is added from code at the same points. The render graph stays code (0011); no editing UI; F3 shows inserted passes.
10. **Materials**: a material file = a `surface()`-shaped GLSL function + params; meshes reference a material. Textures come later.
11. **Humans edit the whole stack in UI** (params and expressions, on / off, add / remove / reorder, custom module code), like Niagara's emitter view. A node canvas is decided after trying the stack UI and AI editing.
12. **AI API**: `vfx.list / get / create / apply / check / blocks` (and the same shape for materials and post). `check` is a dry run that never touches the output; `apply` returns structural problems synchronously and compile / pipeline results with a revision. `blocks` lists modules, attributes, params with doc and unit, and machine-readable constraints. doc-ops / doc-history move out of `packages/timeline` into a shared package.
13. **Export (X1)**: F4 is WebGPU only. Effects and modules get feature ids (0030 C8 is amended for user-authored effects); target fit is judged in F6.
14. **Order**: VFX first (the data exists and it builds the AI-editing base), then materials, then post.

## Rejected

- **A node canvas as the main editor (Shader Graph / VFX Graph style)**: edges are error-prone for an AI, the existing data is already stack-ordered, and Niagara itself edits emitters as stacks. Kept open as a later slice after trial.
- **Keeping explicit edges next to attributes**: two ways to pass data; the only existing edge is a kernel-local value that `local.*` covers.
- **One effect = one shared lane**: two entities could not differ; Niagara / VFX Graph instance per component.
- **Explicit apply before rebuilding (the 0021 shader pattern)**: the user wants AI edits to show at once; `vfx.check` gives a safe dry run instead.
- **Reordering built-in post / editable render-graph data**: UE5 does not offer it either; insertion points cover adding passes, and making the pass list data touches the whole renderer (0011).
- **Keeping free-particles as a special lane**: two effect shapes would remain.
- **Guaranteeing WebGL2 export in F4**: the subset depends on G-S1 and on F6's player work.

## Impact / when to revisit

- 0008's "GLSL blocks" is settled by G-S1; record the result as an addendum here.
- 0030's `vfx.effect.<name>` ids and C8 coverage need an amendment when effects move into project files (G0b).
- Revisit the canvas after G3 (stack UI) has been tried with AI editing; revisit render-graph editing only if insertion points prove too narrow.

## G-S1 result (2026-12-21): option (c), per-module GLSL -> WGSL functions spliced into the WGSL kernel

**Chosen: (c).** A custom module is compiled alone: a host wrapper declares only `Particle`, the user file defines `void module(inout Particle particle, float time, float deltaTime, float <param>...)` plus helpers; naga parses it, every user item (functions, constants, structs, private globals) is renamed `vm_<id>_*` in the IR, the IR is validated and written to WGSL, and the host-owned parts are cut off. `inout Particle` becomes `ptr<function, Particle>`, the same convention as the built-in blocks (`blk_X(&pt, &ctx, ...)`), so the lane's `post` kernel calls `vm_<id>_module(&pt, lane.time, lane.dt, P(k)...)` between any two block calls and the module's params use free `Lane.vp` slots. Compile errors keep the fragment location (the existing `Assembler` / `locate`). Prototype (spike, off the app's paths): `crates/shader-compiler/src/vfx_module_spike.rs` (wasm `compileVfxModuleSpike`), `packages/vfx/src/spike/gs1-custom-module.ts` (splice), `apps/desktop/src/renderer/src/host/vfx-module-probe.ts` + `apps/desktop/e2e/gs1-custom-module.spec.ts` (GPU).

**Proven on the GPU** (Apple GPU, 2026-12-21): effect stack `Drag(1.5) -> custom curl module -> Drag(4) -> AgeAndKill`; every particle's velocity equals the CPU mirror drag2(module(drag1(v))) within 5.5e-8, for 4096 and 1,048,576 particles; two modules with the same helper names in one kernel do not clash (naga WGSL validation of the spliced kernel, vitest).

**Numbers**

| | (a) one kernel per module | (b) whole kernel in GLSL | (c) chosen |
|---|---|---|---|
| shader compile (wasm, warm) | about the vfxUpdate template: 1.08 ms | not buildable (atomics); naga parse+validate of the whole 5.6 kB post kernel as WGSL is 0.41 ms, a lower bound | 0.11 ms per module (native debug 0.87 ms); first call in a fresh process 12 ms (wasm warm-up) |
| pipeline creation (createShaderModule + createComputePipelineAsync, cold, wall) | +12.7 ms per extra kernel (and one more pipeline / bind group per module) | — | spliced post kernel 15.9-16.1 ms vs 15.0-15.3 ms without the module |
| GPU, post dispatch at 1M particles (timestamp mean; timestamps are quantized to ~65 us) | base + separate module dispatch 1.75 ms vs base 1.00 ms: **+0.75 ms per module per 1M particles** (one more 64 B read + write per particle) | — | 1.00 ms (module math hidden in the memory-bound kernel) |

**Why the others lost**

- (b): naga 30's GLSL frontend has no atomic functions at all (`atomicAdd`, `atomicCompSwap`, `atomicExchange` -> "Unknown function"; `front/glsl/builtins.rs` has none). The lane bookkeeping (alive / dead lists, counters) and Trails / Field use atomics in every kernel, so the whole kernel cannot go through naga's GLSL without patching naga (atomic type inference on buffer members). Pinned by `naga_glsl_frontend_rejects_atomics` in `crates/shader-compiler/tests/vfx_module_spike.rs`: if naga gains atomics, that test fails and (b) can be reconsidered.
- (a): +0.75 ms GPU per module per 1M particles and +13 ms pipeline creation per module, and a module "between" two built-ins would need the post kernel split at the insertion point (the kill / compaction tail stays in one kernel), so every custom module adds a kernel boundary. Today's user `update` kernel is (a) at a fixed position; moving it into the post kernel as a module removes that dispatch.

**Built-in blocks stay WGSL** (all 20, not only the atomics / shared-buffer ones): with (c) the custom modules and the built-ins meet at the WGSL function level, so porting the pure per-particle built-ins to GLSL brings nothing on WebGPU. Custom modules cannot use atomics or bind buffers (the wrapper refuses non-private globals); Trails / Field stay privileged WGSL. GLSL versions of the pure built-ins matter only for a WebGL2 export (X1); that is judged in F6 (#13).

**For G0b / G1** (not done in the spike): the interface comes from the entry's signature today; #5's header declaration (reads / writes / params with doc and unit) has to be parsed, and the declared writes can be checked against the IR (which `Particle` members the module stores). Modules need the kernel's `ctx` (random numbers) and `local.*` / `particle.user` attributes; params other than `float`; the WGSL -> GLSL map shifted by the splice offset (runtime WGSL errors are not located yet); `codegen.ts` emits the call instead of the spike's text splice.

## Custom module file (G0c, 2026-12-22): the `rr-module` declaration and the entry

Q-G2 (a): the declaration is one JSON object in the file's leading block comment. Compiler: `crates/shader-compiler/src/vfx_module.rs` (wasm `compileVfxModule`, TS `VfxModuleResult` in `packages/shader-compiler-wasm/src/types.ts`); the module's doc comment is the reference, this is the summary.

```glsl
/* rr-module
{
  "doc": "Curl-like swirl.",
  "reads": ["particle.position", "particle.velocity", "local.uv"],
  "writes": ["particle.velocity", "particle.heat"],
  "user": {"heat": "x"},
  "params": {
    "strength": {"type": "float", "default": 1, "unit": "m/s^2", "doc": "Swirl strength.", "min": 0}
  }
}
*/
void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, float strength, vec2 uv) {
    particle.velocity.xyz += vec3(uv, 1.0) * strength * deltaTime;
    particle.heat += ctxRand(ctx) * deltaTime;
}
```

- The file starts with the comment (leading whitespace allowed); the text after `/*` is `rr-module` and one JSON object. Unknown keys are errors.
- `reads`, `writes` (required, may be empty): attribute names `particle.<position|velocity|color|attrib|user>`, `particle.<user alias>`, `local.<name>`.
- `params` (optional): `name -> {type, default, doc, unit?, min?, max?}`. `type` is `float | vec2 | vec3 | vec4 | int | bool`; `default` is a number (an integer for `int`), `true` / `false`, or an array of N numbers for `vecN`; `doc` is required.
- `user` (optional): aliases of the spare `particle.user` vec4, `alias -> swizzle` (`"x"`, `"yzw"`; no overlap). In GLSL `particle.<alias>` (a `#define <alias> user.<swizzle>`); a store through an alias counts as a write of `particle.user`.
- `doc` (optional): what the module does.
- Entry: `void module(inout Particle particle, inout Ctx ctx, float time, float deltaTime, <args>)`. Each extra argument is a declared param (by value, the declared type) or a declared `local.<name>` of the same name (by value when only read, `inout` / `out` when in `writes`); any order, the result's `args` is the call order. `ctxRand(ctx)` is the kernel's random stream.
- Checks, each located at a line of the module file: the declaration (at its JSON line), the signature against the declaration (at `module`), every `Particle` member the module stores (directly, through a helper's `inout` argument, or through an alias) against `writes` (at the store or the call), no buffers / uniforms / shared memory, no atomics.
- Output: user items renamed `vm_<id>_*`; host items (`Particle`, `Ctx`, `vfxPcg`, `ctxRand`) cut off; the kernel calls `vm_<id>_module(&pt, &ctx, lane.time, lane.dt, <args>)`. The kernel's `Particle` must have a `user: vec4f` member before a module that touches `particle.user` is spliced (the 64 B layout has none yet; G0b / G2a). `map` is the WGSL -> GLSL map in the cut WGSL's coordinates, pointing into the file (G2a adds the splice offset).
- Warm wasm compile of one module: 0.23 ms (vitest, 2026-12-22; G-S1's spike 0.11 ms without the map and the declaration).

## G2a note (2026-12-22): integration stays in the kernel

The separate GLSL `update` kernel is gone. Its integration `p += v * dt` is not a module: the `post` kernel does it first, before the R416 reseed check, where the update kernel ran (same f32 expression), so a stack without any velocity module still moves its particles and the reseed timing is unchanged. A user `update()` becomes a custom module file (`velocity += update(...) * deltaTime`) in the update stack; the built-in effects' constant accelerations became the built-in `Accelerate` module (`v += a * dt`). A velocity change by a module reaches the position in the next frame (as Drag / Turbulence already did); for the two built-ins with a non-zero acceleration that is a difference of a·dt² per frame against the old kernel. Rejected: an `Integrate` module in the stack (removing it would freeze the particles), an effect-level constant acceleration field (one more schema field).

Accepted by the orchestrator (2026-12-22): the built-in `Accelerate` at the front of the update stacks of pointcloudAvoid (z 3) and voxels (y 0.1), and the a·dt² per-frame difference it brings for those two. Pointcloud and trails (no acceleration) generate the same WGSL as before G2a: `packages/vfx/src/codegen.test.ts` "G0b: the 4 built-in effects generate the same WGSL as before G0b" pins it (with the known G2a edits from `__fixtures__/g2a.ts`) and the R416 test pins the integration before the reseed check. Module files reach the kernel through the compiler utility (`vfxModule:<stack entry id>` requests, `compileVfxModule`); a changed `vfx/<name>.glsl` rebuilds the lanes of every effect that names it, and one that does not compile is a warning with the module file's line while the lanes keep their build.

## G2b note (2026-12-22): param values `{bind}` / `{expr}`

`packages/vfx/src/param-expr.ts` (its doc comment is the reference). A float / int param of an initialize / update module may be `{"bind": "particle.age01"}` (a name of `PARAM_BINDS`, emitted as WGSL directly) or `{"expr": "<GLSL float expression>"}` over `particle.<member>`, the `particle.*` binds, `time`, `deltaTime`. An expression is compiled by the G0c compiler as a one-line module file (`compileVfxModule`, compile id `xp_<module>_<param>`, no new wasm entry); codegen wraps its `vm_xp_*_module` in `fn xp_<module>_<param>(pt, ctx) -> f32` and passes `xp_<module>_<param>(&pt, &ctx)` (an `int` param: `i32(...)`) where the param's `P(slot)` was. The param keeps its slot (other slots do not move) and is not a live lane param. Errors: `<stage>.<module>.<param>:<column>: <message>`, the column in the expression as written. What an expression or bind reads joins the module's `reads` (validated like a declared read). Rejected: render params (the vertex shader reads `P(slot)` directly, not a call argument), bool / enum params. Runtime WGSL errors inside an expression's function are not mapped back to the column (compile-time errors are).

## G3-0 note (2026-12-22): `enabled` on stack modules

`enabled?: boolean` (default true) on a stack entry. A disabled module emits no call (`codegen.ts` `callBlock`) but keeps its param validation, slots, live params and its function / shared-buffer / `{expr}` declarations, so turning a module off or on moves no other param's slot and no live param id. `local.*` writers (a disabled module neither writes nor is checked; a reader whose only writer is disabled gets `... no earlier enabled <stage> module writes it (<stage>.<id> is disabled)`), the kills module and AllocStrip / EmitTrailEvents (including "AllocStrip is the last initialize module") count enabled modules only; the count errors end with `; disabled: <stage>.<id>`. The trails extension counts as used when any module, enabled or not, is a trails module, so its declarations stay consistent with the kept function declarations. `enabled: false` on the emitter, the render module or the first initialize module is an error. Rejected: dropping a disabled module from the stack and remembering it in the UI (not in the file, invisible to the AI), compacting the slots of disabled modules (live param ids would shift). `vfx.blocks` rule `module.enabled`.

## Stack format v2 (G0b, 2026-12-22): details the implementation fixed

`packages/vfx/src/schema.ts` (the module doc comment is the reference) and `blocks.ts`.

- An effect is `{schema, version: 2, id, name, capacity, emitter: [], initialize: [], update: [], render: [], userUpdate: {source}}`; a stack entry is `{id, module, params?}`. The user GLSL `update` is `userUpdate` until G2a makes it a module (the stage name `update` is taken).
- `SpawnFromDepth` is `SpawnRate` (emitter: `trigger`, `rate`, `burstCount`; its params take no `Lane.vp` slot) + `PositionFromDepth` (first initialize module, `positionSource`, may reject). v1 conversion keeps the node id on `PositionFromDepth` (so `spawn.minConfidence` etc. keep their param ids) and names the emitter `spawnRate`; `spawn.trigger / rate / burstCount` become `spawnRate.*` (no app binding used them). A captureBurst with `burstCount` 0 uses the position source's `gridCols x gridRows`.
- `local.<name>` = an output port of an earlier module of the same stack (latest writer wins); the generated variable stays `n_<module>.<name>`, so the 4 built-in kernels are unchanged except the `PositionFromDepth` function / call and the slot numbers (shifted by the 3 emitter params), pinned by `codegen.test.ts` against a pre-G0b golden.
- Attribute granularity is the `Particle` member (`particle.velocity`, not `.w`), as in the G0c declaration. Render modules declare what their generated vertex shader reads.
- `particle.user` is in the attribute list but **not** in the kernel `Particle` yet (still 64 B): validation refuses a module that reads or writes it (`PARTICLE_USER_IN_KERNEL`); G2a adds `user: vec4f` (80 B, layout.ts / codegen / the Rust template) together with the first spliced module that needs it. Rejected: adding it in G0b (every built-in pool and kernel would grow by 25 % for an attribute no built-in uses, and the golden comparison would no longer hold).

## G-S2 result (2026-12-21): a whole lane rebuilt with create*PipelineAsync and swapped by revision; no frame-time peak

**Works.** `createLaneGpuAsync` (`packages/vfx/src/gpu/lane-gpu.ts`, spike, not on the app's paths) builds every compute pipeline of a lane (prepare, finalize, post with the G-S1 module spliced, spawn) and its transparent render pipeline with `createComputePipelineAsync` / `createRenderPipelineAsync`, each through `buildPipeline` (error scopes + compilation info). The lane goes into a `RevisionSlot<LaneGpu>` (the bookkeeping the update-kernel hot swap already uses: latest wins, a failed build never reaches the slot); the frame loop promotes it at the frame boundary and retires the old lane after `onSubmittedWorkDone`. When `keepParticlesGs2` allows, the new lane adopts the old lane's pool (particles, counters, draw args, dead / alive lists); the pool position (current alive list, frame counter) is taken at the swap (`takeOverLaneGpu`), not at build start, because the old lane keeps simulating while the new one compiles. Param values are carried by `<module id>.<param>` (`carryParamsGs2`, slots may move). Pure parts: `packages/vfx/src/spike/gs2-lane-swap.ts` (vitest); GPU: `host/vfx-lane-swap-probe.ts` + `e2e/gs2-lane-swap.spec.ts` (`graph.vfxLaneSwapProbe`).

**Proven on the GPU** (Apple GPU, 2026-12-21, a requestAnimationFrame loop simulating + drawing the lane every frame, 120 Hz display): rev 1 = the G-S1 curl module between the two Drag blocks + a live `drag1.coefficient` edit (2.5, the file says 1.5) on the running lane; rev 2 = a module whose WGSL does not compile. After both, the current lane is rev 1, all particles are alive (4096 / 1,048,576 of 4096 / 1,048,576), and the next step's velocities equal drag2(curl(drag1'(v))) with the carried drag1' = 2.5 within 6.5e-8. Rev 2 comes back `failed` with the WGSL error and its line (`post: 97:29 unresolved value 'no_such_name'`); the output kept running on rev 1.

**Numbers** (1M particles unless noted; "frame" = the rAF callback that swaps + encodes + submits)

| | steady (119 frames before the edit) | swap window (edit .. swap + 10 frames) |
|---|---|---|
| async: main-thread ms per frame (median / max) | 0.0 / 0.2 | 0.1 / 0.9 (the swap frame: bind groups of the new lane) |
| async: rAF interval ms (median / p95 / max) | 8.3 / 16.5 / 99.1 | 8.4 / 16.6 / 16.6 |
| async: submit -> onSubmittedWorkDone ms (median / max) | 43.6 / 57.5 | 44.8 / 54.1 |
| sync (today's `createLaneGpu`, fresh pool): main-thread ms | 0.0 / 0.2 | swap frame 15.3 (codegen + 1M dead-list init + 4 sync pipelines) |

- **Frame-time peak of the async swap: none measurable.** The swap window stays inside the steady jitter (rAF max 16.6 ms = one late vsync, which the steady state also shows at p95); the main thread spends 0.6 ms on the request (resolve + carry + codegen + buffers + `createShaderModule`) and 0.9 ms in the swap frame. The synchronous build costs 15.3 ms of main thread in one frame.
- **Edit to swap:** module compile 0.23 ms (wasm, warm, in Node) + 0.6 ms request + async build 21.7 ms (4096) / 80.6 ms (1M) -> swapped 3 / 9 frames later (24.9 / 80.9 ms). The pipeline compile itself is ~16 ms (G-S1); at 1M the promises (`getCompilationInfo`, `popErrorScope`, the async pipelines) resolve behind the queued GPU work (submit -> done is ~44 ms in this loop, which also carries the app's own frames and a 1M-quad draw), so edit -> swap ~ compile + GPU queue latency.
- Only the kernels whose WGSL changed compile: prepare / finalize / spawn / render hit the browser's pipeline cache (the probe salts only `post`, which is what an update-stack edit changes).

**Blocks in WebGPU / Dawn:** none found. Notes for G1: error scopes must be pushed and popped synchronously around each create call (`buildPipeline` does), and a failing build must dispose only its own buffers (`disposeLaneGpu(lane, keepPool)` when it adopted a pool).

**Not in the spike** (G1 must implement):

- Trails: `createTrailsGpu` creates its pipelines synchronously and owns the strip / event buffers; adoption refuses Trails lanes. G1: async Trails pipelines, and adopt the strip rings + event buffers when `stripCount / points / eventCapacity` are equal.
- The lit (G-buffer) and shadow render pipelines (`renderLitP`, `renderShadowP`) are still created on first draw, synchronously; build them async with the lane for each host format.
- `vfx-layer.ts`: one `RevisionSlot<LaneGpu>` per lane instead of one `LaneGpu`; swap in `simulateVfxLayer` before the compute; retire after `onSubmittedWorkDone`; the apply result (revision, status, messages) goes back to `vfx.apply` (P7). The user `update` kernel becomes a module, so its separate update slot goes away.
- Param carry through the param registry: the lane's schema (`laneParamSchema`) is regenerated per revision, values are taken from the registry by `<module id>.<param>`, MIDI / timeline bindings move with the ids.
- The probe's camera is zero (the draw rasterizes nothing); the draw cost of 1M quads is not in these numbers, and a lane with captures (spawn) was not swapped.
- The keep rule: `OutputQuad.blend` and `OutputMesh.mesh` change only the render pipeline; the pool does not depend on them, so they could keep particles (P6 lists them as reset conditions). Left as a question for G1.

- 2026-12-21 user decision (after G-S2): `OutputQuad.blend` and `OutputMesh.mesh` are removed from the particle-reset conditions; changing them rebuilds only the render pipelines and keeps the particles. Rejected: keep the plan's reset on those two (it would clear particles for a look-only change during a live set).

- 2026-12-22 G3（スタックの UI）: 専用の VFX パネル（右の列、Inspector のタブ）でエフェクトファイルを編集する。値 / bind / 式は行の右端のボタン + Menu（inputs.md の Segmented の規則の例外。280 px の幅で値の欄を狭めないため）。パネルはファイルの値だけを編集し、live 値は点と書き戻しで見せる。ファイルの値を変えると live 値は全エンティティで新しい値になる。落選: Inspector に全部（共有ファイルを 1 エンティティの値と誤解させる）、独立の列（中央が 280 px 狭くなる）、常時の Segmented（値の欄が 3 割狭い）、`=` で式（手がかりが無い）、2 欄の live 値（欄が半分）。

- 2026-12-22 G3 result（G3-0〜G3-8、計画 [g3-vfx-stack-ui.md](../plans/completed/g3-vfx-stack-ui.md)）: 作った物は、スタックの要素の `enabled`、出力側のエフェクトごとの直列化と `vfx.undo` / `vfx.redo`、エディターの VFX パネル（`renderer/src/vfx-stack/`。module の一覧・オン / オフ・追加・削除・並べ替え・param の値 / bind / 式・エラーの帯・パネル内のキー）、Inspector の Effect の Select と Edit effect と live の行、New custom module / Duplicate as / Open file。文書と履歴は出力ウィンドウに残し、エディターは 4 つの口だけで話す: `vfx.call`（API と同じ関数表を engine の要求で呼ぶ。エラーはデータで返す）、`vfx.changed`（変更が終わったら 1 回の通知）、`vfx.preview` / `vfx.previewEnd`（数値のドラッグを作り直し無しで全レーンに書き、Esc で戻す）、`vfx.live`（live 値。表示中だけ 2 Hz）。エディターは `@render-riff/vfx` を import しない。e2e は `apps/desktop/e2e/vfx-stack-ui.spec.ts`（境界は `docs/architecture.md` の「VFX stack panel」）。

## Free particles as ordinary lanes (FU1-FU4, 2026-12-23)

Plan: [free-particles-unify.md](../plans/completed/free-particles-unify.md). Code: `docs/architecture.md`, Free-particles lane.

**Chosen**: in stage 3 every `free-particles` entity is an ordinary VFX lane of effect `freeParticles`, with its own pool, Transform, Throttle and params saved in the scene. The stage-1 `Engine` keeps one lane for the stage-1 view and rests while stage 3 is open. `vfx.free-particles.throttle` / `.pointSize` / `.opacity` are second ids of the first entity's params (one value, no copy). The web player exports and plays the project's effect file.

**Why an option rejected at G3 is taken now**: G3 rejected per-entity param values saved in the scene, because a copy of the effect would do instead ([g3-vfx-stack-ui.md](../plans/completed/g3-vfx-stack-ui.md)). It does not: copies were drawn on top of each other (the Transform moved no lane), a copy of `freeParticles` lost its look, and an edit of the original does not reach its copies. With entity overrides, lane Transforms and `OutputFreePoint` in place, the special stage-3 draw of the free particles was the only reason two such entities could not differ. This also ends, for stage 3, the special lane this decision rejected from the start ("Keeping free-particles as a special lane").

**Rejected**:

- A compatibility ParamSet `vfx.free-particles.*` that forwards its values to the entity: after a Restart it forwards its own reset to 0 later than the scene's value is set, and the saved Throttle is lost.
- Throttle draws the first N of the alive list: the order of that list changes every step, so the drawn set changes and the cloud flickers. `OutputFreePoint` thins by slot instead.
- Removing the Engine's lane completely: the Engine's apply path and the stage-1 e2e would have to be rebuilt, and the G2c frame-time comparison is still open (docs/tech-debt.md). Left for a plan of its own.

**Accepted costs**: stage 3 has its own simulation, which starts from the spawn when the view opens; about 92 MB more GPU memory per entity at 1M particles; the 1M step and draw run once per awake entity. Frame cost before / after FU3, one entity at 1M with three other lanes: about 75 -> 104 fps (docs/tech-debt.md).

## Expressions and values (2026-12-23)

Plan: [vfx-expressions.md](../plans/active/vfx-expressions.md). User answers 2026-12-23, after a Fable review.

- **Adopted**: a built-in `Value` module (initialize / update) writes the float `local.<its id>`; `{expr}` and `{bind}` read the `local.*` an earlier module of the same stage wrote. A `Value` holding a number is an ordinary live param (`vfx.<entity>.<id>.value`), so expressions can mix in live values; its optional `range` makes it MIDI-assignable. A particle value table, which also shows the `Value` results, follows.
- **Rejected**: declaring live values inside an expression like Houdini's `ch()` (no place for a range; a mistyped name would read 0), effect-level public params for now (a number `Value` covers live use within one stage; revisit after the trial if one value must reach both initialize and update), a table of particle attributes only (it would not show intermediate results).
- **Implemented by VX1a (2026-12-24)**: `Value`, `range` and `local.*` in `{expr}` / `{bind}` (`packages/vfx/src/blocks-value.ts`, `locals.ts`, `param-expr.ts`). `vfx.blocks` lists `Value` twice, once per stage, because an entry has one `stage`. Its WGSL field is always `value` (`OutputPort.field`), so all `Value` entries share one function and an id may be a WGSL keyword. A bare vecN in an expression gives its x (GLSL `float(vecN)`).
- The node canvas (#11, G6) stays undecided until these have been tried. If it is built, the first candidate is a graph inside one module (Niagara Scratch Pad, Houdini VOP), not the whole stack.

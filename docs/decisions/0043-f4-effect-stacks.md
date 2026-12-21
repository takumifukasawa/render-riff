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

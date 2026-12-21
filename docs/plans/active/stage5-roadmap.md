# Stage 5 roadmap: features after stage 4

- Started: 2026-12-06
- State: in progress (F7 done 2026-12-06: decision 0021, plan completed/f7-ai-control.md; F1 designed 2026-12-06: decision 0022, plan active/f1-scripts.md; next F1 slice A)
- Related: spec/lidar-livecoding.md "段階5", decisions/0007, 0008, 0014 (Q33), 0015 (Q55, Q72-Q75)

This is the umbrella list. Each feature gets its own design round (grilling -> decision -> its own plan in `active/`) before implementation, like stage 4.

## Goal

The editor covers the user's production loop: scripted behaviour, timeline, node-based VFX / materials, a view of the render graph, control from the iPhone, and demos exported for other people.

## Scope (user, 2026-12-06: all of these are needed)

| # | Feature | Notes | Source |
|---|---|---|---|
| F1 | Scripts | Designed in 0022: a script is a user-defined component type (`scripts/<name>.ts`), modules / plugins by import path (iPhone, MIDI become plugins), lifecycle + systems, no hot reload, Play only. Spawn / prefabs in slice D | 0015 Q55, 0022 |
| F2 | Timeline (E5) | Timeline asset per scene (0014 Q33). From 0022: timeline clock (sound position), tracks write props / params by name before fixedUpdate, `onTimeline` / `onSeek` / event tracks; Marionetter JSON shape as a reference | spec 段階5 |
| F3 | Render graph view (E3) | Show passes and resources of the graph; Frame Debugger already shows one frame per pass | spec 段階5 |
| F4 | Node graph (E4) | Designed in 0043 (2026-12-21): text-first Niagara-like effect stacks (no canvas for now), materials as GLSL + params, post passes at insertion points + priority (UE5), render graph stays code. Plan active/f4-node-graph.md | spec 段階5, 0043 |
| F5 | Control from the iPhone | Mac -> iPhone control channel; lanes, Throttle, presets from the iPhone screen like Rcam4; designed together with extensions (0007) | spec 段階3 out of scope |
| F6 | Export (Web Player / HTML demos) | Static HTML without the editor (Q72-Q75) | 0015 Open |
| F7 | AI / external control interface | How an AI agent (or a script outside the app) drives the editor: a CLI, an MCP server, a terminal-like panel, or several fronts on one API. See X2 | user, 2026-12-06 |

## Cross-cutting design principles (user, 2026-12-06; ideas, not decided)

Each feature's design round checks itself against these.

### X1 Renderer-neutral middle layer

For export, it would be good to have a middle layer so the same scene can be played by a different renderer: render-riff's WebGPU engine, the user's PaleGL (WebGL2), or three.js. This extends Q74 (one engine-neutral export format, WebGPU player here, optional WebGL2 player on PaleGL) with three.js as a further target. It covers not only the scene but also VFX and, maybe, a shader graph (user: "maybe too much").

Claude's first read (to be checked in the design round): portability comes in tiers.
- Scene (actors, transforms, cameras, lights, params, timeline): plain data, portable to every target.
- Materials / shader graph: portable through code generation from one graph (WGSL here, GLSL ES 3.0 for PaleGL, three.js node materials / TSL). Hand-written GLSL slots are closer to GLSL ES than WGSL already, but use compute-only features in places.
- VFX: compute + storage buffers + atomics do not exist in WebGL2; a subset can run as ping-pong textures (Q74). The editor shows whether a scene fits a target's subset.

Data formats fixed early (scene file, script API, node graph output) decide what a player has to understand, so X1 is considered from F1 on, not only at F6.

User, 2026-12-12: switching the renderer side itself (e.g. a WebGL build on PaleGL) is likely, not only exporting to another player. Whenever it is implemented, new code should already assume it: a defined middle layer between the scene / timeline / scripts / editor and the renderer, and a defined set of capabilities (what a backend can and cannot do) so features are offered or hidden per backend. Next step: a read-only survey of where code depends on WebGPU / the current engine directly, then a design draft (Fable review, grilling) and a decision record.

User, 2026-12-13 (answers to draft r2): the second renderer (PaleGL WebGL2, three.js) is mainly an export / distribution player target ("配る用途ですねデモを"), not an in-app switch; the editor stays WebGPU (a "view as export target" preview comes with F6). Decided in [0030](../../decisions/0030-x1-renderer-neutral-layer.md): `packages/features` catalogue + target profiles with per-effect feature ids, ratchets C1-C8; tasks X1-1..X1-6 (A1-A3) now; protocol DTOs and gating / fit report (A4 / A5) with F6.

### X2 Easy for an AI to drive

The design should make it easy for an AI to give the editor instructions (CLI, a terminal-like window, etc.; user). Claude's first read:
- One command / query API at the core, used by every front (palette, keys, MIDI, CLI, MCP, a terminal panel). The renderer already has a command registry (`apps/desktop/src/renderer/src/commands/registry.ts`, ids + args + enabled / disabledReason); the question is exposing it outside the editor window with structured results and state readback (scene, selection, errors, a frame capture).
- Text formats an AI can read and edit directly: scene files, scripts (TS), node graphs (readable JSON, stable ids, diff-friendly), so many tasks need no API at all.
- Fronts: MCP (like the Unity MCP the user already uses) and a CLI over a local socket are cheap on top of the API; an in-editor terminal is a later option.
- Output that AI can check: errors with locations (already for GLSL), frame captures, Frame Debugger data.

## Order (agreed 2026-12-06)

1. F7 minimal slice first: core command / query API outside the editor window + one front (MCP). Read state (scene, selection, errors), list / run commands, capture a frame. X2 layer 1 (AI-readable data formats) fixed as a decision here. Reasons: the core is cheapest while there are few commands; it lets the agent verify the app directly while building F1 onwards. Do not overbuild: each later feature adds its own commands.
2. F1 Scripts: decide how much the script API shares with the core API; X1 checked here.
3. F2 Timeline after F1 (decide what timeline vs scripts drive).
4. F3 Render graph view and F5 iPhone control: independent, can run in parallel.
5. F4 Node graph: largest; after F1 / F2 settle the editing model.
6. F6 Export implementation.

## Task breakdown

Filled in per feature by its own plan.

## Decision log

- 2026-12-06: scope F1-F6 agreed as needed (user). Middle layer recorded as a memo.
- 2026-12-06: order agreed (user ok): F7 minimal slice -> F1 -> F2 -> F3 / F5 -> F4 -> F6. X2 layer 1 is a standing rule from now; layer 2 (core API) early; layer 3 fronts thin, terminal panel later.
- 2026-12-06: X1 widened to VFX and maybe a shader graph; X2 (AI-drivable design) and F7 added (user).
- 2026-12-13: X1 A1-A3 done (plan in completed/x1-neutral-layer.md; ratchets C1-C8, packages/features).
- 2026-12-21: F4 designed (0043): effect stacks, VFX first, then materials, then post; spikes G-S1 / G-S2 next.
- 2026-12-13: X1 decided (0030, user answers to draft r2): export-target framing, A1-A3 now (X1-1..X1-6), A4 / A5 with F6, render-host split deferred.

## Progress log

- 2026-12-06: roadmap created.
- 2026-12-06: F7 designed (0021 adopted), plan f7-ai-control.md.
- 2026-12-06: F7 slice done (AI01-AI06 + review fixes R701-R704), not pushed.
- 2026-12-06: F7 tried out through `.mcp.json` (one diagnostics-position bug fixed, c9bc8ff); plan moved to completed/.
- 2026-12-06: F1 designed (grilling rounds 1-10, scope re-defined from the user's principles), 0022 adopted, plan f1-scripts.md (slices A-D).

## Open questions

- Whether the middle layer is a scope item of its own or part of F6.
- Shader graph: in scope or not (user unsure).
- F7 front(s): CLI, MCP, terminal panel.
- VJ features as a plugin (user 2026-12-08, idea): many projects only build a scene and export it, so the live / VJ side (Show layout, panic, MIDI decks, ...) could be an optional plugin. Revisit with the extension toggles (F5 / 0022 D).
- Scene data model (user 2026-12-08). Storage stays JSON (AI-friendliness comes from the shape and from types, not the format). Planned: fold the actor into components (entity = transform + components; UE's Actor is a container of components and UE6's Scene Graph, built on Verse, keeps only entities and components; Unity GameObject), after F1 slice B and before slice C (scene v6, decision + Fable review). Agreed for v6 too (user 2026-12-08): rotation stored in degrees in the file as UE's `FRotator` / Sequencer (keeps the user's value, multi-turn keys for F2; quaternions at run time; script API takes both); done 2026-12-08 as scene v6 / v7 (decision 0024: primary component, YXZ degrees). Later: scene types generated for scripts (UEFN `Assets.digest.verse`), defaults omitted in files, entity paths in API ops, prefabs / file split (SD01).

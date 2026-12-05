# Stage 5 roadmap: features after stage 4

- Started: 2026-12-06
- State: planning (scope agreed, order and designs not yet)
- Related: spec/lidar-livecoding.md "段階5", decisions/0007, 0008, 0014 (Q33), 0015 (Q55, Q72-Q75)

This is the umbrella list. Each feature gets its own design round (grilling -> decision -> its own plan in `active/`) before implementation, like stage 4.

## Goal

The editor covers the user's production loop: scripted behaviour, timeline, node-based VFX / materials, a view of the render graph, control from the iPhone, and demos exported for other people.

## Scope (user, 2026-12-06: all of these are needed)

| # | Feature | Notes | Source |
|---|---|---|---|
| F1 | Scripts | Script component, `scripts/<name>.ts`, hot reload, runs on the output side, writes only the runtime layer (draft in 0015). Runtime create / destroy and prefabs follow from it | 0015 Q55 |
| F2 | Timeline (E5) | Timeline asset per scene (0014 Q33). Split of roles with scripts to be designed | spec 段階5 |
| F3 | Render graph view (E3) | Show passes and resources of the graph; Frame Debugger already shows one frame per pass | spec 段階5 |
| F4 | Node graph (E4) | Niagara-like VFX graph and material graph (0008) | spec 段階5 |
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

### X2 Easy for an AI to drive

The design should make it easy for an AI to give the editor instructions (CLI, a terminal-like window, etc.; user). Claude's first read:
- One command / query API at the core, used by every front (palette, keys, MIDI, CLI, MCP, a terminal panel). The renderer already has a command registry (`apps/desktop/src/renderer/src/commands/registry.ts`, ids + args + enabled / disabledReason); the question is exposing it outside the editor window with structured results and state readback (scene, selection, errors, a frame capture).
- Text formats an AI can read and edit directly: scene files, scripts (TS), node graphs (readable JSON, stable ids, diff-friendly), so many tasks need no API at all.
- Fronts: MCP (like the Unity MCP the user already uses) and a CLI over a local socket are cheap on top of the API; an in-editor terminal is a later option.
- Output that AI can check: errors with locations (already for GLSL), frame captures, Frame Debugger data.

## Proposed order (Claude, 2026-12-06; PROPOSED, not agreed)

1. F1 Scripts first: runtime create / destroy, F2 and F6 build on it (Q72 puts export after scripts).
2. X1 / X2 checked in F1's design round (script API portable to other renderers and drivable by an AI); F7's core API designed with F1, since scripts and external control may share it.
3. F2 Timeline after F1 (decide what timeline vs scripts drive).
4. F3 Render graph view: small and independent, can run in parallel.
5. F5 iPhone control: separate track (iOS + transport), can run in parallel.
6. F4 Node graph: largest; after F1 / F2 settle the editing model.
7. F6 Export implementation.

## Task breakdown

Filled in per feature by its own plan.

## Decision log

- 2026-12-06: scope F1-F6 agreed as needed (user). Middle layer recorded as a memo.
- 2026-12-06: X1 widened to VFX and maybe a shader graph; X2 (AI-drivable design) and F7 added (user).

## Progress log

- 2026-12-06: roadmap created.

## Open questions

- Order (above is a proposal).
- Whether the middle layer is a scope item of its own or part of F6.
- Shader graph: in scope or not (user unsure).
- F7 front(s): CLI, MCP, terminal panel.

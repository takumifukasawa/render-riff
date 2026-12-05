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

## Memo: a renderer-neutral middle layer (user, 2026-12-06, idea, not decided)

For export, it would be good to have a middle layer so the same scene can be played by a different renderer: render-riff's WebGPU engine, the user's PaleGL (WebGL2), or three.js. This extends Q74 (one engine-neutral export format, WebGPU player here, optional WebGL2 player on PaleGL) with three.js as a further target. To consider in the F6 design and, earlier, wherever data formats get fixed (scene file, scripts' API, node graph output), since those decide what a player has to understand.

## Proposed order (Claude, 2026-12-06; PROPOSED, not agreed)

1. F1 Scripts first: runtime create / destroy, F2 and F6 build on it (Q72 puts export after scripts).
2. Middle-layer design (F6's format) early, as a design round only: F1's script API and F4's graph output should be expressible for other renderers.
3. F2 Timeline after F1 (decide what timeline vs scripts drive).
4. F3 Render graph view: small and independent, can run in parallel.
5. F5 iPhone control: separate track (iOS + transport), can run in parallel.
6. F4 Node graph: largest; after F1 / F2 settle the editing model.
7. F6 Export implementation.

## Task breakdown

Filled in per feature by its own plan.

## Decision log

- 2026-12-06: scope F1-F6 agreed as needed (user). Middle layer recorded as a memo.

## Progress log

- 2026-12-06: roadmap created.

## Open questions

- Order (above is a proposal).
- Whether the middle layer is a scope item of its own or part of F6.

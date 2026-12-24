# decisions — 決定記録

1 決定 = 1 ファイル。`NNNN-kebab-title.md`。書き換えず、覆す時は新しい決定を足して旧決定に「superseded by NNNN」を書く。

| # | タイトル | 状態 | 日付 |
|---|---|---|---|
| [0001](0001-desktop-stack.md) | Desktop app stack and repository layout | adopted | 2026-11-25 |
| [0002](0002-shader-compiler.md) | GLSL -> WGSL compiler runtime and source map | adopted | 2026-11-25 |
| [0003](0003-visual-layers-css.md) | Visual layers, CSS and editor presentation | adopted | 2026-11-25 |
| [0004](0004-ios-sender.md) | iPhone sender is self-built, not Record3D | adopted (signing superseded by 0005) | 2026-11-25 |
| [0005](0005-stage2-transport.md) | Stage-2 transport: own TCP protocol (usbmux + Wi-Fi), NDI kept as future input | adopted (link policy refined by 0006) | 2026-11-25 |
| [0006](0006-usb-first-wifi-optional.md) | USB default; Wi-Fi opt-in, pairing + encryption before stage use | adopted | 2026-11-26 |
| [0007](0007-capture-feature-plugins.md) | Capture features as plugins (body skeleton etc.), switchable per feature | draft | 2026-11-26 |
| [0008](0008-vfx-particle-framework.md) | VFX-Graph-like particle framework (lanes, blocks, graph-shaped data) | adopted | 2026-11-26 |
| [0009](0009-3d-grid-field.md) | World-space 3D grid field (density, atomics, editable fieldUpdate) | adopted | 2026-11-26 |
| [0010](0010-own-render-pipeline.md) | Own rendering pipeline (no three.js); design properly before stage 4 build | adopted | 2026-11-26 |
| [0011](0011-stage4-pipeline-design.md) | Stage-4 pipeline design (windows, languages, color, graph, time, lighting, scene data) | adopted | 2026-11-27 |
| [0012](0012-palegl-porting-policy.md) | Porting from PaleGL (own code MIT; third-party per file) | adopted | 2026-11-27 |
| [0013](0013-editor-ui-shell.md) | Editor UI shell (Production / Show layouts, inspector from params, command registry; command scope addendum) | adopted (design provisional) | 2026-11-28 |
| [0014](0014-scene-document-and-editing.md) | Scene document and editing (editor owns it, 4 ops in transactions, scene / runtime layers, scene + timeline files) | adopted | 2026-11-28 |
| [0015](0015-actors-cameras-editor-helpers.md) | Actor types + components, cameras (Main Camera + virtual cameras, iPhone Camera), extensions via registries, editor-only helpers, rotate gizmo | adopted | 2026-11-29 |
| [0016](0016-project-folders.md) | Project folders outside the app (project.json, sample project = repo sketches/, File > New / Open, Project panel = whole folder) | adopted | 2026-11-29 |
| [0018](0018-one-engine-several-views.md) | One engine, several views (Scene view rendered by the editor-side engine; layouts A / B / keep, measured in SV01) | proposed | 2026-12-01 |
| [0019](0019-orchestrator-light-recheck.md) | The orchestrator does not re-run the implementer's full task check (fast checks only on an unchanged commit; --full before push) | adopted | 2026-12-05 |
| [0020](0020-game-view-resolution.md) | Game view: aspect / resolution menu (Free Aspect, fixed, iPhone kept) and scale slider, preview only (the real output keeps its size) | adopted | 2026-12-05 |
| [0021](0021-ai-control-interface.md) | AI / external control interface (F7 slice: socket in main + routing, JSON-RPC, MCP bridge) and AI-friendly data formats | adopted | 2026-12-06 |
| [0022](0022-scripts-components-modules.md) | F1 Scripts: scripts are user-defined component types (component list per entity), modules / plugins by import path, lifecycle + systems, no hot reload | adopted | 2026-12-06 |
| [0023](0023-script-driven-values-in-play.md) | Script-driven values during Play: no ghost, read-only (changes 0022 C) | adopted | 2026-12-07 |
| [0024](0024-scene-v6-entities-and-rotation.md) | Scene v6 / v7: entity = transform + components (primary component), rotation stored as YXZ degrees (changes 0014, 0015, 0022 C) | adopted | 2026-12-08 |
| [0025](0025-e2e-related-selection.md) | e2e related selection for `harness check --since` (changed specs + area map + smoke; unmapped app code / e2e infra -> all); `--full` unchanged | adopted | 2026-12-09 |
| [0026](0026-frame-budget-asserts-attributed.md) | frame-budget e2e asserts (A11, A7, restart) count only over-2-vsync intervals inside the measured action's time (CS03; idle drops CS06) | accepted | 2026-12-09 |
| [0027](0027-e2e-scope-areas-and-unmapped-default.md) | e2e scope by feature areas (task `test_scope.areas`); unmapped app code selects smoke + import neighbourhood + core sets instead of every spec (replaces that rule of 0025) | accepted | 2026-12-10 |
| [0028](0028-f2-timeline.md) | F2 Timeline: integer-tick asset, UE-Sequencer-like tracks / clips / easing (exact math), bindings by name, timeline as the top layer, Edit preview (changes 0022) | adopted | 2026-12-11 |
| [0029](0029-f2-b1-timeline-editing.md) | F2 B1 timeline editing: editor-owned timeline documents (generic ops, replace transactions, undo per file), one seq series with editor-target reads, echo suppression in main, `timeline.state` push, Timeline panel (refines 0028 §9 / §11) | adopted | 2026-12-12 |
| [0030](0030-x1-renderer-neutral-layer.md) | X1 renderer-neutral layer: export targets declare features, backend-free feature catalogue (`packages/features`), ratchets against new WebGPU coupling; A1-A3 now, protocol DTOs / gating with F6 (amends 0011 #22) | adopted | 2026-12-13 |
| [0031](0031-f2-b2-record-mode.md) | F2 B2 Record mode: field edits become keys at the playhead through a router at the field call sites, selection-restricted effective values, B2a now (inspector + gizmo + toolbar / badge, undo via an Undo action), key markers / Pilot / params / edit journal later (refines 0028 §5, 0029 §7 / §8; amends nothing) | adopted | 2026-12-13 |
| [0032](0032-f2-b2b-key-markers.md) | F2 B2b Inspector key markers and click-to-key: a marker per animatable row (untracked / animated / partial / keyed + blocked), a click adds / removes a key at the playhead with Record on or off and never writes the scene, `timeline.keyField` / `removeFieldKey`, `commands.list` `checked` (refines 0031 B2b; amends nothing) | adopted | 2026-12-13 |
| [0033](0033-f2-curve-editor.md) | F2 CE curve editor: Dope / Curves toggle in the Timeline panel, tangent modes Auto / User / Break stored + Flat / Linear / Constant actions, shape-kept key insert, one clip bar per compound property with key-only channel rows, `timeline.setTangentMode` / `setInterpolation` / `goToKey` (refines 0029 §9; amends nothing) | adopted | 2026-12-14 |
| [0034](0034-inspector-scope.md) | Inspector shows the selection only; global sections (Post Process shortcut, Output, Render, MIDI, Modules, Editor look) only with nothing selected; a separate settings panel later | adopted | 2026-12-15 |
| [0035](0035-f2-clip-operations.md) | F2 clip operations: split at the playhead partitions keys with shape-kept boundary keys, `+ Clip` in gaps, duplicate / copy / paste, trim / extend to the playhead; no overlap in a track; AE shortcuts (Mod+Shift+D, Alt+[ / ], Mod+D); first clip still spans the timeline (refines 0029 §9, keeps 0031 D3) | adopted | 2026-12-15 |
| [0036](0036-f2-add-track-two-steps.md) | F2 adding tracks in two steps: toolbar `+ Track` adds an entity (all scene entities, selection first, search) or a scene param directly (search + tree), a `+` on each entity row adds its properties; empty entity row = a clipless placeholder track (no format change), kept after the last track only when added through `+ Track`; kit TreePicker | adopted | 2026-12-15 |
| [0037](0037-f2-c-audio-events-bpm.md) | F2 slice C: audio row + audio clock (anchored to the heard time, hold while scrubbing, 2 s load wait, A/V offset setting), tempo with one Frames / Beats switch and 1/4-beat snap, event tracks + markers (a cue jumped to then played fires once; K places cues while playing), Show deck Elapsed; optional file fields, no version bump | adopted | 2026-12-15 |
| [0038](0038-ui-input-kit-package.md) | UI input kit: a dependency-free workspace package first (theme variables incl. status colours, shared mechanics, one component per input, layout parts), then its own repository, then the desktop kit migration | adopted | 2026-12-16 |
| [0039](0039-implementer-check-and-e2e-rerun.md) | Implementer checks through `harness check --task` (5-line summary, rerun + classify); e2e part limited to changed specs (`E2E_CHANGED_SPECS_ONLY`); failed e2e specs rerun alone (`scripts/rerun-failed-e2e.sh`); 60-turn tasks with entry points | adopted | 2026-12-19 |
| [0040](0040-timing-tests-by-scope.md) | Timing (T) e2e tests tagged `@perf` / `@timing` run in task checks only for perf scopes; `--full` runs them as a second phase (`scripts/perf-check.sh`) | adopted | 2026-12-19 |
| [0041](0041-vernia-ui-in-desktop.md) | vernia-ui (^0.3.3) in the desktop app: DG5 started with one field; since DG6 every kit input part (Button / IconButton, TextField, Checkbox, Toggle, Segmented pairs, NumberField, ColorField, VectorField) is a vernia-ui part inside; theme root = `<html>`, sizes and face from the desktop tokens | adopted | 2026-12-20 |
| [0042](0042-plugin-ui-in-own-panel.md) | A plugin's UI lives in its own panel and goes away with the plugin; nothing of a plugin in the header, the capture bar or the Inspector | adopted | 2026-12-21 |
| [0043](0043-f4-effect-stacks.md) | F4: text-first Niagara-like effect stacks (emitter / initialize / update / render, attributes instead of edges, param expressions, custom GLSL modules), per-entity pools, rebuild on edit, materials as GLSL + params, post passes at insertion points + priority (UE5), render graph stays code; node canvas after trial | adopted | 2026-12-21 |
| [0044](0044-f6-web-player-export.md) | F6 exports a web player folder: served over http(s), WebGPU only with a user-placed fallback, start screen + fullscreen, iPhone input reported as missing | adopted | 2026-12-22 |
| [0045](0045-ai-chat-panel.md) | No AI chat panel for now: AI works through MCP from an outside client; when to reconsider, and a thin ACP client if so; `params.set` refuses `panic.mode` / `play.standalone` | adopted | 2026-12-24 |
| [0046](0046-user-post-passes.md) | User post passes: every `post/*.post.json` of the project, three insertion points + priority; the two old slots stay; no per-scene override, no depth inputs in the first version | adopted | 2026-12-24 |
| [0047](0047-app-mcp-bridge-package.md) | The external API's mechanics (socket, token, routing, method traits, MCP server) are a separate npm package, `app-mcp-bridge` | adopted | 2026-12-24 |

## テンプレート

```markdown
# NNNN: タイトル

- 日付: YYYY-MM-DD
- 状態: 採用 / 廃止（superseded by NNNN）

## 背景
## 採用案
## 落選案と落選理由
## 影響・やり直す条件
```

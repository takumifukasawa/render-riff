# SV02: the engine draws the Scene view's editor parts

- Started: 2026-12-04. Decision: [0018](../../decisions/0018-one-engine-several-views.md) (K, addenda 2026-12-04).
- State: `.harness/state/` (task-orchestrate). Branch `stage4`.

## Goal
The gizmo, selection outline, light / camera helpers, grid and icons are drawn by the engine in the output process, in the same frame as the scene, Unity / UE-like. The editor keeps only input and hit-testing. The output process layout does not change (0018 K).

## Acceptance (whole plan)
- With the flag on, every part the 2D overlay draws today is drawn by the engine in the Scene view only (never in the Game view tab or the output).
- The drawn gizmo and the editor's hit-testing agree (a click on a drawn handle hits that handle).
- Gizmo and object are in the same frame during a drag (no `docSeq` matching needed for engine-drawn parts).
- The last task makes it the default, deletes the 2D drawing, and the full check passes. Output frame budget rows (A6 / A11) unchanged.

## Tasks
| id | what | depends | model | status |
|---|---|---|---|---|
| SV02a | Editor -> engine view data (selection, tool, hot / active handle, pilot, Live lock) + dev flag; the output computes the part lists (helpers, icons, ghosts, gizmo target) from its scene doc. Pure modules shared, no drawing yet | - | opus | done (587f7fa) |
| SV02b | Anti-aliased line renderer (screen-space quads, width, dash, alpha, depth-tested or not) in the `hud` queue; existing helper-pass grid / axes / frustum move onto it; light / camera helpers and ghost frustums drawn from SV02a | SV02a | opus | done (6342bbe) |
| SV02c | Icons: atlas rasterised from `actorIconShapes`, camera-facing constant-size quads, ghost alpha, selected tint | SV02a | opus | done (a79a3ff) |
| SV02d | Solid gizmo: move arrows (cylinder + cone), plane handles, screen-plane handle, rotate tori + view ring; constant screen size; hot yellow; Live lock grey; always on top. Mesh layout matches `gizmo-math` hit-testing | SV02b | opus | done (cb282fa) |
| SV02e | Selection outline: mask of selected meshes / SDF objects, edge pass, occluded part faint; shape-less actors via icon / helper highlight | SV02a | opus | todo |
| SV02h | Camera frustum reads as a frustum (user 2026-12-05, Unity-like): real near / far kept, near and far planes get a faint fill, the far side is capped for display where it leaves the view so the box shape reads | SV02b | opus | todo |
| SV02g | Scale tool, new end to end (user 2026-12-05): tool + shortcut, hit-test and drag math, inspector update via the existing commands, engine-drawn cube-tipped handles in the SV02d style; 2D overlay gets the same handles until SV02f | SV02d | opus | todo |
| SV02i | Free (trackball) rotate: dragging on the rotate gizmo's sphere surface, inside the axis rings, rotates freely (Unity-like); hit-test + drag math as pure functions, drawn sphere hint in the SV02d style (user 2026-12-05, "かも": confirm before starting) | SV02g | opus | todo |
| SV02f | Switch the default, delete the 2D drawing (keep input), e2e / latency spec updates, architecture.md + 0018 notes; keep the C402 Live-lock note text when the engine draws the gizmo | SV02b-e, SV02g, SV02h | opus | todo |

Run one at a time (they share `host-graph.ts` and the `hud` queue). The user checks the look after SV02b, SV02d and SV02e. Order after SV02d: SV02h, SV02g, SV02i, SV02e, SV02f.

## Decision log
- 2026-12-04 SV02-Q1..Q4 answered (0018 addendum): new AA line renderer, UE-style solid gizmo, shape-following outline, flag then one switch-over.
- 2026-12-05 SV02b look check (user): overall good; open-V arrow heads accepted. Camera frustum: near / far are hard to read -> SV02h, Unity-like (real near / far, faint plane fill, far capped for display); dropped: a short fixed-size UE-style pyramid, and both. Scale tool does not exist yet (only move / rotate) -> new task SV02g after SV02d; dropped: folding it into SV02d (too big), leaving it out.

## Progress
- 2026-12-04 SV02a merged (587f7fa): `sceneViewPartsOf` (scene-view/scene-view-parts.ts) gives the output world-space lines / icons / gizmo / selected ids from its scene doc + the editor's `sceneView.state` (sent on change). Flag `RENDER_RIFF_ENGINE_GIZMOS=1` (page `?engineGizmos=1`, `engineGizmosOn()`). The Live-lock note and the Play state are derived in the output with the same pure functions, not sent (same values). Task check: 19 pass, 1 e2e fail = window-split A11 (vsync budget, tech-debt watch list), 3/3 alone. For SV02b: compute the parts inside the scene view render with the camera about to be used (today they are computed after the frame, for the test hook).
- 2026-12-05 SV02b merged (6342bbe): `expandLines` (stage3/view/line-renderer.ts) expands segments to screen-space AA quads (CSS-px width, dash, arrow, depth-tested or `depthTest:false`). The helper pass draws grid / axes / capture frustum with it; with the flag on it also draws the light / camera helpers and ghost frustums (Scene view only, behind geometry), and the 2D overlay stops drawing those to avoid a double draw. Parts are computed in the helper pass's prepare with the frame camera (`SceneView.helperFrame(cam)` -> `SceneTabSurface.parts(camThunk)`). Task check: 20 pass. Open for the look check: arrow heads are open V's (two line quads), the 2D overlay had filled triangles.
- 2026-12-05 SV02c merged (a79a3ff): an icon atlas rasterised in the output from `actorIconShapes`; with the flag on, the helper pass draws actor icons after the lines as camera-facing constant-size quads at the editor's `iconLayouts` (stage3/view/icon-billboard.ts, always on top, ghosts translucent, selected tinted, Scene view only); the 2D overlay stops drawing icons (hit-testing unchanged). Task check: 20 pass. architecture.md / 0018 lines for SV02b-c are left for SV02f.
- 2026-12-05 SV02d merged (cb282fa): solid move / rotate gizmo mesh (stage3/view/gizmo-mesh.ts: cylinder + cone arrows, plane squares, screen circle, tori + view ring) from the hit-tested layouts; the helper pass draws it last into a 4x MSAA layer with its own depth and lays it over the picture (covers icons too, so the SV02c icon e2e measures with the Rotate tool). Hover yellow, Live lock grey, Scene view only; the 2D overlay stops drawing the gizmo with the flag on. Known gap (flag on only): the C402 Live-lock note text is not drawn -> SV02f. SV02g adds `cube` to `AxisTip` + an `addBox` primitive. Task check: 20 pass.
- 2026-12-05 PNL01 merged (76773df, outside SV02; found during the SV02d look check): Window > Panels > Scene view did not bring the tab into Production for the user. Not reproduced from a fresh profile; fixed for the two saved-dock shapes that do it: a Show-shaped dock stored as Production (rejected by `savedDockUsable`) and a hidden / maximized-away group (`revealInDock`). Task check: 20 pass. The user's current ui-layout.json is healthy, so the original shape is unknown. The layout switch is F5 (Cmd+Shift+L is code overlay / split).
- 2026-12-05 SV02d look check (user): gizmo OK. Scale still missing (= SV02g, planned). Wants, tentatively, free rotate by dragging the rotate gizmo's sphere surface -> SV02i (confirm before starting).
- 2026-12-05 WS01 merged (6083e36, outside SV02): the real cause of "Scene view not visible in Production": a Scene / Game view tab hidden and shown again at the same size stayed `hidden` ("Waiting for output…"), because `setViewSceneTabClient` (scene-view/scene-tab-client.ts) never notified its listeners; e2e from a user-shaped saved layout at 1280 / 1800 / 760 px. Plus Blender-style layout tabs in the header (command `layout.set {name}`; 0013 addendum 2026-12-05). Task check: 19 pass, e2e 239 / 2 fail: grade A7 (passes alone, load) and header.spec status chips (fails at the base too -> tech-debt 2026-12-05, HDR01).

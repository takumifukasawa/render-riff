# Stage 3: Rcam4-like display and real-world compositing

- Started: 2026-11-26
- Status: in progress
- Related: docs/spec/lidar-livecoding.md (段階3の合意), docs/decisions/0008, 0009 (0007 later)

## Goal
M1 point cloud as particles spawned from depth; M2 first-person AR composite where a hand occludes a world-fixed cube; M3 world-persistent particles with live GLSL editing while a recording loops. VFX-Graph-like framework, lanes, MIDI, 3D grid.

## Tasks (dependency order)

| # | Task | Status | Model | Device |
|---|---|---|---|---|
| T301 | Orientation in frame metadata + Mac correction | done | sonnet | check |
| T302 | Camera system (1st / 3rd person, 16:9 crop, switch animation) | done | opus | no |
| T303 | MIDI input + mapping config | done | sonnet | no |
| T304 | Particle framework core + PointCloud (M1) | done | opus | no |
| T305 | Background pass + occlusion cube (M2) | done | opus | no |
| T306 | Trails (GPU events + strips) | done | sonnet | no |
| T307 | Voxels (mesh output) | done | sonnet | no |
| T308 | 3D grid + shared-buffer contract | done | opus | no |
| T309 | Stage-1 particles as a lane; editor function switching | done | sonnet | no |
| T310 | Demo recordings (2 clips: pan; hand + person) | done | - | yes |
| T312 | Param declarations + package split (params, vfx, gpu-pass) | done | opus | no |
| T313 | Electron never takes focus (LSUIElement copy) | done | sonnet | no |
| F301 | Review fixes: GPU robustness | done | sonnet | no |
| F302 | Review fixes: field example, sketch watch caps, preset keys | done | sonnet | no |
| T314 | Landscape-only phone app, orientation from the camera pose | done | opus | yes |
| T315 | Orientation resets on a fresh stream; HUDs above the overlay editor | done | sonnet | yes |
| T316 | Orientation modes (landscape-auto / lock / 4-way), bottom-left status panel | done | sonnet | yes |
| T317 | Capture controls keep a fixed layout during playback | done | sonnet | no |
| T318 | Background windows off-screen (never ordered above the user's windows) | done | opus | no |
| T319 | Tech debt: e2e sketch root, compiler restart UI, CSP, connection chip, free-particles anchor | done | sonnet | no |
| T320 | Tech debt: build-wasm target dir, renderer types, averaged GPU timers | done | sonnet | no |
| F303 | Review fixes: HUD lane controls, Cmd+Shift+C, view transition, camera fit | done | sonnet | no |
| T311 | M1-M3 E2E on recordings + GPU budget (synthetic clip; real clip after T310) | done | sonnet | no |

Parallel batches: {T301, T302, T303} -> {T304, T305} -> {T306, T307, T308, T309} -> T311; T310 when the phone is available after T301. Worktrees via Orca CLI.

## Decision log
- 2026-11-26: design agreed via grilling (Q1-Q29); user delegated parallelism.

- 2026-11-26: T310 on device: both clips (landscape, rotation lock ON) were tagged portrait (UI orientation) -> T314 (pose-derived orientation, landscape-only app). Device check: correct orientation after T314; Stop/Play flash fixed by T315 (user-confirmed). Real-clip budget recorded in docs/references/stage3-budget.md. The pan-only clip has no person, so human-only lanes (PointCloud, Trails) do not spawn there: real-clip e2e needs a clip with a person.

## Progress log
- 2026-11-26: plan created; starting T301-T303.

## Open questions
- (none)
- 2026-11-26: integration tasks T304i/T306i/T308i/T309i merged parallel VFX work (registry table).
- 2026-11-26: T311 uses a synthetic, deterministic demo clip (generated on demand, ~24 MB, not committed) because the phone was unavailable; real clips (T310) swap in via RENDER_RIFF_DEMO_CLIP. Budget: 3 lanes 0.20 ms median GPU compute, frame p95 7.3 ms (docs/references/stage3-budget.md).
- 2026-11-26: final review (4 perspectives, 0 high) -> F301-F303. User decisions: stage-3 toggle Cmd+Shift+C (L was taken by the layout toggle), lane controls in the HUD now and on the iPhone later, PointCloud throttle follows the view transition (manual wins), MIT license + THIRD_PARTY_NOTICES.md.

- 2026-11-26: T310 on device: both clips (landscape, rotation lock ON) were tagged portrait (UI orientation) -> T314 (pose-derived orientation, landscape-only app). Device check: correct orientation after T314; Stop/Play flash fixed by T315 (user-confirmed). Real-clip budget recorded in docs/references/stage3-budget.md. The pan-only clip has no person, so human-only lanes (PointCloud, Trails) do not spawn there: real-clip e2e needs a clip with a person.

## Progress
- 2026-11-27: overnight: T317-T320 merged (controls layout, off-screen background windows, tech debt), full check 18/18, leak-audit clean. S401/S402 spikes and the stage-4 draft are stage-4 inputs.
- Remaining: user OK to push, device check of T316 (portrait hold keeps landscape), then merge stage3 into main and move this plan to completed.

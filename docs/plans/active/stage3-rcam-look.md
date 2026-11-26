# Stage 3: Rcam4-like display and real-world compositing

- Started: 2026-11-26
- Status: in progress
- Related: docs/spec/lidar-livecoding.md (段階3の合意), docs/decisions/0008, 0009 (0007 later)

## Goal
M1 point cloud as particles spawned from depth; M2 first-person AR composite where a hand occludes a world-fixed cube; M3 world-persistent particles with live GLSL editing while a recording loops. VFX-Graph-like framework, lanes, MIDI, 3D grid.

## Tasks (dependency order)

| # | Task | Status | Model | Device |
|---|---|---|---|---|
| T301 | Orientation in frame metadata + Mac correction | todo | sonnet | check |
| T302 | Camera system (1st / 3rd person, 16:9 crop, switch animation) | todo | opus | no |
| T303 | MIDI input + mapping config | todo | sonnet | no |
| T304 | Particle framework core + PointCloud (M1) | todo | opus | no |
| T305 | Background pass + occlusion cube (M2) | todo | opus | no |
| T306 | Trails (GPU events + strips) | todo | sonnet | no |
| T307 | Voxels (mesh output) | todo | sonnet | no |
| T308 | 3D grid + shared-buffer contract | todo | opus | no |
| T309 | Stage-1 particles as a lane; editor function switching | todo | sonnet | no |
| T310 | Demo recordings (2-3 clips) | todo | - | yes |
| T311 | M1-M3 E2E on recordings + GPU budget | todo | sonnet | no |

Parallel batches: {T301, T302, T303} -> {T304, T305} -> {T306, T307, T308, T309} -> T311; T310 when the phone is available after T301. Worktrees via Orca CLI.

## Decision log
- 2026-11-26: design agreed via grilling (Q1-Q29); user delegated parallelism.

## Progress log
- 2026-11-26: plan created; starting T301-T303.

## Open questions
- (none)

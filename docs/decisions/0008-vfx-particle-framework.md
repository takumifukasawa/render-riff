# 0008: VFX-Graph-like particle framework on WebGPU (stage 3)

- Date: 2026-11-26
- Status: adopted
- Related: 0001, 0002 (GLSL->WGSL live compile), 0007 (feature plugins), 0009 (3D grid); reference: the user's LiMixer / Rcam4 Visualizer (Unity VFX Graph)

## Context
The user wants particles built like Unity VFX Graph (as in LiMixer), not a per-frame CPU-rebuilt point cloud, and wants the definition to be convertible to a node editor later. LiMixer facts (2026-11-26 survey): effects sample the depth map at random or grid UVs (unproject with inverse projection/view), filter by confidence + human/non-human per effect, simulate in world space with lifetimes; Throttle scales spawn rate only (Sparkles: rate = Throttle^2 x 500000); lanes sleep when Throttle <= 0.01 for 1 s; trails are particle strips fed by GPU events from head particles. Initial values: PointCloud cap 98304, grid ~320x240, quad size 0.004, conf >= 0.2, human only; Voxels cap 8192, rate 20000, life 0..0.4 s, cube mesh 0.01, grid snap, conf >= 0.1; Trails heads cap 1024 rate 200000 life 1.4 s, 60 events/s, strips 512 x 32 points, 0.15 s, additive.

## Decision
- Effects are composed in code/config from GLSL blocks with typed inputs/outputs, staged as spawn -> initialize -> update -> output. The effect definition is graph-shaped data (nodes = blocks, typed ports, edges) so a node editor can be added later without changing the runtime.
- Spawn sources: depth texture at random UVs or a grid; per-effect filter (confidence minimum, include human, include non-human). Unprojection uses frame intrinsics + cameraToWorld (ARKit conventions, converted once on the Mac).
- Particles live in world space with lifetimes and capacity; GPU events let a parent spawn children (used by trail strips; reusable for splits). Outputs: point, quad, mesh, strip.
- Lanes: many effects resident at once; spawn rate = base x Throttle^2; default off; a lane with Throttle <= 0.01 for 1 s does no compute or draw. Throttle/params bind to MIDI knobs (Web MIDI -> midi[16], mapping in a config file).
- Live editing: each lane has its own editable `update` GLSL function (compiled through the stage-1 Naga path with source maps); spawn/init editing decided later.
- The stage-1 1M-particle system is migrated onto this framework as one lane; stage-1 acceptance e2e must stay green.
- First effects: PointCloud, Trails, Voxels with LiMixer initial values.
- Budget: 60 fps; the three effects at full throttle <= 8 ms GPU on M4 Pro; per-lane GPU time (timestamp-query) and live particle counts in the debug UI.

## Rejected
- Per-frame CPU point-cloud rebuild as the main representation (user: too heavy; not VFX-like).
- Node editor in stage 3 (expensive; conflicts with the live-coding feel). Kept possible via graph-shaped data.

## Superseded parts
- T406 (decision 0011 #12 / #4): the lane's `prepare` + `encode` per frame is replaced by a compute node (`simulate`, once per frame, one dispatch per fixed step, game camera) and a draw hook (`drawTransparent`, per view, no simulation). Lane behaviour (spawn, sleep, throttle) is unchanged; output blocks gained an `emissive` param. See `docs/architecture.md` "Compute node + draw hooks".

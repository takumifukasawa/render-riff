# 0010: Build our own rendering pipeline (no three.js); design it properly before building

- Date: 2026-11-26
- Status: adopted (direction); detailed design deferred to the start of stage 4
- Related: 0001, 0002 (GLSL live compile + source maps), 0008 (particle framework), 0009 (3D grid), spec 段階4

## Context
After stage 3 validates M1-M3, a real rendering pipeline is needed (one device + one frame loop, render graph, HDR targets, post-processing, multiple outputs). three.js (WebGPURenderer + TSL) was considered: it is the cheapest way to get lit materials (PBR, shadows, environment lighting) and post-processing, but it assembles shaders and caches pipelines itself, which works against this project's core (GLSL live editing with errors mapped back to GLSL, controlled pipeline swaps, fixed bind group layouts), and against deferred / heavily customised pipelines (custom G-buffers, clustered lighting, many particles as lights). Its WebGPU API also changes often between releases.

## Decision
- Build our own render graph on raw WebGPU; do not adopt three.js.
- Lit shading is brought in by porting well-known implementations (PBR BRDF, shadows, environment lighting; e.g. Filament notes / three.js shader chunks as references) as GLSL blocks, so lighting and post-processing are live-editable like everything else.
- Keep stage-3 rendering as explicit-input/output passes (`Pass` interface) so they move into the graph unchanged.
- **Process requirement (user):** when the pipeline is actually built (stage 4), first run a proper design phase (grilling + design doc + decisions: render graph model, targets/formats, forward vs deferred / clustered lighting, post chain, multi-output, frame loop unification, live-editing scope, budgets) before any implementation tasks.

## Rejected
- three.js WebGPURenderer as the renderer (or a hybrid sharing the GPUDevice): cheaper to start, but conflicts with live GLSL editing, pipeline control and deferred/custom pipelines; API churn.

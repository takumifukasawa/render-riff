# 0009: World-space 3D grid field (stage 3)

- Date: 2026-11-26
- Status: adopted
- Related: 0008, 0007 (shared buffers for skeleton later); reference: LiMixer density field (cell 0.125 m, uint fixed-point InterlockedAdd because Metal guarantees only uint atomics)

## Decision
- A world-anchored box grid (default 4 x 2.5 x 4 m, cell 0.125 m -> 32 x 20 x 32 cells), recentred by a key; size/cell configurable.
- Stage 3 quantity: density only, stored as fixed-point `atomic<u32>` (WGSL has no float atomics); depth points and particles splat into it via compute. Layout allows adding quantities (velocity) later.
- Per-frame decay + diffusion in a `fieldUpdate` GLSL function, live-editable like particle updates.
- First consumer: a particle block that avoids/collides using the density gradient. Debug views: slice heatmap and boxes for dense cells.
- Shared-buffer contract: the grid (and later skeleton buffers) is declared with name, element size and version, checked at runtime by every reader/writer; mismatches are errors (LiMixer's silent stride mismatch is the counter-example).
- Later on top of this: metaballs (marching cubes), fluid, lattice pulse.

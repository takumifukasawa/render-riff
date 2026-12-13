# X1 renderer-neutral layer, A1-A3

Status: started 2026-12-13. Decision: [0030](../../decisions/0030-x1-renderer-neutral-layer.md) (user answers 2026-12-13: export / demo-distribution targets; A1-A3 now; A4 / A5 with F6).

## Goal
Stop new WebGPU coupling outside the renderer (ratchets), add the backend-free feature catalogue `packages/features` with per-target declarations, and move the neutral data there. No behaviour change.

## Acceptance
- Every task of 0030 §5 merged with its acceptance; `harness check --full` green at the end; final review once.

## Tasks
0030 §5: X1-1 -> X1-2 -> X1-3 -> X1-4 / X1-5 / X1-6.

## Decision log
- 2026-12-13: survey, draft r1, Fable review (4 / 10 / 6), r2, user grilling -> 0030.

## Progress
- 2026-12-13: X1-1 merged (b58fb491; check pass=20 fail=0): shared import walker `host/import-graph.ts`; ratchets C1 / C2 / C3 / C6 in `host/x1-boundary.ts` with a generated baseline (C1 12 hits in the 9 files 0030 names, C2 4, C3 2, C6 26; leak vs misplaced); `X1_UPDATE_BASELINE=1` only shrinks, `=all` accepts new hits (only with a decision). Gap found: `vitest related` does not select the structural tests when only editor / main files change (they import only the rule modules) -> fixed in X1-2.
- 2026-12-13: X1-2 merged (check pass=20 fail=0): C4 (protocol imports; 18 baseline entries, 7 leak / 11 misplaced) and C5 (WebGPU identifiers per file; 9 entries, 6 / 3); rule text and Invariants rows in docs/architecture.md; `scripts/vitest-related.mjs` always selects the 8 whole-tree structural tests (`STRUCTURAL_TESTS`) when apps/desktop/src or packages change.
- 2026-12-13: X1-3 merged (check pass=20 fail=0, full e2e selected): `packages/features` (feature ids, slot ids, lane effects in `catalogue.ts`; profiles `webgpu` and provisional `webgl2-palegl` / `three` with `provisional?: boolean`); C7 in `check-package-deps.mjs` (0011 #22 amended); `ComponentTypeDef.feature` on core types (Post Process Volume -> `post.tonemap`, particles -> `vfx.lane`, grid -> core; accepted by the orchestrator); C8 coverage; clip convention text in `packages/scene/src/math.ts`. Orchestrator: `TargetProfile.shaderTarget: 'wgsl'` is a target declaration, not a leak -> X1-4 exempts profile declarations from C5 instead of keeping a "leak" baseline entry.
- 2026-12-13: X1-6 merged (check pass=20 fail=0): the shader clock types moved to `packages/timeline/src/shader-clock.ts` as `TimelineShaderClock` / `TimelineClockFields` / `timelineFieldsOf` (the name `TimelineClock` is already the playhead clock there; orchestrator accepted the new name); render-host uses them; gpu-pass keeps a structural copy (dependency-free) with an assignability test; render-graph / stage3-view still use gpu-pass's `timelineFieldsOf` (backend side, allowed).
- 2026-12-13: X1-4 merged (check pass=20 fail=0, all 96 e2e specs + packaged smoke): post / lighting / shadow / SDF settings types, defaults, param declarations and the default slot GLSL bodies (`slots.ts`) in packages/features, `slotOfFunctionId` mapping documented in architecture.md; render-graph re-exports them; C3 baseline empty, C1 / C2 shrank; named C5 rule `C5_TARGET_DECLARATION` exempts only `shaderTarget` values in `profiles.ts`. Its first e2e run crashed main on every launch (features listed under desktop `dependencies`, externalized by electron-vite) and showed a native error dialog on the user's screen; fixed (devDependency), recorded in learnings, follow-up X1-7.
- 2026-12-13: X1-5 merged (check pass=19 fail=1: `api-capture.spec.ts` pixel probe null once in the full e2e right after X1-4's run on a busy machine, passed alone; watch it in the final `--full`): `lanes.ts` (lane-config schema + `parseLaneConfig`, throttle, lane ids, per-effect name + default update body = `laneEffectInfo`), `field.ts`, `background.ts`, `camera.ts` in packages/features; vfx `effectForLane` keeps the block resolve (blocks carry WGSL); `FREE_LAYOUT` stays in vfx (GPU layout), its default count moved; lane config moved to `apps/desktop/src/shared/` (a broken override in the checked-in file is now caught when the output builds the VfxLayer; tests cover the file) — both accepted by the orchestrator. Merge with X1-4 resolved by keeping both sides; baseline regenerated shrink-only.
- 2026-12-13: X1-7 merged (check pass=20 fail=0): `check-package-deps.mjs` rule 5 refuses `@render-riff/*` in apps/desktop `dependencies`; `main/crash-guard.ts` (first import) logs uncaught errors / rejections and exits 1 in background mode without the native dialog (verified with a deliberate throw / rejection under `frontmost-watch.sh`); an ESM import-resolution failure of the bundle is not covered (tech-debt). All X1 A1-A3 tasks merged; next: `--full`, final review.
- 2026-12-13: X1 `harness check --full` at 64188b85: pass=24 fail=0 (928 s; api-capture passed). Final review started (spec vs 0030; ratchet effectiveness / behaviour preservation).

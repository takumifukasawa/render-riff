# Stage 1: GLSL live editing and diagnostics

- Started: 2026-11-25
- Status: done (2026-11-25)
- Related: docs/spec/lidar-livecoding.md (合意事項), docs/decisions/0001-0004

## Goal
Edit a GLSL `acceleration()` function while 1M particles run; apply via Naga -> WGSL -> WebGPU without losing particle state; underline Naga and WebGPU errors at the original GLSL range.

## Acceptance
See `docs/spec/lidar-livecoding.md` § 段階1の受け入れ条件 (items 1-8). Machine state: `.harness/state/stages.json`.

## Tasks (dependency order)

| # | Task | Status | Model |
|---|---|---|---|
| T01 | Monorepo scaffold + checks | done | sonnet |
| T02 | Spike: Naga WGSL writer source map | done | opus |
| T03 | WASM compiler API + template assembly | done | opus |
| T04 | utilityProcess compiler host + revisions | done | sonnet |
| T05 | WebGPU Engine (particles, swap, keep last good) | done | opus |
| T06 | WebGPU diagnostics back-mapping + integration | done | opus |
| T07 | CodeMirror editor + files | done | sonnet |
| T08 | Look: overlay/split, --vj-* presets | done | sonnet |
| T09 | Measurement | in progress | sonnet |
| T10 | E2E (Playwright Electron) | done | sonnet |
| T11 | Packaged build check | in progress | sonnet |

If T02 cannot produce a usable map, stop before T03 and revisit decision 0002.

## Decision log
- 2026-11-25: decomposition and models agreed with the user.
- 2026-11-25: user asked to parallelize. Deps relaxed: T04/T05/T07 depend only on T03 (run in parallel, git worktrees, merged by orchestrator); T06 depends on T04+T05+T07 and owns end-to-end integration; T08 depends on T07 (parallel with T06); T09 after T06.

## Progress log
- 2026-11-25: plan created; starting T01.
- 2026-11-25: T01 done (914fdb2, 3d5d253). One retry: sandboxed preload emitted as ESM. Next: T02.
- 2026-11-25: T02 done, verdict GO (naga =30.0.2, vendored back/wgsl + span-map patch, 4fee864). Next: T03.
- 2026-11-25: T03 done (e5332d2). T04/T05/T07 started in parallel worktrees.
- 2026-11-25: T04, T07, T08, T05 done and merged (conflicts were additive / the planned one-line visual slot swap). Next: T06 integration.
- 2026-11-25: T06 done (0555172); orchestrator ran VITE_RENDER_RIFF_SELFTEST=1 and saw acceptance 1-6 in the real app, including natural WebGPU-only errors (smoothstep equal edges, ldexp overflow). T10/T11 deps relaxed to T06; T09/T10/T11 run in parallel worktrees.

- 2026-11-25: T09/T10/T11 done (parallel; paused once by the usage limit, resumed). T06b/T12 added on user request: Electron never steals focus during implementation (CLAUDECODE implies background). Authoritative measurement recorded in docs/references/apply-latency.md (continuous median 25.5 ms / p95 69 ms). Full check 12/12. Next: final review.

- 2026-11-25: Final review (4 perspectives, 27 findings, 0 high) fixed in F1-F3; full check 12/12 incl. e2e 13 + packaged smoke. Stage 1 done.

## Open questions
- (none)

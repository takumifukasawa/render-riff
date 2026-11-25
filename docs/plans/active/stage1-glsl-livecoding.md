# Stage 1: GLSL live editing and diagnostics

- Started: 2026-11-25
- Status: in progress
- Related: docs/spec/lidar-livecoding.md (合意事項), docs/decisions/0001-0004

## Goal
Edit a GLSL `acceleration()` function while 1M particles run; apply via Naga -> WGSL -> WebGPU without losing particle state; underline Naga and WebGPU errors at the original GLSL range.

## Acceptance
See `docs/spec/lidar-livecoding.md` § 段階1の受け入れ条件 (items 1-8). Machine state: `.harness/state/stages.json`.

## Tasks (dependency order)

| # | Task | Status | Model |
|---|---|---|---|
| T01 | Monorepo scaffold + checks | done | sonnet |
| T02 | Spike: Naga WGSL writer source map | todo | opus |
| T03 | WASM compiler API + template assembly | todo | opus |
| T04 | utilityProcess compiler host + revisions | todo | sonnet |
| T05 | WebGPU Engine (particles, swap, keep last good) | todo | opus |
| T06 | WebGPU diagnostics back-mapping | todo | opus |
| T07 | CodeMirror editor + files | todo | sonnet |
| T08 | Look: overlay/split, --vj-* presets | todo | sonnet |
| T09 | Measurement | todo | sonnet |
| T10 | E2E (Playwright Electron) | todo | sonnet |
| T11 | Packaged build check | todo | sonnet |

If T02 cannot produce a usable map, stop before T03 and revisit decision 0002.

## Decision log
- 2026-11-25: decomposition and models agreed with the user.

## Progress log
- 2026-11-25: plan created; starting T01.
- 2026-11-25: T01 done (914fdb2, 3d5d253). One retry: sandboxed preload emitted as ESM. Next: T02.

## Open questions
- (none)

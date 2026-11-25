# apply -> first frame latency

Spec: stage-1 acceptance item 7 (`docs/spec/lidar-livecoding.md`). This is our own measurement note, not an external reference.

## Definitions (ms)

- **apply pressed**: entry of `controller.apply()` (the Cmd/Ctrl+Enter handler), `performance.now()` in the renderer.
- **first frame**: the moment right after `queue.submit()` of the first rAF frame whose passes used the new pipeline (`ApplyResult.timings.firstFrameAt`). GPU execution and display scan-out after the submit are not included.
- Stages (`live/apply-stages.ts`):

| stage      | meaning                                                                                       |
| ---------- | --------------------------------------------------------------------------------------------- |
| `convert`  | GLSL -> WGSL (WASM) inside the utility process                                                |
| `ipc`      | renderer -> main -> utility -> main -> renderer round trip, minus `convert`                   |
| `module`   | `createShaderModule` + `getCompilationInfo()`                                                 |
| `pipeline` | `createComputePipelineAsync`                                                                  |
| `frame`    | wait from "pipeline ready" to the submit of the first frame using it                          |
| `total`    | pressed -> first frame; slightly larger than the stage sum (renderer-side gaps are not split) |

- **first** = the first apply after launch; **continuous** = every later apply. Only applies that reached a first frame are counted (failures are reported as `failed`).
- **median**: middle value (mean of the two middle values for even n). **p95**: nearest-rank, the ceil(0.95 n)-th smallest sample. With n < 20 it equals the maximum. `first` has exactly one sample, so its median = p95 = that sample.

## How to run

```
npm run measure            # 1 first + 30 continuous edits
npm run measure -- 50      # or MEASURE_N=50
```

Launches the app in background mode (`RENDER_RIFF_BACKGROUND=1`, no focus steal) with `VITE_RENDER_RIFF_MEASURE=N`. The renderer waits 60 frames, then applies 1 + N edits a distinct valid `acceleration` body per apply (`live/measure.ts`, `accelBody(i)` varies a constant `k`, so every WGSL text is unique), waits 15 frames between applies, and prints a `[measure-result]` console line. The main process (only when `RENDER_RIFF_MEASURE_OUT` is set) writes it to `out/measure/<timestamp>.json` (raw per-apply stages + median/p95 + machine info) and quits. The script prints a table row for this file. Run it on an otherwise idle machine; nothing else should use the GPU.

Each run gets a run id (`ApplyMetrics.beginRun`); only samples tagged with it are summarized, and the ring buffer never evicts the run's `first` sample, so earlier applies cannot leak into the result. The result JSON and the printed table row also carry **avg fps**: rendered frames divided by wall time from the start of the first apply to the end of the last settle (`avgFps` in the JSON). It includes the 15-frame settle waits, so it is the steady rendering rate while the applies happen, not a stress figure.

Caveat: bodies are unique per apply, so Dawn/Metal cannot serve `pipeline` from a cache of an earlier identical shader (an earlier two-body alternation made it look unrealistically low).

The operator panel (bottom bar) shows, per stage, the last sample and median/p95 over continuous edits in the running app.

## Results

| date | Mac | Electron | particles | avg fps | first (median/p95 per stage) | continuous (median/p95 per stage) | note |
| ---- | --- | -------- | --------- | ------- | ---------------------------- | --------------------------------- | ---- |
| 2026-11-25 | Apple M4 Pro (Mac16,8, macOS 15.6.1) | 45.5.0 | 1,000,000 | n/a (not recorded yet) | convert 13.7/13.7, ipc 2.84/2.84, module 0.30/0.30, pipeline 212.1/212.1, frame 5.10/5.10, total 235.0/235.0 | convert 1.03/1.80, ipc 1.73/2.08, module 0.25/0.50, pipeline 0.20/0.50, frame 6.90/8.20, total 11.3/13.0 | provisional (machine busy; superseded — only 2 alternating bodies, so continuous pipelines were cache-served); n=1 first + 20 continuous, 0 failed |
| 2026-11-25 | Apple M4 Pro (Mac16,8, macOS 15.6.1) | 45.5.0 | 1,000,000 | n/a (not recorded yet) | convert 18.0/18.0, ipc 4.26/4.26, module 0.30/0.30, pipeline 0.80/0.80, frame 5.70/5.70, total 30.4/30.4 | convert 1.12/4.21, ipc 1.78/4.31, module 0.60/2.20, pipeline 16.4/35.3, frame 4.25/7.60, total 25.5/69.0 | **authoritative**: run alone by the orchestrator, background mode, distinct shader per apply; n=1 first + 40 continuous, 0 failed. Dev build (`npm run measure -- 40`). The first sample is the first apply after launch, not a cold process start (the startup pipeline already warmed Dawn), so `first` is only n=1. |

### Reading (2026-11-25)
- Continuous edits: apply -> first frame median 25.5 ms, p95 69 ms. Pipeline creation (`createComputePipelineAsync`, Metal shader compile) dominates (median 16.4 ms); GLSL -> WGSL conversion + IPC together stay under ~3 ms median.
- Implication: switching to on-the-fly auto-apply while typing is feasible latency-wise; p95 is driven by pipeline compile spikes, not the compiler host.

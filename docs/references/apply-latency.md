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

Launches the app in background mode (`RENDER_RIFF_BACKGROUND=1`, no focus steal) with `VITE_RENDER_RIFF_MEASURE=N`. The renderer waits 60 frames, then applies 1 + N edits alternating two valid `acceleration` bodies (`live/measure.ts`), waits 15 frames between applies, and prints a `[measure-result]` console line. The main process (only when `RENDER_RIFF_MEASURE_OUT` is set) writes it to `out/measure/<timestamp>.json` (raw per-apply stages + median/p95 + machine info) and quits. The script prints a table row for this file. Run it on an otherwise idle machine; nothing else should use the GPU.

Caveat: only two distinct WGSL bodies alternate, so the driver/Dawn may serve `pipeline` from a cache after the first compile of each. Continuous `pipeline` numbers can therefore be optimistic compared with editing to never-seen code. Widen the body set in `ACCEL_BODIES` if that matters for the authoritative run.

The operator panel (bottom bar) shows, per stage, the last sample and median/p95 over continuous edits in the running app.

## Results

| date | Mac | Electron | particles | first (median/p95 per stage) | continuous (median/p95 per stage) | note |
| ---- | --- | -------- | --------- | ---------------------------- | --------------------------------- | ---- |
| 2026-11-25 | Apple M4 Pro (Mac16,8, macOS 15.6.1) | 45.5.0 | 1,000,000 | convert 13.7/13.7, ipc 2.84/2.84, module 0.30/0.30, pipeline 212.1/212.1, frame 5.10/5.10, total 235.0/235.0 | convert 1.03/1.80, ipc 1.73/2.08, module 0.25/0.50, pipeline 0.20/0.50, frame 6.90/8.20, total 11.3/13.0 | provisional (machine busy); n=1 first + 20 continuous, 0 failed |

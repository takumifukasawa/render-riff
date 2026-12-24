# @render-riff/render-graph

Stage-4 render graph (decision 0011 #10, #22). No Electron / capture / React dependency; builds on
the `@render-riff/gpu-pass` contract only. Design and contracts: `docs/architecture.md`
"Stage-4 render graph".

- `RenderGraph`: `declare` resources, `add` passes (linear, ranked queues), `plan` / `validate` /
  `toJSON`, `execute(encoder, views, frame)` + `afterSubmit(queue)` (or `runFrame`), `readback`
  (debug tap), `timings()` (frame span + per-pass GPU / CPU ms).
- `@render-riff/render-graph/standard`: `clearPass`, `stage3Pass` (a stage-3 `Pass` on the graph),
  the post chain `declarePost(g, source, settings)` = `createBloomPass` -> `createTonemapPass` ->
  `createGradePass` (queue `post`, WGSL) and their CPU references (`post-math.ts`: tonemap curves,
  bright pass, Karis weight, Gaussian / level weights, the NaN / Inf guard). User passes between
  them: `addPostPass(g, { point, priority, pass: createUserPostPass({ id, pipeline }) })`; one that
  reads its last output also takes `history: addPostHistory(createPostHistories(), id)`. See
  `docs/architecture.md` "Post".

```ts
const g = createRenderGraph({ device }); // plain data; operate with functions
declareResource(g, { kind: 'texture', name: 'hdr' }); // rgba16float, view render size
declareResource(g, { kind: 'texture', name: 'depth', format: 'depth32float' });
addGraphPass(g, clearPass({ color: 'hdr', depth: 'depth' }));
addGraphPass(
  g,
  stage3Pass(backgroundPass, { color: 'hdr', depth: 'depth', inputs: (ctx) => host(ctx.view) }),
);
runGraphFrame(g, [gameView, sceneView], { time, dt, frameIndex });
```

Example (no GPU): `npm run example -w @render-riff/render-graph` prints each view's plan and the
graph JSON.

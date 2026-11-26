# @render-riff/gpu-pass

The minimal shared contract between a render host and its passes (decision 0010: stage-3 passes
move into the stage-4 render graph unchanged). No app, React, Electron or capture imports; only
WebGPU types.

- `pass.ts`: `Pass<C>`, `PassRegistry<C>`, `FrameContext<C>` (`C extends PassCamera = { hasCapture }`:
  a pass written against `PassCamera` fits any host camera), `CaptureTextures`, `FrameTargets`,
  `PASS_SLOTS` (opaque -> background -> transparent -> overlay), `beginLoadPass`, `clearTargets`.
  Frame protocol: clear -> every `prepare` -> every `encode` in slot order -> submit -> every
  `afterSubmit`.
- `camera-block.ts`: the Camera uniform block (`CAMERA_WGSL`, `CAMERA_OFFSETS`,
  `CAMERA_UNIFORM_BYTES`) behind `FrameContext.cameraBuffer`. The host packs it (the app:
  `stage3/camera/uniforms.ts packCamera`).
- `build-pipeline.ts` (`buildPipeline`: WGSL -> module -> compilation info -> pipeline, never throws
  for shader problems), `revision-slot.ts` (`RevisionSlot`: latest-revision-wins swap at a frame
  boundary), `apply-result.ts` (`PipelineApplyResult`, the shape of the stage-1 Engine's
  `ApplyResult`). Shared by the stage-1 Engine and the VFX lanes.

Chosen over putting the interface in `packages/vfx` (then the app's background / cube / overlay
passes and the stage-4 graph would depend on the particle package for a 100-line interface) and
over keeping it in the app (packages may not import apps/*). See docs/architecture.md.

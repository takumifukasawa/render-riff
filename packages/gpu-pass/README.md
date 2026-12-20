# @render-riff/gpu-pass

The minimal shared contract between a render host and its passes (decision 0010: stage-3 passes
move into the stage-4 render graph unchanged). No app, React, Electron or capture imports; only
WebGPU types.

- `pass.ts`: `Pass<C>`, `PassRegistry<C>`, `FrameContext<C>` (`C extends PassCamera = { hasCapture }`:
  a pass written against `PassCamera` fits any host camera), `CaptureTextures`, `FrameTargets`,
  `PASS_SLOTS` (opaque -> background -> transparent -> overlay), `beginLoadPass`, `clearTargets`.
  Frame protocol: clear -> every `prepare` -> every `encode` in slot order -> submit -> every
  `afterSubmit`.
- `color.ts` (T405, decision 0011 #9 / #11): the colour contract. The host's scene target is
  scene-linear Rec.709 `rgba16float` (`SCENE_COLOR_FORMAT`): passes write LINEAR values.
  `CaptureTextures.rgb` samples linear (bound as `rgba8unorm-srgb`). sRGB-authored constants are
  linearised with `srgbToLinear` / `srgbColorToLinear` (CPU) or `SRGB_WGSL` (shader). One encode
  pass at the end writes sRGB.
- `camera-block.ts`: the Camera uniform block (`CAMERA_WGSL`, `CAMERA_OFFSETS`,
  `CAMERA_UNIFORM_BYTES`) behind `FrameContext.cameraBuffer`. The host packs it (the app:
  `stage3/camera/uniforms.ts packCamera`).
- `build-pipeline.ts` (`buildPipeline`: WGSL -> module -> compilation info -> pipeline, never throws
  for shader problems), `revision-slot.ts` (`RevisionSlot`: latest-revision-wins swap at a frame
  boundary), `apply-result.ts` (`PipelineApplyResult`, the shape of the stage-1 Engine's
  `ApplyResult`). Shared by the stage-1 Engine and the VFX lanes.
- `shared-resources.ts` (T308, decision 0009): `SharedResourceRegistry`, the shared-buffer
  contract. A provider `declare`s a named buffer (`<owner>.<resource>`, element bytes, layout tag,
  version, `storage` | `uniform`, element count) and later `provide`s the GPU buffer (bumps
  `generation`); users `use(user, expect)` with what they were written against (+ access,
  `minElements`). Any difference throws `SharedResourceMismatchError` naming both sides, at
  whichever of the two registers second (and at `provide` for a resize below a user's
  `minElements`). Used by `packages/field` (`field.density`, `field.grid`) and the VFX blocks
  reading them; meant for the 0007 skeleton buffers next.

- `gbuffer.ts` (T414, decision 0011 #19): the G-buffer contract every opaque writer of a
  deferred host follows: resource names / formats (`scene` emissive + `gbuffer.albedo`
  rgba8unorm-srgb albedo + shading id, `gbuffer.normal` rgba16float oct normal + roughness +
  metallic, `gbuffer.velocity` rg16float), `GBUFFER_WGSL` (`gbufferLit` / `gbufferUnlit` /
  `gbufferVelocity`, octahedral encode / decode + CPU mirror), `beginGBufferPass`;
  `FrameTargets.gbuffer` carries the views. `camera-block.ts` gained `invViewProj` and
  `prevViewProj` (the previous frame's matrix of the same view).

Chosen over putting the interface in `packages/vfx` (then the app's background / cube / overlay
passes and the stage-4 graph would depend on the particle package for a 100-line interface) and
over keeping it in the app (packages may not import apps/*). See docs/architecture.md.

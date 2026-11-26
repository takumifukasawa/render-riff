# 0007: Capture features as plugins (draft) — body skeleton etc. switchable per feature

- Date: 2026-11-26
- Status: draft (design recorded; implement after stage 3)
- Related: 0005 (wire format: optional/unknown sections are skippable), 0006 (link policy), docs/spec/lidar-livecoding.md (段階3)

## Context
The user wants to add features such as human body skeleton detection later, and wants extra features to be switchable on/off like plugins internally.
Facts (iOS 26.2 SDK headers, 2026-11-26):
- 2D skeleton: `ARFrameSemanticBodyDetection` -> `ARFrame.detectedBody` (`ARBody2D`). It is a frame semantic, so it may combine with the current world-tracking session; whether it combines with `sceneDepth` + `personSegmentationWithDepth` must be checked at runtime with `supportsFrameSemantics` (device spike).
- 3D skeleton: `ARBodyTrackingConfiguration` (`ARBodyAnchor`) is a different session configuration; whether it supports `sceneDepth` at the same time is unverified (device spike).
- Alternative: Vision 3D human body pose on the captured image + depth (iOS 17+), which keeps the world-tracking session unchanged.
- Reference implementation to study first: the user's LiMixer project (`~/Documents/developer/LiMixer`, includes Rcam3/Rcam4 work) for how skeleton detection was done there.

## Decision (draft)
- iPhone: a feature registry. Each feature declares id + version, requirements (ARKit frame semantics / configuration type / Vision request), cost hint, and the frame sections it emits. Enabled set comes from the Mac `config` message or the phone UI, persisted, default all off. The session reconfigures from the union of enabled requirements; incompatible combinations are reported in status (supported / active / rejected with reason).
- Wire: each feature emits optional sections named `feature.<id>` (e.g. `feature.skeleton2d`) with a declared format; metadata lists active features. No wire-format version bump (unknown sections are skipped by older receivers).
- Mac: a matching registry of feature decoders + debug-panel views; in stage 3 features feed renderer buffers/uniforms.
- Existing extras (confidence, person mask, estimated depth) can migrate onto the registry when it is built.

## When
After stage 3 (point cloud / occlusion / particles), once it is clear how the skeleton will be used. First step then: study LiMixer's approach, then a device spike for 2D vs 3D vs Vision combinations with sceneDepth + person mask.

# ARKit sceneDepth / personSegmentationWithDepth on iPhone 16 Pro

Source: own device spike (S02), `apps/ios/ios/App/App/Plugins/DepthSpike.swift`, run 2026-11-25.
Raw report: [arkit-iphone16pro-report.json](arkit-iphone16pro-report.json) (run 3, person in frame).
Device: iPhone17,1 (iPhone 16 Pro), iOS 26.4.1 (CoreDevice osVersionNumber), built with Xcode SDK iPhoneOS26.2.
Config: `ARWorldTrackingConfiguration`, rear camera, device held in portrait; buffers are in sensor (landscape) orientation.

The spike code (`DepthSpike.swift`, `--spike-auto`) was removed in S05; it is in git history before commit `d76bf82`.
How to re-run (on a checkout of that history): `cd apps/ios; DEVELOPMENT_TEAM=<id> npm run ios:build:device`, `xcrun devicectl device install app ...`,
then `xcrun devicectl device process launch --device <id> --console --terminate-existing dev.renderriff.capture --spike-auto`
(starts 3 s after load: 10 s depth only, 10 s depth+person). Pull the full report with
`xcrun devicectl device copy from --device <id> --domain-type appDataContainer --domain-identifier dev.renderriff.capture --source Documents/spike-report.json --destination <file>`.
The console `[spike-report]` line is truncated at about 1000 chars; NSLog is not shown by `--console`, `print()` is.

## `supportsFrameSemantics` (ARWorldTrackingConfiguration)

| semantics | supported |
|---|---|
| `.sceneDepth` | yes |
| `.smoothedSceneDepth` | yes |
| `.personSegmentationWithDepth` | yes |
| `.sceneDepth` + `.personSegmentationWithDepth` | yes |
| `.smoothedSceneDepth` + `.personSegmentationWithDepth` | yes |

Fallback order used by the spike: `[sceneDepth, personSegmentationWithDepth]`, then `[sceneDepth]`. (All were supported, so no fallback was needed.)

## Buffers (all frames identical in size/format)

| buffer | size | pixel format | bytesPerRow | notes |
|---|---|---|---|---|
| `capturedImage` | 1920x1440 | `420f` (bi-planar YCbCr full range, 2 planes) | 2884 (plane 0) | 4:3 |
| `sceneDepth.depthMap` | 256x192 | `fdep` DepthFloat32 (meters) | 1024 | 4:3 |
| `sceneDepth.confidenceMap` | 256x192 | `L008` (UInt8, ARConfidenceLevel 0/1/2) | 256 | |
| `segmentationBuffer` | 256x192 | `L008` (UInt8) | 256 | values observed: only 0 and 255 |
| `estimatedDepthData` | 256x192 | `fdep` DepthFloat32 (not Float16) | 1024 | person-only depth, 0 elsewhere |
| `camera.imageResolution` | 1920x1440 | - | - | intrinsics reference resolution |

Intrinsics (reference 1920x1440): fx = fy about 1319-1345 (varies slightly between sessions/frames, so read per frame), cx about 957-962, cy about 722.

## Frame rate (about 10 s each, timestamps of `ARFrame`)

| phase | semantics | frames | fps | frame delta (min / median / p95 / max ms) | depth frames | seg frames | estimatedDepth frames |
|---|---|---|---|---|---|---|---|
| a | sceneDepth | 572 | 59.97 | 16.67 / 16.67 / 16.67 / 16.67 | 561 | 0 | 0 |
| b | sceneDepth + personSegmentationWithDepth | 599 | 59.97 | 16.67 / 16.67 / 16.67 / 16.67 | 592 | 590 | 589 |

Person segmentation costs no measurable frame rate on iPhone 16 Pro (60 fps both, fixed 16.67 ms deltas). The first ~10 frames of a session have no depth (tracking `initializing`); depth/segmentation arrive on essentially every frame afterwards (depth is at the full camera rate, not decimated).
Note: with a blank/dark scene (tracking `insufficientFeatures`) the first run had only 378/569 depth frames in phase a; depth availability depends on the tracking state at start.

## Pixel mapping (mask vs depth), person standing in front of the rear camera

6 samples (one per 20 frames) in phase b:

- `segmentationBuffer`, `depthMap`, `confidenceMap`, `estimatedDepthData` share one 256x192 grid (same aspect as `capturedImage` 1920x1440 = 4:3). Same normalized UV addresses the same scene point in all four.
- Orientation: tested identity / flip-U / flip-V / flip-UV by "depth inside the mask is near-constant and nearer than the surroundings". Identity wins every sample (score about 1.9 vs <= 0.31 for the others; mean depth in mask 0.76 m, outside 1.19 m, std in mask 0.18 m). So the mask needs no flip/rotation relative to the depth map; both are in the same sensor-landscape orientation as `capturedImage`.
- Person pixel check: mask pixel (134,148) of 256x192 = UV (0.525, 0.773), mask 255, `depthMap` at the same UV 0.856 m, `estimatedDepthData` at the same UV 0.849 m (agree within about 1 cm).
- Mask bbox about UV x 0.28-0.72, y 0.29-1.0; person coverage about 12% of the frame.
- `estimatedDepthData` is non-zero on 100% of mask pixels (same grid), and is the person-only depth.
- Field of view: the buffers show the same scene extent as `capturedImage` (aspect equal, person bbox in the same place); an exact FOV crop test against the RGB image was not run (no RGB-vs-mask pixel comparison). Treat as same FOV, verify visually in S05.

## Implications

- Depth and mask are low resolution (256x192) versus the 1920x1440 colour image; upsample/crop in the receiver using normalized UV.
- sceneDepth + personSegmentationWithDepth at 60 fps is free to use together.
- Observed S01 defect found while doing this: `SceneDelegate` created a plain `CAPBridgeViewController`, so the local `RcamCapture` plugin was never registered on device. Fixed in S02 (uses `RcamBridgeViewController`).

# 0005: Stage-2 transport — own length-prefixed protocol over TCP (USB via usbmux + Wi-Fi), NDI kept as a future input

- Date: 2026-11-25
- Status: adopted. Partially supersedes 0004 (signing: stay on a free Apple ID). Link policy refined by 0006 (USB default, Wi-Fi opt-in).

## Context
Rcam2-4 send RGB-D over NDI (KlakNDI; NdiSender metadata carries pose/projection/depth range). Rcam2 README gives the reasons: no special hardware, zero-configuration, works router-less over wired Ethernet, wired recommended for latency/framerate. Rcam packs depth into the 8-bit video as hue (RcamCommon.hlsl; 0.2-3.2 m -> about 1,470 levels, about 2 mm, before codec loss) and the human stencil into alpha. NDI bandwidth: full (SpeedHQ) about 150 Mbps at 1080p60, latency < 100 ms; HX about 10-20 Mbps, <= 150 ms. Node NDI binding (grandiose) is receive-only and labelled prototype-grade. usbmux (PeerTalk approach) tunnels TCP over the USB cable, Mac -> device direction only. ARKit headers (iOS 26.2 SDK) allow combining sceneDepth with personSegmentationWithDepth, gated at runtime by supportsFrameSemantics.

## Decision
- Own protocol: length-prefixed messages over TCP. Message kinds: frame, ping/pong (clock offset), start/stop, config, status. Frame = fixed header + JSON metadata + binary sections (JPEG RGB, Float32 depth, uint8 confidence, optional uint8 personMask). Little-endian. Source of truth `packages/frame-format`; golden fixtures cross-checked by Swift and TS tests.
- Transports: USB cable via usbmux (Mac connects through usbmuxd; own small client, no libimobiledevice) and Wi-Fi (iPhone advertises via Bonjour; manual IP fallback). iPhone listens, Mac connects. Wired preferred when both exist.
- Defaults (both links): RGB JPEG 960x720 q~0.7, depth 256x192 Float32, 30 fps. If bandwidth is short, switch depth to 16-bit mm + lossless compression. Per-connection config can raise quality on wired.
- ARKit-native coordinates/matrices on the wire, declared in metadata; conversion on the Mac.
- Mac receiver in a utilityProcess; frames to the renderer via MessagePort transfer. Recording = received frame messages appended verbatim + index; default max 60 s per clip.
- A Mac-side input adapter layer ("input -> shared frame format") so an NDI input can be added without touching rendering.
- Signing: free Apple ID (personal project), accepting the 7-day re-install and 3-app limit.

## Rejected
- NDI as the primary transport: depth must go through 8-bit video (hue) plus lossy codec, so precision loss shows as noisy point clouds and flickering occlusion edges; full NDI is not lighter than our stream; no reliable Node/Electron receiver; wired needs an Ethernet adapter; NDI SDK required for the iOS build.
- WebSocket framing: unnecessary over a raw TCP/usbmux pipe.

## Revisit when (keep NDI in mind)
Reconsider switching to NDI, or add an NDI input adapter, if any of these happens:
- our discovery/reconnect is not stable at a real venue;
- interop is wanted with the existing Rcam4 Controller, Resolume, OBS, TouchDesigner or similar;
- Wi-Fi bandwidth is insufficient even with compressed depth;
- a trustworthy Node NDI receiver becomes available.

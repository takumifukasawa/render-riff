# 0004: iPhone sender is self-built (Capacitor + Swift), not Record3D

- Date: 2026-11-25
- Status: adopted; signing bullet superseded by 0005 (stay on a free Apple ID)

## Context
Investigated Record3D (2026-11-25): USB streaming gives RGB, depth, confidence, intrinsics, pose via C++/Python libraries (LGPL-2.1); timestamps, depth units, resolutions are undocumented; Wi-Fi wire protocol and depth encoding are undocumented; no person mask; paid. Xcode 26.3 is installed on the dev Mac.

## Decision
- Build the sender in-house: Capacitor UI + Swift plugin (ARKit capture, WebSocket send). UI changes via Capacitor live reload (`server.url` -> Mac Vite dev server); native rebuild only when Swift changes.
- Signing: start with a free Apple ID (7-day re-install); switch to the paid Apple Developer Program before using it on stage.
- Stage 2 first milestone: send ARKit frames in the shared frame format, record short clips on the Mac, loop playback. Bounded queues, dropping stale frames and latency measurement come after.
- Mac side accepts only the shared frame format, so the source can change without touching rendering.

## Rejected
- Record3D as interim/permanent source: cannot satisfy the brief's metadata contract (time base, depth units, axis conventions); USB needs a throwaway C++/Python bridge; Wi-Fi format would be guessed.

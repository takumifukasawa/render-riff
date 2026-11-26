# 0006: USB is the default link; Wi-Fi is opt-in and needs pairing + encryption before stage use

- Date: 2026-11-26
- Status: adopted (Wi-Fi hardening deferred; see "When Wi-Fi is needed")
- Related: 0005 (transport), docs/references/live-capture-s08.md (measurements)

## Context
S08 measured on iPhone 16 Pro with a textured scene + person (2026-11-26):
- USB (usbmux): 30 fps, 95-109 Mbit/s, latency p50 about 2.4 ms, queue 0, no drops.
- Wi-Fi (direct IP): throughput saturated at about 76-89 Mbit/s, fps 21-26, latency p50 240-500 ms (backlog on the phone/network side; Mac queue 0).
Per-frame payload is about 420 KB, of which raw Float32 depth (192 KB) + confidence + person mask (96 KB) are more than half; RGB JPEG is about 150 KB in textured scenes.
Security review of the current Wi-Fi path (design as built in S05; re-verify in the stage-2 final review):
- No authentication: anyone on the same LAN can connect to port 47800 and receive RGB, depth and the person mask (privacy).
- No encryption: payload is plaintext.
- Takeover / DoS: the phone accepts one client and a new connection replaces the old one, so any LAN host can cut the Mac's feed mid-show.
- Unauthenticated control: start / stop / config can be sent by anyone connected.
- Spoofing: the Mac connects to whatever advertises `_renderriff._tcp` via Bonjour.
- Untrusted input: the Mac decoder has size guards but no fuzzing yet.
NDI would not fix this: local-network NDI is unencrypted and unauthenticated by default (groups only hide sources); NDI 6 Bridge encryption targets WAN links. (Orchestrator's knowledge; verify against current NDI 6 docs if NDI is reconsidered.) NDI HX would reduce bandwidth but compresses depth lossily and adds about 150 ms.

## Decision
- Primary use case for now: the phone stays within cable reach (handheld within about 3 m, or on a tripod).
- USB (usbmux) is the default and only always-on link.
  - iPhone app: by default listen on loopback only (127.0.0.1:47800), which is what usbmux Connect reaches. Note (stage-2 final review): loopback is not strictly "USB only" — any other app on the same phone can connect to 127.0.0.1:47800; only pairing (below) closes that; do NOT listen on Wi-Fi or the CoreDevice link-local (169.254.x) interface, and do NOT advertise Bonjour.
  - Wi-Fi listening + Bonjour only when the user explicitly enables a "Wi-Fi (insecure)" switch in the app; the UI shows clearly that it is on.
  - Mac: auto mode uses USB; Wi-Fi targets only when chosen explicitly.
- Wi-Fi stays usable for development/testing on trusted networks, labelled insecure.

## When Wi-Fi is needed on stage (implementation notes to pick up later)
Do these before using Wi-Fi at a venue or on any shared network:
1. Pairing + encryption: the phone shows a short code; the Mac enters it; derive a PSK and use TLS-PSK (Network.framework `NWProtocolTLS` supports PSK on iOS; Node side: `tls` with `pskCallback`) or a Noise-style handshake. Reject unpaired clients.
2. Reject a second client instead of replacing the current one (or require the paired identity to replace).
3. Authenticate control messages (they ride inside the encrypted channel after pairing).
4. Stop listening when not capturing; re-advertise only while enabled.
5. Make the payload fit Wi-Fi (also saves battery/heat on USB):
   - depth -> 16-bit mm + lossless compression (zstd or LZ4; the `u16mm-zstd` format id is already reserved in frame-format); expected tens of KB per frame;
   - confidence and person mask -> lossless compression (mostly flat; a few KB);
   - optionally RGB -> HEVC via VideoToolbox (about 5-10 Mbit/s) or lower JPEG quality/resolution on Wi-Fi;
   - sender-side latest-wins dropping so latency cannot pile up (keep at most one frame in flight on Wi-Fi).
   Target: 30-50 Mbit/s at 30 fps with JPEG RGB, lower with HEVC.
6. Fuzz the Mac decoder (MessageReader / decodeFrame) with malformed and oversized input.
7. Re-check NDI only if interop is required (0005 revisit conditions).

## Rejected
- Wi-Fi as the default link: insecure as built and saturates at about 80 Mbit/s with textured scenes.
- Switching to NDI for security: does not provide LAN encryption/auth by default.

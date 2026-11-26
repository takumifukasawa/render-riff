# iPhone sender on device (S05)

Source: own measurement, 2026-11-26. iPhone 16 Pro (iPhone17,1), iOS 26.4.1, Debug build of `apps/ios` at S05.
Client: `apps/ios/tools/stream-check.ts` (`cd apps/ios && npm run stream:check -- --host <ip>`), Mac on the same Wi-Fi.
Defaults: RGB JPEG 960x720 q0.7, depth f32 256x192, confidence u8, personMask u8, 30 fps (every other ARKit frame).
Scene: phone lying still with the rear camera covered (dark RGB, near-constant depth), so the RGB/mask overlap
could not be judged visually in this run; the pixel pipeline (sizes, formats, packing) was verified by decoding.

## Results (10 s window from the first frame, start sent by the client)

| path | frames | fps | ids | sections | clock (device - Mac) | latency sentAt -> arrival | bandwidth |
|---|---|---|---|---|---|---|---|
| Wi-Fi (en0, 192.0.2.x:47800) | 301 | 30.03 | 1..303 monotonic, 2 gaps | all 4 valid in every frame | +25.5 ms, best rtt 10.1 ms (44 pongs) | p50 24.5 / p95 70.0 / max 225 ms | 77.5 Mbit/s |
| USB cable, CoreDevice link-local net (en11, 169.254.x.x:47800) | 299 | 29.88 | 306..604 monotonic, 0 gaps | all 4 valid | +26.8 ms, best rtt 0.6 ms (41 pongs) | p50 2.1 / p95 3.3 / max 10 ms | 77.0 Mbit/s |

- Frame size about 314 KiB (JPEG of a dark scene is small, ~25 KiB; depth 192 KiB + confidence 48 KiB + mask 48 KiB
  dominate). A bright, detailed scene makes the JPEG larger (~100-150 KiB expected), so Wi-Fi needs about 90-110 Mbit/s;
  this is where 16-bit mm + lossless depth (`u16mm-zstd`, decision 0005) would help if Wi-Fi falls short.
- Device-reported `framesDropped` 6-7 over the two runs: the latest-wins queue dropped a few frames on Wi-Fi bursts
  (ids gaps 2); none over the cable.
- Each start produced a new `sessionId` (UUID); `frameId` keeps increasing across sessions in one app process.
- Bonjour: `dns-sd -B _renderriff._tcp` showed the service (instance = the device name) on en0 (Wi-Fi) and on the cable interfaces
  en9/en11 at the same time. A client that resolves by name may pick the cable's link-local address.
- Local Network permission: no prompt appeared in this run (the service was advertised immediately after launch).

## Findings for the Mac receiver (S04/S08)

- With the cable in, macOS exposes the iPhone as a link-local network interface (CoreDevice, 169.254.x.x) and the
  app's listener is reachable there directly over TCP, with ~0.6 ms rtt. This is **not** usbmux; the app sees a normal
  (non-loopback, non-Wi-Fi) peer, so status `link` is absent. Whether this interface exists without Xcode/CoreDevice
  tooling (on a plain Mac) is unverified; usbmux remains the planned wired path (decision 0005).
- `link` detection: `usb` is reported only for loopback peers (usbmux); Wi-Fi peers report `wifi`.

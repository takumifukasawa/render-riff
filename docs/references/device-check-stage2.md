# Stage-2 on-device verification (DV1)

Source: own measurement, 2026-11-26. iPhone 16 Pro (iOS 26.4.1), Debug build of `apps/ios` installed with `devicectl`
(`npm run ios:build:device`, `CAP_SERVER_URL` ignored), Mac app via `npm run dev:bg` with `VITE_CAPTURE_LOG=1`.
Helper scripts: `scripts/usbmux-probe.mjs` (one usbmux client, prints status), `scripts/usbmux-accept-timing.mjs` (accept policy timing).
`devicectl launch` needs the phone unlocked. This Xcode's `devicectl device info` has no screenshot subcommand.

## Automated results

| Item | Result |
|---|---|
| S12 USB default | Mac `auto` connects `link=usb endpoint=usb:2:47800` to the loopback-only listener. 30 fps, 77 Mbit/s (dark scene), latency p50 ~1.9 ms (p95 2-8), rtt 0.5-0.7 ms, queue 0, dropped 0, 3700+ frames in 125 s. usbmux reaches 127.0.0.1:47800: the `::1` / `.loopback` fallback in 0006 is NOT needed and no iOS code changed. |
| Wi-Fi OFF reachability | `dns-sd -B _renderriff._tcp` (3-4 s): nothing. `nc -z -G 2` to the Wi-Fi IP, the cable link-local 169.254.x, the fe80 cable address and the CoreDevice tunnel address on :47800: all fail. |
| G3 accept policy | A second usbmux Connect while the Mac is live: Connect OK, then closed by the phone after ~6 ms; the Mac stream is unaffected (30 fps, no reconnect). After killing the Mac, polling: rejected until the Mac had been gone 4.43 s, then accepted (3 s silence + up to 1 s ping gap + Electron teardown). |
| G3 stop-on-loss | Mac-started capture, Mac killed: a fresh client reading status 5.5 s later sees `state=idle` with `framesSent` frozen; a probe ~2.4 s after the kill still received frames. Capture stops within ~5 s. Cosmetic: `status.fps` keeps the last value while idle. |
| Wi-Fi ON | Switch ON: Bonjour `<device-name>` is advertised (on the cable link-local interfaces) and resolves to <device-name>.local:47800; `nc` to the link-local address succeeds (it was closed while OFF). Mac `VITE_CAPTURE_TARGET=wifi` started right after `devicectl launch --terminate-existing` connected at t=2 s (link=wifi, endpoint <device-name>.local:47800), 27 s: 30 fps, ~74 Mbit/s, p50 1.6-2.0 ms, rtt 0.54 ms, queue 0, dropped 0, reconnects 0. |
| Wi-Fi OFF again | Bonjour gone (0 services), link-local `nc` closed, usbmux still connects (status idle, `link=usb`), Mac wifi target reports `no Wi-Fi device found: enable "Wi-Fi (insecure)"...`. The listener rebinds without failure (the usbmux connection works right after the toggles, no EADDRINUSE seen). |

**Limitation:** a real over-Wi-Fi-radio measurement was not possible. The phone was unreachable on the Mac's Wi-Fi LAN
(192.0.2.10 did not answer ping, Bonjour only appeared on the cable link-local interfaces, not on en0), so the "Wi-Fi"
numbers above travelled over the cable link-local interface and only prove discovery, the all-interfaces listener and the
immediate connect after relaunch. S08's Wi-Fi saturation numbers (live-capture-s08.md) are unchanged.

## Human-confirmed results (no details recorded)

| Item | Result |
|---|---|
| A. Preview (S11): rgb / depth / mask / confidence / off, sliders, Hide UI + tap restore | user confirmed OK (no details) |
| B. Control Center / notification shade while streaming | user confirmed OK (no details) |
| D. "Wi-Fi (insecure)" switch ON: amber banner, Local Network permission | user confirmed OK (no details) |
| C. Siri / ARSession interruption ("interrupted" then recovery) | not tested |

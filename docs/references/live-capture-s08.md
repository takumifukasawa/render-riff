# Live capture robustness on the real device (S08)

Source: own measurement, 2026-11-26. iPhone 16 Pro (iPhone17,1, iOS 26.4.1, Debug build of `apps/ios`), Mac on the same Wi-Fi
(en0) with the USB-C cable in. Sender defaults: RGB JPEG 960x720 q0.7, depth f32 256x192, confidence u8, personMask u8, 30 fps.
Two measurement tools, both running the real receiver code (`utility/capture`): the Mac app (`npm run dev:bg` with
`VITE_CAPTURE_LOG=1`, `VITE_CAPTURE_SCRIPT`, `VITE_CAPTURE_DEBUG_AUTOSHOW=1`, `RENDER_RIFF_SHOTS`) and the headless
`scripts/live-soak.mjs` (same capture service, real usbmuxd + Bonjour, a stub frame port that acks like a fast renderer).
Screenshots contain a person and are not committed.

> **S12 update (decision 0006):** the measurements below were taken before the link policy change. `auto` no longer falls back
> to Wi-Fi (USB only; the "USB lost -> Wi-Fi" and "USB back -> upgrade" rows of section 3 describe the old behaviour), and the
> phone only listens on Wi-Fi / advertises Bonjour while its "Wi-Fi (insecure)" switch is on. Wi-Fi runs need the `wifi` or
> `host:port` target.

## 1. Links in the Mac app

| link | scene | fps | Mbit/s | latency p50 / p95 (ms) | dropped (Mac queue) | notes |
|---|---|---|---|---|---|---|
| USB (usbmux `usb:1:47800`) | dark / static (S08 step 1, 28 s) | 30 | 77 | 2.2 / 3-8 | 0 | rtt 0.55-1.3 ms; `link=usb` |
| Wi-Fi (Bonjour -> 192.0.2.10:47800) | dark / static (30 s) | 30 | 77 | 23-33 (one 112 blip) | 0 | rtt 8-12 ms; 0 reconnects |
| USB | textured scene (live run, 15 s) | 29-30 | 98 (92-110) | 2.3-3.6 / 3.0-6.2 | 0 | first second ramps up |
| USB | person 1-2 m (15 s) | 30 | 103 (92-108) | 2.1-2.6 / 2.7-4.5 | 0 | queue 0, dup 0 |
| Wi-Fi (direct IP) | textured scene (15 s) | 23 (7-30) | 74 (18-89) | 131-612 / 146-677 | 0 | saturated; backlog is on the phone/network |
| Wi-Fi (direct IP) | person (15 s) | 24 (18-27) | 80 (64-89) | 238-479 / 276-544 | 0 | saturated; 1 reconnect at start |

- Frame size: about 315 KiB for a dark scene, about 430 KiB (USB, 103 Mbit/s / 30 fps) for a detailed scene. Depth 192 KiB +
  confidence 48 KiB + mask 48 KiB are fixed, so the JPEG grew from ~25 KiB to ~140 KiB.
- **Wi-Fi saturates at about 80-89 Mbit/s** in this room (S05 quoted 77 Mbit/s for the dark scene, which fit). A detailed scene
  needs about 100+ Mbit/s, so Wi-Fi delivers 21-26 fps with 240-600 ms latency. The Mac side queue stayed 0 and nothing was
  dropped on the Mac: the backlog sits on the phone / the network (the sender queue is not latest-wins deep enough, see section 5).
- USB (usbmux) is unaffected: 30 fps and 2-4 ms at 95-110 Mbit/s.
- RGB in the Mac view is in the camera-native landscape orientation (a standing person appears rotated 90 degrees). The sender
  does not rotate; for stage 3 use intrinsics + `cameraToWorld` (already in the frame meta) or rotate in the shader.

## 2. RGB / person-mask overlap

Verdict: **correct**. `usb-person.png` (person standing 1-2 m from the rear camera): the mask overlay outline matches the person
in the RGB image exactly; the depth colormap separates the person from the room. Both pixel grids are the same reference size,
as S02 found. The Wi-Fi half could not be judged from a fresh run (its first attempt failed to discover the device, see section 4),
the Wi-Fi rerun screenshot (person close to the camera, head and shoulders) shows the mask aligned with the head/hair, but ARKit segmented only the head, not the torso, plus a small stray blob at the top edge: a segmentation-quality limit at close range, not a registration offset.

## 3. Link switching, restarts, queue (headless soak, `scripts/live-soak.mjs`)

USB loss cannot be done by a script, so it is simulated: the usbmux socket is destroyed and a synthetic usbmuxd `Detached` /
`Attached` is delivered to the watcher (the code path is the same as a real unplug).

| step | result |
|---|---|
| auto, both available | connects `usb` |
| USB lost -> Wi-Fi | link up in 280 ms; first Wi-Fi frame 406 ms after the last USB frame (ids 407 -> 409) |
| Wi-Fi steady (dark scene) | 29.6 fps, p50 27.7 / p95 40 ms, queue 0 |
| USB back -> upgrade | usb connected in 101 ms; first USB frame 142 ms after the last Wi-Fi frame (ids 589 -> 594); non-increasing ids 0; duplicates dropped 0 (the phone sends to the newest client only) |

Phone restart (`devicectl ... launch --terminate-existing`), 5 cycles per mode, 8 s window after the first frame of the new session:

| mode | reconnect from the launch command (s) per cycle | fps | latency p50 / p95 (ms) | queue max/mean | dropped / dup / id gaps |
|---|---|---|---|---|---|
| auto (USB) run 1 | 1.44, 2.29, 2.26, 1.95, 1.88 | 30 | 1.8-2.1 / 2.8-4.9 | 0 / 0 | 0 / 0 / 0 |
| auto (USB) run 2 (after the clock fix) | 1.81, 1.45, 2.16, 1.84, 2.20 | 30 | 1.8-2.7 / 2.8-6.7 | 0 / 0 | 0 / 0 / 0 |
| Wi-Fi only | 5.76, 2.60, 5.00, 5.51, 5.51 | 30 | 1.7-2.4 / 2.9-6.6 | 0 / 0 | 0 / 0 / 0 |

(Latency values are the clock-offset-corrected figures with a dark scene; on Wi-Fi the offset estimate is only as good as the
rtt asymmetry, which is why the in-app Wi-Fi rows in section 1 read 23-33 ms.) Nothing accumulates across cycles: queue 0, no
dropped or duplicated frames, no id gaps. Wi-Fi reconnects are slower because Bonjour has to re-announce and the backoff reaches 3 s.

### Stale clock offset (S09 finding): real, fixed
Before the fix, the first status after every reconnect carried exactly the previous `clockOffsetMs` (e.g. -2.4 -> -2.4). On the same
phone the true value moved by only ~0.5-1 ms, so it was harmless here, but it would be wrong for another phone or clock.
Fix: the estimate (offset + rtt) is reset when a link is adopted; latency reads unknown until the first pong (requested at once).
Test: `session.test.ts` "drops the previous clock offset when a new link is adopted".

## 4. Findings and fixes

- usbmux Connect to 47800 works with the S04 client unchanged (`PortNumber` in network byte order); no client change.
- Bonjour also resolves the cable's link-local address (169.254.x.x, CoreDevice interface, not usbmux). `dialAddresses` now drops
  link-local addresses whenever a routable one exists, never returns a scope-less `fe80::`, and orders ties lexically. New target
  `{kind:'wifi'}` (Bonjour only, never USB; `VITE_CAPTURE_TARGET=wifi`).
- **One client only**: the phone serves a single Mac client; a second client (e.g. a leftover Electron from an earlier run) makes
  both flap (reconnects 42, 13 fps).
- Wi-Fi discovery right after the phone app relaunched found nothing for 30 s in the app (`no capture device found`), while the
  headless run found it. The Bonjour browser can miss the announcement. Fix: while a dial finds no Bonjour device the
  service restarts the browser (`BonjourBrowserLike.refresh`, at most every 3 s) so a fresh query goes out; test in `service.test.ts`.
  Not re-verified on the device (it was unplugged); re-check on the next device session.

## 5. Bandwidth decision

Link policy: decision 0006 (`docs/decisions/0006-usb-first-wifi-optional.md`) makes USB the default and Wi-Fi opt-in, and lists the
Wi-Fi hardening steps; the points below are the data behind its bandwidth part.

Wi-Fi with a detailed scene delivers 21-26 fps (< 28) and uses the whole ~80-89 Mbit/s the link gives (headroom < 20%, none
in fact). **Recommendation: implement `u16mm-zstd` depth (decision 0005)** and, secondarily, a Wi-Fi-specific RGB quality and a
sender-side latest-wins drop so latency stays bounded when the link saturates. Not implemented in S08 (changes both sides).
Expected frame sizes (estimates from the current section sizes, to be measured):

| change | per-frame (detailed scene) | at 30 fps |
|---|---|---|
| now: f32 depth 192 + conf 48 + mask 48 + JPEG ~140 KiB | ~430 KiB | ~103 Mbit/s |
| depth u16 mm (96 KiB raw) + zstd (~35-50 KiB expected) | ~270-290 KiB | ~65-70 Mbit/s |
| plus zstd on confidence / mask (mostly flat, ~5-10 KiB each) | ~210-230 KiB | ~52-57 Mbit/s |
| plus Wi-Fi RGB q0.5 / 640x480 (JPEG ~60-80 KiB) | ~150-180 KiB | ~37-43 Mbit/s |

Latency on a saturated link (240-600 ms) is the larger user-visible problem than the fps: the sender should drop old frames
instead of queueing (latest-wins on the send side, bounded by bytes in flight). Decision 0005 revisit condition "Wi-Fi bandwidth
insufficient even with compressed depth" is **not yet met**: depth is not compressed yet. Re-measure after `u16mm-zstd`.
USB needs none of this (30 fps at ~105 Mbit/s).

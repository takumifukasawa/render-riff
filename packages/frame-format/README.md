# @render-riff/frame-format — wire format v1

Source of truth for the iPhone -> Mac stream (decision: `docs/decisions/0005-stage2-transport.md`).
The Swift mirror is `packages/frame-format-swift` (SwiftPM library `FrameFormat`). Both sides are
held together by the golden fixtures in `fixtures/` (see [Fixtures](#fixtures)).

All integers are **little-endian**. All JSON is **canonical JSON** (see below).

## 1. Message framing (TCP stream, recordings)

Every message on the socket (and every message appended to a recording) is:

| Offset | Size            | Type  | Field           | Notes                          |
| ------ | --------------- | ----- | --------------- | ------------------------------ |
| 0      | 4               | u32   | `payloadLength` | bytes after this 8-byte header |
| 4      | 1               | u8    | `kind`          | see table below                |
| 5      | 1               | u8    | `flags`         | v1 writes 0, readers ignore    |
| 6      | 2               | u16   | `reserved`      | v1 writes 0, readers ignore    |
| 8      | `payloadLength` | bytes | payload         |                                |

| kind  | name            | direction     | payload                                                                   |
| ----- | --------------- | ------------- | ------------------------------------------------------------------------- |
| 1     | `frame`         | device -> Mac | frame payload (section 2)                                                 |
| 2     | `ping`          | Mac -> device | JSON `{"t0"}`                                                             |
| 3     | `pong`          | device -> Mac | JSON `{"t0","t1","t2"}`                                                   |
| 4     | `start`         | Mac -> device | JSON `{}`                                                                 |
| 5     | `stop`          | Mac -> device | JSON `{}`                                                                 |
| 6     | `config`        | Mac -> device | JSON `StreamConfig`                                                       |
| 7     | `status`        | device -> Mac | JSON `StreamStatus`                                                       |
| 8     | `error`         | either        | JSON `{"code","message"}`                                                 |
| 9     | `remoteOpen`    | device -> Mac | JSON `RemoteOpen` (section 4, F5 remote control)                          |
| 10    | `remoteSurface` | Mac -> device | JSON `RemoteSurface`                                                      |
| 11    | `remoteValues`  | Mac -> device | JSON `RemoteValues`                                                       |
| 12    | `remoteInput`   | device -> Mac | JSON `RemoteInput`                                                        |
| other | —               | —             | unknown: readers must skip it (`decodeMessage` returns `kind: 'unknown'`) |

The payload starts 8 bytes after the message start, so a message written at an 8-byte aligned
offset keeps the frame sections 8-byte aligned.

**Size guard.** Readers reject a message whose `payloadLength` exceeds the limit (default
`DEFAULT_MAX_PAYLOAD_BYTES` = 32 MiB) as soon as the header arrives, without buffering the
payload. Every known kind but `frame` (2...12) is capped at `DEFAULT_MAX_CONTROL_PAYLOAD_BYTES` =
64 KiB; unknown kinds keep the large cap so a newer peer's messages are skipped, not fatal. A remote kind (9...12) over 64 KiB (but within the large cap) is not a framing error either: the reader skips its payload without buffering it and returns it as `{kind, payload: empty, oversize: <length>}` (Swift `RawMessage.oversize`); the receiver drops and counts it and keeps the link (F5-R1). After any framing error the stream is unusable: close the connection.

**Streaming.** `pushMessageReader(reader, chunk)` (TS) / `MessageReader.push(_:)` (Swift) accept any
chunking: partial headers, partial payloads, several messages per chunk. TS returns payloads as
views of the pushed chunk when the whole message is inside it, otherwise as copies.

## 2. Frame payload

| Offset (from payload start) | Size         | Type  | Field           | Notes                                                     |
| --------------------------- | ------------ | ----- | --------------- | --------------------------------------------------------- |
| 0                           | 4            | bytes | magic           | `"RRF1"` = `52 52 46 31`                                  |
| 4                           | 2            | u16   | `formatVersion` | `1`. Readers reject any other value                       |
| 6                           | 2            | u16   | `headerLength`  | v1 writes `16`. Readers skip extra header bytes if larger |
| 8                           | 4            | u32   | `metaLength`    | bytes of JSON metadata (max 1 MiB)                        |
| 12                          | 4            | u32   | reserved        | v1 writes 0                                               |
| `headerLength`              | `metaLength` | UTF-8 | metadata        | canonical JSON object (section 3)                         |
| ...                         | 0-7          | zero  | padding         | up to `dataStart = align8(headerLength + metaLength)`     |
| `dataStart`                 | ...          | bytes | data area       | sections at `dataStart + section.offset`                  |

Writers place sections in table order, each at an 8-byte aligned `offset` (zero padding in
between, none after the last). Readers only require `offset + length <= payload end - dataStart`.

## 3. Frame metadata (JSON)

```jsonc
{
  "formatVersion": 1,
  "frameId": 1,                      // JSON number, non-negative integer < 2^53 (monotonic per session)
  "timestamps": {
    "arkit": 81234.567891,           // ARFrame.timestamp, seconds
    "sentAt": 1764000000123.25,      // encode time, ms
    "clockBase": { "arkit": "device-uptime-s", "sentAt": "device-unix-ms" }
  },
  "intrinsics": {                    // pixels, for an image of referenceWidth x referenceHeight
    "fx": 5.1234, "fy": 5.1234, "cx": 3.9, "cy": 2.95,
    "referenceWidth": 8, "referenceHeight": 6
  },
  "cameraToWorld": [16 numbers],     // ARKit camera.transform, column-major (m[col*4+row])
  "conventions": {
    "handedness": "right", "up": "+Y", "cameraForward": "-Z",
    "matrixOrder": "column-major", "depthUnit": "meter", "imageOrigin": "top-left"
  },
  "trackingState": "normal",         // normal | limited | notAvailable
  "trackingReason": "initializing",  // optional (ARKit limited reason)
  "sessionId": "9F2C...",            // optional string, constant per phone-app capture session; a new value = frame ids restarted
  "orientation": "portrait",         // optional, see "Orientation" below
  "displayTransform": [0,1,-1,0,1,0],// optional, 6 numbers, see "Orientation" below
  "sections": [ { "name", "format", "width", "height", "rowStride", "offset", "length" }, ... ]
}
```

- **frameId** is a JSON number, not a string: at 30 fps, 2^53 frames is far beyond any session,
  and both JS and Swift handle it exactly. Encoders reject non-integers, negatives and >= 2^53.
- **Clocks.** `clockBase` names each timestamp's clock. `device-uptime-s` = ARKit/`systemUptime`
  seconds (not wall time); `device-unix-ms` = device wall clock in Unix ms. The Mac maps
  `sentAt` to its own clock with the ping/pong offset (section 5).
- **Coordinates are ARKit-native**; conversion happens on the Mac. Images are in sensor
  orientation (landscape), origin top-left.
- Unknown metadata keys are ignored by readers (forward compatible).

### Orientation (optional, stage 3)

All image-like sections (`rgb`, `depth`, `confidence`, `personMask`) are always sent in **sensor
orientation** (landscape, origin top-left); the phone never rotates pixels. Two optional metadata keys
tell the Mac how the phone was held, so it can rotate the image upright. Both are omitted when
unknown (readers then treat the image as upright = `landscapeRight`); old readers ignore them (no
version change). Unknown `orientation` names are ignored by readers; a mistyped value or a
`displayTransform` that is not 6 finite numbers is `bad-meta`.

- `orientation`: `landscapeRight` | `landscapeLeft` | `portrait` | `portraitUpsideDown`.
  **UIInterfaceOrientation** semantics (the phone app's interface orientation at capture time), not
  `UIDeviceOrientation` (whose left/right are swapped). The sensor-native image equals
  `landscapeRight`, where ARKit's `displayTransform` is the identity. Rotation needed to show the
  image upright: `landscapeRight` 0, `landscapeLeft` 180, `portrait` 90 clockwise,
  `portraitUpsideDown` 90 counter-clockwise.
- `displayTransform`: `ARFrame.displayTransform(for: orientation, viewportSize:)` as the 6 numbers
  `[a, b, c, d, tx, ty]` of a `CGAffineTransform`: normalized image coordinates (origin top-left, as
  sent) to normalized viewport coordinates, `x' = a*x + c*y + tx`, `y' = b*x + d*y + ty`. The phone
  uses a viewport with the upright image's aspect ratio, so there is no crop: a pure rotation
  (`landscapeRight` `[1,0,0,1,0,0]`, `landscapeLeft` `[-1,0,0,-1,1,1]`, `portrait`
  `[0,1,-1,0,1,0]`, `portraitUpsideDown` `[0,-1,1,0,0,1]`).

Mac-side helper: `orientationUvTransform(meta)` in `apps/desktop/src/shared/orientation.ts` returns the
inverse (output UV to sensor UV, row-major 2x3), preferring `orientation`, then `displayTransform`,
then identity.

### Sections

| name          | required | format                           | notes                                                               |
| ------------- | -------- | -------------------------------- | ------------------------------------------------------------------- |
| `rgb`         | yes      | `jpeg`                           | `width`/`height` = encoded image size, `rowStride` = 0              |
| `depth`       | yes      | `f32` (or reserved `u16mm-zstd`) | metres; 0 / NaN = no depth                                          |
| `confidence`  | no       | `u8`                             | ARConfidenceLevel 0 low / 1 medium / 2 high, depth resolution       |
| `personMask`  | no       | `u8`                             | 0 = background, 255 = person (ARKit segmentationBuffer)             |
| anything else | no       | any                              | readers keep it in `sections`; consumers skip what they do not know |

| format       | bytes/pixel     | rowStride on the wire                             | length               |
| ------------ | --------------- | ------------------------------------------------- | -------------------- |
| `f32`        | 4 (IEEE 754 LE) | `width * 4` (rows tightly packed)                 | `rowStride * height` |
| `u8`         | 1               | `width`                                           | `rowStride * height` |
| `jpeg`       | —               | 0                                                 | encoded size         |
| `u16mm-zstd` | — (reserved)    | `width * 2` (of the decompressed uint16 mm image) | compressed size      |
| unknown      | —               | as written                                        | as written           |

Encoders take the **source** row stride (e.g. `CVPixelBufferGetBytesPerRow`) and pack rows; the
wire never carries padded `f32`/`u8` rows. Decoders validate `f32`/`u8` stride and length.
`frame-format` returns section `data` as views into the payload (no copy);
`sectionAsFloat32` is zero-copy when 4-byte aligned (always, for an aligned payload).

## 4. Control messages (JSON payloads)

| kind            | JSON                                                                                                | fields                                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `ping`          | `{"t0":…}`                                                                                          | `t0`: Mac clock at send, ms                                                                                     |
| `pong`          | `{"t0":…,"t1":…,"t2":…}`                                                                            | echo `t0`; `t1`/`t2`: device receive/send, `device-unix-ms`                                                     |
| `start`, `stop` | `{}`                                                                                                |                                                                                                                 |
| `config`        | `{"depthEncoding":"f32","fps":30,"personMask":true,"rgb":{"height":720,"quality":0.7,"width":960}}` | `depthEncoding`: `f32` \| `u16mm-zstd`; `quality` 0..1                                                          |
| `status`        | `{"fps":29.97,"framesDropped":3,"framesSent":1200,"personMaskSupported":true,"state":"streaming"}`  | `state`: idle \| streaming \| error; optional `thermalState` (nominal/fair/serious/critical), `link` (usb/wifi) |
| `error`         | `{"code":…,"message":…}`                                                                            |                                                                                                                 |

Readers ignore unknown keys and reject missing / mistyped required ones (`bad-control`).

### Remote control (F5, kinds 9...12)

Plan: `docs/plans/active/f5-iphone-control.md`. `n` is always a normalized value 0..1. `?` = optional
(omitted when absent). Types: `src/control.ts` (`Remote*`), `Sources/FrameFormat/Remote.swift`.

| kind            | JSON fields                                                                                                                                                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `remoteOpen`    | `open` bool: the remote screen was opened / closed; re-sent on every connection                                                                                                                                                    |
| `remoteSurface` | `rev`, `part`, `parts` (uint; split by whole pages when one payload would pass 64 KiB), `pages:[{name, controls:[{type, params:[id], disabled?}]}]`, `params:[{id, label, type, min?, max?, options?, n, held}]`, `presets:[name]` |
| `remoteValues`  | `rev`, `seq` (last processed `remoteInput.seq`, 0 = none), `values:[{id, n, held}]`                                                                                                                                                |
| `remoteInput`   | `rev`, `seq` (uint), `t` (touch time, `device-unix-ms`), `writes:[{id, n}]` (latest per id), `press:[id]` (every press counts, in order), `action?:{op, name?}`                                                                    |

Control `type`: `fader` | `xy` (`params` = `[x, y]`) | `toggle` | `button`. Param `type`: `float` |
`int` | `bool` | `enum` (`options`) | `trigger`. `held` = the timeline holds the param (`TL` mark).
`action.op`: `timeline.play` | `timeline.pause` | `timeline.stop` | `timeline.rewind` |
`preset.recall` (`name`). The wire checks types only; the receiver checks ids, ops and ranges.

## 5. Clock offset

`estimateClockOffset(samples)` (both languages): each sample is one exchange with `t3` = Mac
receive time. `offset = ((t1 - t0) + (t2 - t3)) / 2` (device - Mac, ms),
`rtt = (t3 - t0) - (t2 - t1)`. The smallest-rtt sample wins; impossible samples are ignored.

## 6. Canonical JSON

So that TS and Swift produce byte-identical messages for the same input:

- object keys sorted by UTF-16 code units, recursively; absent optional fields are omitted;
- no whitespace; arrays keep their order;
- numbers finite only, formatted like ECMAScript `Number.prototype.toString`
  (shortest round-trip digits; `-0` -> `0`; `1e-7`, `1e+21` exponent forms below 1e-6 / from 1e21);
- strings escaped like `JSON.stringify`: `\"`, `\\`, `\b \f \n \r \t`, other U+0000-001F as
  `\u00xx` (lowercase hex); everything else raw UTF-8.

Readers accept any valid JSON; canonical form is only required of writers.

## Fixtures

`fixtures/*.bin` each hold one complete message. `*.jsonl` list one canonical-JSON case per line:
`{file, kind, input:{meta, sections:[{name, format, width, height, rowStride?, hex}]}, expected:{meta, sections:[… + hex]}}`
for frames (`input.sections[].hex` = source bytes including row padding), `{file, kind, message}`
for control messages, `{file, kind:"unknown", rawKind, payloadHex}` for an unknown kind.

| File set                                                                  | Written by                        | Checked by                                                                                     |
| ------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------- |
| `cases.jsonl`, `frame-*.bin`, `control-*.bin`, `message-unknown-kind.bin` | TS (`src/fixture-cases.ts`)       | TS: bytes == encode(input), decode == expected, jsonl == generator. Swift: same two assertions |
| `swift-cases.jsonl`, `swift-*.bin`                                        | Swift (`FixtureTests.swiftCases`) | Swift: committed == regenerated. TS: decode == expected, encode(input) == bytes                |

Cases cover: personMask present (with padded source rows), no personMask, padded f32 depth,
unknown section + format, reserved `u16mm-zstd`, max safe frameId, exponent-form numbers,
every control kind, non-ASCII / escaped strings, an unknown message kind.

Regenerate after an intended format change (then commit both sides' files):

```sh
UPDATE_FIXTURES=1 npx vitest run packages/frame-format     # TS-owned files
(cd packages/frame-format-swift && UPDATE_FIXTURES=1 swift test)   # swift-* files
```

## Recording (.rrclip)

A recording is the wire stream of `frame` messages saved to a file: each message is stored
**verbatim** (same bytes as received: section 1 header + section 2 payload), so playback runs
the normal decoder. The Mac records only `frame` messages (no control traffic). All integers are
little-endian. Extension `.rrclip`; the app writes `<userData>/recordings/<timestamp>.rrclip`.

```
[ file header, 16 bytes ][ message ]*  [ index: N x 40 bytes ][ trailer, 20 bytes ]
```

File header: `"RRCL"` (4) · `u16 version = 1` · `u16 headerLength = 16` · 8 reserved zero bytes.

Index entry (40 bytes, in file order, one per frame): `u64 offset` (of the message header) ·
`u32 size` (message header + payload) · `u32 reserved = 0` · `u64 frameId` · `f64 arkit`
(`timestamps.arkit`, seconds) · `f64 receivedAt` (Mac clock ms at receive time).

Trailer (last 20 bytes): `"RRCX"` (4) · `u32 count` · `u64 indexOffset` · `u32 entrySize = 40`.
The index is valid when the trailer magic matches, `entrySize = 40`, and
`indexOffset + 40 * count + 20 = fileSize`.

**Interrupted recordings** (app killed, disk full) have no trailer. Readers detect that and
rebuild the index by walking the messages from offset 16 until the data ends (a partial last
message is ignored); `receivedAt` then falls back to `timestamps.sentAt`. The index is an
optimisation for random access and fast listing, never the source of truth.

TS: `createClipWriter` + `appendClipFrame` / `finishClipWriter` (sequential, over a `ClipSink`), `openClip(ByteSource)` -> `ClipReader` (plain data; `readClipFrame`, `clipFrames`, `clipPlaySeconds`)
(`entries`, `count`, `recovered`, `durationSeconds`, `readFrame(i)`, `frames(from)`),
`bytesSource(bytes)`.

## API (TS)

`encodeMessage` / `decodeMessageBytes` / `createMessageReader` + `pushMessageReader`; `encodeFramePayload` /
`encodeFrameMessage` / `decodeFramePayload` / `findSection` / `sectionAsFloat32`;
`encodeControlMessage` / `encodeControlPayload`; `decodeMessage(raw)` -> `frame | control | unknown`;
`estimateClockOffset`; constants `ARKIT_CONVENTIONS`, `CLOCK_BASE`, `MessageKind`.
Errors are `FrameFormatError` with a `code` (`message-too-large`, `truncated`, `bad-header`,
`bad-magic`, `unsupported-version`, `bad-meta`, `bad-section`, `bad-control`, `reader-failed`).

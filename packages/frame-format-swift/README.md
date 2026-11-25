# FrameFormat (Swift)

Swift mirror of the wire format v1 defined in [`../frame-format/README.md`](../frame-format/README.md)
(the TS package is the source of truth). ARKit-independent, stdlib only; used by the iOS capture
plugin and tested on the Mac.

```sh
cd packages/frame-format-swift && swift test
```

The tests decode and re-encode every TS fixture in `../frame-format/fixtures/` byte for byte, and
write/verify the Swift-owned `swift-*` fixtures that the TS tests decode
(`UPDATE_FIXTURES=1 swift test` regenerates them).

API: `encodeMessage`, `decodeMessageBytes`, `MessageReader`, `encodeFramePayload`,
`encodeFrameMessage`, `decodeFramePayload` (sections are `ArraySlice` views of the payload),
`SectionInput.f32(...)`, `ControlMessage` + `encodeControlMessage`, `decodeMessage`,
`estimateClockOffset`, `JSONValue` (canonical writer).

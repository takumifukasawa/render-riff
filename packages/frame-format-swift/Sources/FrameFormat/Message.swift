/// Message framing: `[u32 LE payloadLength][u8 kind][u8 flags=0][u16 reserved=0]` + payload.
public enum MessageKind: UInt8, Sendable, CaseIterable {
    case frame = 1
    case ping = 2
    case pong = 3
    case start = 4
    case stop = 5
    case config = 6
    case status = 7
    case error = 8
    // F5 iPhone remote control (docs/plans/active/f5-iphone-control.md).
    case remoteOpen = 9
    case remoteSurface = 10
    case remoteValues = 11
    case remoteInput = 12
}

public enum FrameFormatConstants {
    public static let messageHeaderBytes = 8
    /// Default per-message payload guard (same as TS `DEFAULT_MAX_PAYLOAD_BYTES`).
    public static let defaultMaxPayloadBytes = 32 * 1024 * 1024
    /// Per-message guard for non-frame (control) messages (same as TS `DEFAULT_MAX_CONTROL_PAYLOAD_BYTES`).
    public static let defaultMaxControlPayloadBytes = 64 * 1024
    /// Max. width / height a decoded section may declare (same as TS `MAX_SECTION_DIMENSION`).
    public static let maxSectionDimension = 8192
    public static let formatVersion = 1
    public static let frameMagic: [UInt8] = Array("RRF1".utf8)
    public static let frameHeaderBytes = 16
    public static let maxMetaBytes = 1024 * 1024
    public static let sectionAlign = 8
}

public struct RawMessage: Equatable, Sendable {
    public let kind: UInt8
    public let payload: [UInt8]

    public init(kind: UInt8, payload: [UInt8]) {
        self.kind = kind
        self.payload = payload
    }
}

/// Payload limit for a message of `kind`: control kinds (every known kind but frame: ping...remoteInput)
/// are capped at 64 KiB, frames and unknown kinds only by `maxPayloadBytes`.
func payloadLimit(kind: UInt8, maxPayloadBytes: Int) -> Int {
    (kind >= MessageKind.ping.rawValue && kind <= MessageKind.remoteInput.rawValue)
        ? min(maxPayloadBytes, FrameFormatConstants.defaultMaxControlPayloadBytes) : maxPayloadBytes
}

@inline(__always) func readU32LE(_ b: [UInt8], _ at: Int) -> UInt32 {
    UInt32(b[at]) | UInt32(b[at + 1]) << 8 | UInt32(b[at + 2]) << 16 | UInt32(b[at + 3]) << 24
}

@inline(__always) func readU16LE(_ b: [UInt8], _ at: Int) -> UInt16 {
    UInt16(b[at]) | UInt16(b[at + 1]) << 8
}

@inline(__always) func appendU32LE(_ out: inout [UInt8], _ v: UInt32) {
    out.append(contentsOf: [UInt8(v & 0xFF), UInt8(v >> 8 & 0xFF), UInt8(v >> 16 & 0xFF), UInt8(v >> 24)])
}

@inline(__always) func appendU16LE(_ out: inout [UInt8], _ v: UInt16) {
    out.append(contentsOf: [UInt8(v & 0xFF), UInt8(v >> 8)])
}

public func encodeMessage(kind: UInt8, payload: [UInt8]) throws -> [UInt8] {
    guard payload.count <= Int(UInt32.max) else { throw FrameFormatError(.messageTooLarge, "payload > u32") }
    var out: [UInt8] = []
    out.reserveCapacity(FrameFormatConstants.messageHeaderBytes + payload.count)
    appendU32LE(&out, UInt32(payload.count))
    out.append(contentsOf: [kind, 0, 0, 0])
    out.append(contentsOf: payload)
    return out
}

/// Decodes exactly one complete message (e.g. a fixture file).
public func decodeMessageBytes(
    _ bytes: [UInt8], maxPayloadBytes: Int = FrameFormatConstants.defaultMaxPayloadBytes
) throws -> RawMessage {
    let h = FrameFormatConstants.messageHeaderBytes
    guard bytes.count >= h else { throw FrameFormatError(.truncated, "short header") }
    let len = Int(readU32LE(bytes, 0))
    let limit = payloadLimit(kind: bytes[4], maxPayloadBytes: maxPayloadBytes)
    guard len <= limit else {
        throw FrameFormatError(.messageTooLarge, "\(len) > \(limit) bytes")
    }
    guard bytes.count == h + len else {
        throw FrameFormatError(.truncated, "expected \(h + len) bytes, got \(bytes.count)")
    }
    return RawMessage(kind: bytes[4], payload: Array(bytes[h...]))
}

/// Incremental reader for a TCP byte stream: handles split and coalesced chunks. A payload
/// larger than `maxPayloadBytes` throws `.messageTooLarge` as soon as its header arrives; after
/// any error the reader stays failed (close the connection).
public struct MessageReader: Sendable {
    public let maxPayloadBytes: Int
    private var buf: [UInt8] = []
    private var start = 0
    private var failure: FrameFormatError?

    public init(maxPayloadBytes: Int = FrameFormatConstants.defaultMaxPayloadBytes) {
        self.maxPayloadBytes = maxPayloadBytes
    }

    public var bufferedBytes: Int { buf.count - start }

    public mutating func push(_ chunk: some Collection<UInt8>) throws -> [RawMessage] {
        if let failure { throw FrameFormatError(.readerFailed, failure.description) }
        buf.append(contentsOf: chunk)
        let h = FrameFormatConstants.messageHeaderBytes
        var out: [RawMessage] = []
        while buf.count - start >= h {
            let len = Int(readU32LE(buf, start))
            let limit = payloadLimit(kind: buf[start + 4], maxPayloadBytes: maxPayloadBytes)
            guard len <= limit else {
                let e = FrameFormatError(.messageTooLarge, "\(len) > \(limit) bytes")
                failure = e
                throw e
            }
            guard buf.count - start >= h + len else { break }
            out.append(RawMessage(kind: buf[start + 4], payload: Array(buf[(start + h)..<(start + h + len)])))
            start += h + len
        }
        if start == buf.count {
            buf.removeAll(keepingCapacity: true)
            start = 0
        } else if start > 64 * 1024 && start > buf.count / 2 {
            buf.removeFirst(start)
            start = 0
        }
        return out
    }
}

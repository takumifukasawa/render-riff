/// Frame payload v1: 16-byte fixed header, canonical JSON metadata, 8-byte aligned sections.
/// Mirrors packages/frame-format/src/frame.ts (the source of truth).

public struct SectionInfo: Equatable, Sendable {
    public var name: String
    public var format: String
    public var width: Int
    public var height: Int
    /// f32: width*4, u8: width, u16mm-zstd: width*2 (decompressed), jpeg: 0.
    public var rowStride: Int
    /// From the start of the data area.
    public var offset: Int
    public var length: Int
}

public struct ClockBase: Equatable, Sendable {
    public var arkit: String
    public var sentAt: String
    public init(arkit: String, sentAt: String) { self.arkit = arkit; self.sentAt = sentAt }
    public static let device = ClockBase(arkit: "device-uptime-s", sentAt: "device-unix-ms")
}

public struct FrameTimestamps: Equatable, Sendable {
    /// ARFrame.timestamp (s, device uptime).
    public var arkit: Double
    /// Encode time (ms, device unix wall clock).
    public var sentAt: Double
    public var clockBase: ClockBase
    public init(arkit: Double, sentAt: Double, clockBase: ClockBase = .device) {
        self.arkit = arkit; self.sentAt = sentAt; self.clockBase = clockBase
    }
}

public struct Intrinsics: Equatable, Sendable {
    public var fx, fy, cx, cy: Double
    public var referenceWidth, referenceHeight: Int
    public init(fx: Double, fy: Double, cx: Double, cy: Double, referenceWidth: Int, referenceHeight: Int) {
        self.fx = fx; self.fy = fy; self.cx = cx; self.cy = cy
        self.referenceWidth = referenceWidth; self.referenceHeight = referenceHeight
    }
}

public struct Conventions: Equatable, Sendable {
    public var handedness, up, cameraForward, matrixOrder, depthUnit, imageOrigin: String
    public static let arkit = Conventions(
        handedness: "right", up: "+Y", cameraForward: "-Z", matrixOrder: "column-major",
        depthUnit: "meter", imageOrigin: "top-left")
}

/// UIInterfaceOrientation semantics (landscapeRight = sensor-native, image upright as sent).
/// Mirrors InterfaceOrientation in packages/frame-format/src/frame.ts.
public enum InterfaceOrientation: String, CaseIterable, Equatable, Sendable {
    case landscapeRight, landscapeLeft, portrait, portraitUpsideDown
}

public struct FrameMetaInput: Equatable, Sendable {
    /// Must be < 2^53 (it is a JSON number on the wire).
    public var frameId: UInt64
    public var timestamps: FrameTimestamps
    public var intrinsics: Intrinsics
    /// 4x4 column-major (ARKit camera.transform), 16 numbers.
    public var cameraToWorld: [Double]
    public var conventions: Conventions
    /// normal | limited | notAvailable
    public var trackingState: String
    public var trackingReason: String?
    /// Optional per-capture-session id (random UUID string, new each time capture starts).
    /// Omitted from the JSON when nil, so v1 fixtures are unchanged; older readers skip it.
    public var sessionId: String?
    /// Optional (stage 3): interface orientation when the frame was captured. Omitted when nil.
    public var orientation: InterfaceOrientation?
    /// Optional (stage 3): ARFrame.displayTransform as CGAffineTransform [a, b, c, d, tx, ty]
    /// (normalized image coords -> normalized viewport coords). 6 finite numbers, omitted when nil.
    public var displayTransform: [Double]?

    public init(
        frameId: UInt64, timestamps: FrameTimestamps, intrinsics: Intrinsics, cameraToWorld: [Double],
        conventions: Conventions = .arkit, trackingState: String, trackingReason: String? = nil,
        sessionId: String? = nil, orientation: InterfaceOrientation? = nil, displayTransform: [Double]? = nil
    ) {
        self.frameId = frameId; self.timestamps = timestamps; self.intrinsics = intrinsics
        self.cameraToWorld = cameraToWorld; self.conventions = conventions
        self.trackingState = trackingState; self.trackingReason = trackingReason
        self.sessionId = sessionId
        self.orientation = orientation; self.displayTransform = displayTransform
    }
}

public struct FrameMeta: Equatable, Sendable {
    public var formatVersion: Int
    public var input: FrameMetaInput
    public var sections: [SectionInfo]

    public var frameId: UInt64 { input.frameId }
}

public struct SectionInput: Sendable {
    public var name: String
    public var format: String
    public var width: Int
    public var height: Int
    /// Source bytes; f32/u8 rows may be padded (`rowStride` = source bytes per row).
    public var data: [UInt8]
    public var rowStride: Int?

    public init(name: String, format: String, width: Int, height: Int, data: [UInt8], rowStride: Int? = nil) {
        self.name = name; self.format = format; self.width = width; self.height = height
        self.data = data; self.rowStride = rowStride
    }

    /// f32 section from Float values (little-endian bytes); `rowStride` in bytes of the source.
    public static func f32(name: String, width: Int, height: Int, values: [Float], rowStride: Int? = nil) -> SectionInput {
        var bytes: [UInt8] = []
        bytes.reserveCapacity(values.count * 4)
        for v in values { appendU32LE(&bytes, v.bitPattern) }
        return SectionInput(name: name, format: "f32", width: width, height: height, data: bytes, rowStride: rowStride)
    }
}

public struct DecodedSection: Sendable {
    public var info: SectionInfo
    /// Slice of the payload (no copy).
    public var data: ArraySlice<UInt8>

    public func float32Values() throws -> [Float] {
        guard info.format == "f32" else { throw FrameFormatError(.badSection, "\(info.name) is not f32") }
        var out = [Float]()
        out.reserveCapacity(data.count / 4)
        var i = data.startIndex
        while i + 4 <= data.endIndex {
            out.append(Float(bitPattern: UInt32(data[i]) | UInt32(data[i + 1]) << 8 | UInt32(data[i + 2]) << 16 | UInt32(data[i + 3]) << 24))
            i += 4
        }
        return out
    }
}

public struct DecodedFrame: Sendable {
    public var meta: FrameMeta
    public var sections: [DecodedSection]
    public func section(named name: String) -> DecodedSection? { sections.first { $0.info.name == name } }
}

// MARK: - JSON mapping (keys are the wire names)

extension SectionInfo {
    var json: JSONValue {
        .object([
            "name": .string(name), "format": .string(format), "width": num(width), "height": num(height),
            "rowStride": num(rowStride), "offset": num(offset), "length": num(length),
        ])
    }

    init(json: JSONValue, path: String) throws {
        let f = try Fields(json, path, .badSection)
        self.init(
            name: try f.string("name"), format: try f.string("format"), width: try f.uint("width"),
            height: try f.uint("height"), rowStride: try f.uint("rowStride"), offset: try f.uint("offset"),
            length: try f.uint("length"))
    }
}

extension FrameMetaInput {
    /// Members of the metadata object other than formatVersion / sections.
    var jsonMembers: [String: JSONValue] {
        var o: [String: JSONValue] = [
            "frameId": .number(Double(frameId)),
            "timestamps": .object([
                "arkit": .number(timestamps.arkit), "sentAt": .number(timestamps.sentAt),
                "clockBase": .object([
                    "arkit": .string(timestamps.clockBase.arkit), "sentAt": .string(timestamps.clockBase.sentAt),
                ]),
            ]),
            "intrinsics": .object([
                "fx": .number(intrinsics.fx), "fy": .number(intrinsics.fy), "cx": .number(intrinsics.cx),
                "cy": .number(intrinsics.cy), "referenceWidth": num(intrinsics.referenceWidth),
                "referenceHeight": num(intrinsics.referenceHeight),
            ]),
            "cameraToWorld": .array(cameraToWorld.map { .number($0) }),
            "conventions": .object([
                "handedness": .string(conventions.handedness), "up": .string(conventions.up),
                "cameraForward": .string(conventions.cameraForward),
                "matrixOrder": .string(conventions.matrixOrder), "depthUnit": .string(conventions.depthUnit),
                "imageOrigin": .string(conventions.imageOrigin),
            ]),
            "trackingState": .string(trackingState),
        ]
        o.setOptional("trackingReason", trackingReason)
        o.setOptional("sessionId", sessionId)
        o.setOptional("orientation", orientation?.rawValue)
        if let d = displayTransform { o["displayTransform"] = .array(d.map { .number($0) }) }
        return o
    }

    var json: JSONValue { .object(jsonMembers) }

    init(json: JSONValue) throws {
        let f = try Fields(json, "meta", .badMeta)
        let ts = try f.object("timestamps")
        let cb = try ts.object("clockBase")
        let intr = try f.object("intrinsics")
        let conv = try f.object("conventions")
        let m = try f.array("cameraToWorld").map { v -> Double in
            guard case .number(let d) = v else { throw f.fail("cameraToWorld", "must be 16 finite numbers") }
            return d
        }
        guard m.count == 16 else { throw f.fail("cameraToWorld", "must be 16 finite numbers") }
        var displayTransform: [Double]?
        if f.has("displayTransform") {
            let d = try f.array("displayTransform").map { v -> Double in
                guard case .number(let x) = v else { throw f.fail("displayTransform", "must be 6 finite numbers") }
                return x
            }
            guard d.count == 6 else { throw f.fail("displayTransform", "must be 6 finite numbers") }
            displayTransform = d
        }
        // Unknown orientation names are ignored (forward compatible), a non-string is an error.
        let orientation = try f.optionalString("orientation").flatMap(InterfaceOrientation.init(rawValue:))
        self.init(
            frameId: UInt64(try f.uint("frameId")),
            timestamps: FrameTimestamps(
                arkit: try ts.number("arkit"), sentAt: try ts.number("sentAt"),
                clockBase: ClockBase(arkit: try cb.string("arkit"), sentAt: try cb.string("sentAt"))),
            intrinsics: Intrinsics(
                fx: try intr.number("fx"), fy: try intr.number("fy"), cx: try intr.number("cx"),
                cy: try intr.number("cy"), referenceWidth: try intr.uint("referenceWidth"),
                referenceHeight: try intr.uint("referenceHeight")),
            cameraToWorld: m,
            conventions: Conventions(
                handedness: try conv.string("handedness"), up: try conv.string("up"),
                cameraForward: try conv.string("cameraForward"), matrixOrder: try conv.string("matrixOrder"),
                depthUnit: try conv.string("depthUnit"), imageOrigin: try conv.string("imageOrigin")),
            trackingState: try f.string("trackingState"),
            trackingReason: try f.optionalString("trackingReason"),
            sessionId: try f.optionalString("sessionId"),
            orientation: orientation, displayTransform: displayTransform)
    }
}

extension FrameMeta {
    var json: JSONValue {
        var o = input.jsonMembers
        o["formatVersion"] = num(formatVersion)
        o["sections"] = .array(sections.map(\.json))
        return .object(o)
    }

    init(json: JSONValue) throws {
        let f = try Fields(json, "meta", .badMeta)
        let v = try f.uint("formatVersion")
        guard v == FrameFormatConstants.formatVersion else {
            throw FrameFormatError(.unsupportedVersion, "meta.formatVersion \(v)")
        }
        let sections = try f.array("sections").enumerated().map {
            try SectionInfo(json: $0.element, path: "meta.sections[\($0.offset)]")
        }
        self.init(formatVersion: v, input: try FrameMetaInput(json: json), sections: sections)
    }
}

// MARK: - Encode / decode

private func bytesPerPixel(_ format: String) -> Int? {
    switch format {
    case "f32": return 4
    case "u8": return 1
    default: return nil
    }
}

private func align(_ n: Int) -> Int {
    let a = FrameFormatConstants.sectionAlign
    return (n + a - 1) / a * a
}

private func checkSectionNames(_ names: [String]) throws {
    var seen = Set<String>()
    for n in names where !seen.insert(n).inserted {
        throw FrameFormatError(.badSection, "duplicate section \(n)")
    }
    for r in ["rgb", "depth"] where !seen.contains(r) {
        throw FrameFormatError(.badSection, "missing required section \(r)")
    }
}

private func pack(_ s: SectionInput) throws -> (rowStride: Int, bytes: [UInt8]) {
    func bad(_ what: String) -> FrameFormatError { FrameFormatError(.badSection, "section \(s.name): \(what)") }
    guard !s.name.isEmpty else { throw bad("empty name") }
    guard s.width >= 0, s.height >= 0 else { throw bad("negative size") }
    guard let bpp = bytesPerPixel(s.format) else {
        return (s.format == "u16mm-zstd" ? s.width * 2 : (s.rowStride ?? 0), s.data)
    }
    let tight = s.width * bpp
    let stride = s.rowStride ?? tight
    guard stride >= tight else { throw bad("rowStride \(stride) < width*\(bpp)") }
    let need = s.height == 0 ? 0 : stride * (s.height - 1) + tight
    guard s.data.count >= need, s.data.count <= stride * s.height else {
        throw bad("data is \(s.data.count) bytes, expected \(stride)*\(s.height) (stride*height)")
    }
    if stride == tight { return (tight, Array(s.data[0..<(tight * s.height)])) }
    var out = [UInt8]()
    out.reserveCapacity(tight * s.height)
    for y in 0..<s.height { out.append(contentsOf: s.data[(y * stride)..<(y * stride + tight)]) }
    return (tight, out)
}

public func encodeFramePayload(meta: FrameMetaInput, sections: [SectionInput]) throws -> [UInt8] {
    guard meta.frameId <= 9_007_199_254_740_991 else {
        throw FrameFormatError(.badMeta, "frameId \(meta.frameId) must be < 2^53")
    }
    guard meta.cameraToWorld.count == 16 else { throw FrameFormatError(.badMeta, "cameraToWorld must have 16 numbers") }
    if let d = meta.displayTransform, d.count != 6 || d.contains(where: { !$0.isFinite }) {
        throw FrameFormatError(.badMeta, "displayTransform must be 6 finite numbers")
    }
    try checkSectionNames(sections.map(\.name))
    let packed = try sections.map(pack)
    var table: [SectionInfo] = []
    var offset = 0
    for (s, p) in zip(sections, packed) {
        offset = align(offset)
        table.append(SectionInfo(
            name: s.name, format: s.format, width: s.width, height: s.height, rowStride: p.rowStride,
            offset: offset, length: p.bytes.count))
        offset += p.bytes.count
    }
    let full = FrameMeta(formatVersion: FrameFormatConstants.formatVersion, input: meta, sections: table)
    let json = try full.json.canonicalBytes()
    guard json.count <= FrameFormatConstants.maxMetaBytes else { throw FrameFormatError(.badMeta, "metadata too large") }
    let dataStart = align(FrameFormatConstants.frameHeaderBytes + json.count)
    var out = [UInt8]()
    out.reserveCapacity(dataStart + offset)
    out.append(contentsOf: FrameFormatConstants.frameMagic)
    appendU16LE(&out, UInt16(FrameFormatConstants.formatVersion))
    appendU16LE(&out, UInt16(FrameFormatConstants.frameHeaderBytes))
    appendU32LE(&out, UInt32(json.count))
    appendU32LE(&out, 0)
    out.append(contentsOf: json)
    for (t, p) in zip(table, packed) {
        out.append(contentsOf: repeatElement(0, count: dataStart + t.offset - out.count))
        out.append(contentsOf: p.bytes)
    }
    if out.count < dataStart { out.append(contentsOf: repeatElement(0, count: dataStart - out.count)) }
    return out
}

public func encodeFrameMessage(meta: FrameMetaInput, sections: [SectionInput]) throws -> [UInt8] {
    try encodeMessage(kind: MessageKind.frame.rawValue, payload: encodeFramePayload(meta: meta, sections: sections))
}

/// Decodes a frame payload. Section data are slices of `payload`; unknown sections are kept
/// (skip what you do not know) and unknown metadata keys are ignored.
public func decodeFramePayload(_ payload: [UInt8]) throws -> DecodedFrame {
    guard payload.count >= FrameFormatConstants.frameHeaderBytes else { throw FrameFormatError(.truncated, "short frame header") }
    guard Array(payload[0..<4]) == FrameFormatConstants.frameMagic else { throw FrameFormatError(.badMagic, "bad frame magic") }
    let version = Int(readU16LE(payload, 4))
    guard version == FrameFormatConstants.formatVersion else {
        throw FrameFormatError(.unsupportedVersion, "frame version \(version)")
    }
    let headerLength = Int(readU16LE(payload, 6))
    let metaLength = Int(readU32LE(payload, 8))
    guard headerLength >= FrameFormatConstants.frameHeaderBytes else { throw FrameFormatError(.badHeader, "headerLength < 16") }
    guard metaLength <= FrameFormatConstants.maxMetaBytes else { throw FrameFormatError(.badMeta, "metadata too large") }
    guard headerLength + metaLength <= payload.count else { throw FrameFormatError(.truncated, "metadata") }
    let meta = try FrameMeta(json: JSONValue.parse(payload[headerLength..<(headerLength + metaLength)]))
    try checkSectionNames(meta.sections.map(\.name))
    let dataStart = align(headerLength + metaLength)
    let dataLength = max(0, payload.count - dataStart)
    let sections = try meta.sections.map { s -> DecodedSection in
        func bad(_ what: String) -> FrameFormatError { FrameFormatError(.badSection, "section \(s.name) (\(s.format)): \(what)") }
        // Dimensions are attacker-controlled on the Wi-Fi path: bound them (mirrors TS checkSectionShape).
        let maxDim = FrameFormatConstants.maxSectionDimension
        guard s.width <= maxDim, s.height <= maxDim else {
            throw bad("\(s.width)x\(s.height) exceeds \(maxDim) per side")
        }
        if let bpp = bytesPerPixel(s.format) {
            let empty = s.width == 0 && s.height == 0 && s.length == 0
            if !empty && (s.width == 0 || s.height == 0) { throw bad("zero dimension \(s.width)x\(s.height)") }
            guard s.rowStride == s.width * bpp else { throw bad("rowStride \(s.rowStride) != width*\(bpp)") }
            guard s.length == s.rowStride * s.height else { throw bad("length \(s.length) != rowStride*height") }
        } else if s.format == "jpeg" {
            if s.rowStride != 0 { throw bad("jpeg rowStride must be 0") }
            if s.length > 0 && (s.width == 0 || s.height == 0) {
                throw bad("zero dimension \(s.width)x\(s.height) with \(s.length) bytes")
            }
        }
        guard s.offset + s.length <= dataLength else {
            throw FrameFormatError(.truncated, "section \(s.name) extends past the payload")
        }
        let at = dataStart + s.offset
        return DecodedSection(info: s, data: payload[at..<(at + s.length)])
    }
    return DecodedFrame(meta: meta, sections: sections)
}

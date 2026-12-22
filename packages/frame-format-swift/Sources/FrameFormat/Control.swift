/// Control messages: payload = canonical JSON object. Mirrors packages/frame-format/src/control.ts.

public struct StreamConfig: Equatable, Sendable {
    public struct RGB: Equatable, Sendable {
        public var width: Int
        public var height: Int
        /// JPEG quality 0...1
        public var quality: Double
        public init(width: Int, height: Int, quality: Double) { self.width = width; self.height = height; self.quality = quality }
    }
    public var rgb: RGB
    public var fps: Double
    /// f32 | u16mm-zstd
    public var depthEncoding: String
    public var personMask: Bool
    public init(rgb: RGB, fps: Double, depthEncoding: String, personMask: Bool) {
        self.rgb = rgb; self.fps = fps; self.depthEncoding = depthEncoding; self.personMask = personMask
    }
}

public struct StreamStatus: Equatable, Sendable {
    /// idle | streaming | error
    public var state: String
    public var fps: Double
    public var framesSent: Int
    public var framesDropped: Int
    public var personMaskSupported: Bool
    public var thermalState: String?
    /// usb | wifi
    public var link: String?
    public init(
        state: String, fps: Double, framesSent: Int, framesDropped: Int, personMaskSupported: Bool,
        thermalState: String? = nil, link: String? = nil
    ) {
        self.state = state; self.fps = fps; self.framesSent = framesSent; self.framesDropped = framesDropped
        self.personMaskSupported = personMaskSupported; self.thermalState = thermalState; self.link = link
    }
}

public enum ControlMessage: Equatable, Sendable {
    case ping(t0: Double)
    case pong(t0: Double, t1: Double, t2: Double)
    case start
    case stop
    case config(StreamConfig)
    case status(StreamStatus)
    case error(code: String, message: String)
    /// Device -> Mac: the remote screen was opened / closed (re-sent on every connection).
    case remoteOpen(open: Bool)
    /// Mac -> device.
    case remoteSurface(RemoteSurface)
    /// Mac -> device.
    case remoteValues(RemoteValues)
    /// Device -> Mac.
    case remoteInput(RemoteInput)

    public var kind: MessageKind {
        switch self {
        case .ping: .ping
        case .pong: .pong
        case .start: .start
        case .stop: .stop
        case .config: .config
        case .status: .status
        case .error: .error
        case .remoteOpen: .remoteOpen
        case .remoteSurface: .remoteSurface
        case .remoteValues: .remoteValues
        case .remoteInput: .remoteInput
        }
    }

    /// The JSON object carried in the payload.
    public var body: JSONValue {
        switch self {
        case .ping(let t0): return .object(["t0": .number(t0)])
        case .pong(let t0, let t1, let t2): return .object(["t0": .number(t0), "t1": .number(t1), "t2": .number(t2)])
        case .start, .stop: return .object([:])
        case .config(let c):
            return .object([
                "rgb": .object(["width": num(c.rgb.width), "height": num(c.rgb.height), "quality": .number(c.rgb.quality)]),
                "fps": .number(c.fps), "depthEncoding": .string(c.depthEncoding), "personMask": .bool(c.personMask),
            ])
        case .status(let s):
            var o: [String: JSONValue] = [
                "state": .string(s.state), "fps": .number(s.fps), "framesSent": num(s.framesSent),
                "framesDropped": num(s.framesDropped), "personMaskSupported": .bool(s.personMaskSupported),
            ]
            o.setOptional("thermalState", s.thermalState)
            o.setOptional("link", s.link)
            return .object(o)
        case .error(let code, let message): return .object(["code": .string(code), "message": .string(message)])
        case .remoteOpen(let open): return .object(["open": .bool(open)])
        case .remoteSurface(let s): return s.json
        case .remoteValues(let v): return v.json
        case .remoteInput(let i): return i.json
        }
    }

    public init(kind: MessageKind, body: JSONValue) throws {
        let f = try Fields(body, String(describing: kind), .badControl)
        switch kind {
        case .frame: throw FrameFormatError(.badControl, "frame is not a control message")
        case .ping: self = .ping(t0: try f.number("t0"))
        case .pong: self = .pong(t0: try f.number("t0"), t1: try f.number("t1"), t2: try f.number("t2"))
        case .start: self = .start
        case .stop: self = .stop
        case .config:
            let rgb = try f.object("rgb")
            self = .config(StreamConfig(
                rgb: .init(width: try rgb.uint("width"), height: try rgb.uint("height"), quality: try rgb.number("quality")),
                fps: try f.number("fps"), depthEncoding: try f.string("depthEncoding"), personMask: try f.bool("personMask")))
        case .status:
            self = .status(StreamStatus(
                state: try f.string("state"), fps: try f.number("fps"), framesSent: try f.uint("framesSent"),
                framesDropped: try f.uint("framesDropped"), personMaskSupported: try f.bool("personMaskSupported"),
                thermalState: try f.optionalString("thermalState"), link: try f.optionalString("link")))
        case .error: self = .error(code: try f.string("code"), message: try f.string("message"))
        case .remoteOpen: self = .remoteOpen(open: try f.bool("open"))
        case .remoteSurface: self = .remoteSurface(try RemoteSurface(f))
        case .remoteValues: self = .remoteValues(try RemoteValues(f))
        case .remoteInput: self = .remoteInput(try RemoteInput(f))
        }
    }
}

public func encodeControlPayload(_ m: ControlMessage) throws -> [UInt8] { try m.body.canonicalBytes() }

public func encodeControlMessage(_ m: ControlMessage) throws -> [UInt8] {
    try encodeMessage(kind: m.kind.rawValue, payload: encodeControlPayload(m))
}

public enum Message: Sendable {
    case frame(DecodedFrame)
    case control(ControlMessage)
    /// Unknown kind from a newer peer: skip it.
    case unknown(kind: UInt8, payload: [UInt8])
}

public func decodeMessage(_ raw: RawMessage) throws -> Message {
    guard let kind = MessageKind(rawValue: raw.kind) else { return .unknown(kind: raw.kind, payload: raw.payload) }
    if kind == .frame { return .frame(try decodeFramePayload(raw.payload)) }
    let body: JSONValue
    do {
        body = try JSONValue.parse(raw.payload)
    } catch let e as FrameFormatError {
        throw FrameFormatError(.badControl, e.message)
    }
    return .control(try ControlMessage(kind: kind, body: body))
}

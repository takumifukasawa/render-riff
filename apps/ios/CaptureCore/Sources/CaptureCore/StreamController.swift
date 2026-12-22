/// Fixed transport constants on the device side (Mac side mirrors them; see docs/architecture.md).
public enum StreamPort {
    public static let tcp: UInt16 = 47800
    public static let bonjourType = "_renderriff._tcp"
}

/// Effective stream settings (from `config`, clamped to what the device can do).
public struct StreamSettings: Equatable, Sendable {
    public var rgbWidth: Int
    public var rgbHeight: Int
    public var jpegQuality: Double
    public var fps: Double
    public var personMask: Bool

    public init(rgbWidth: Int, rgbHeight: Int, jpegQuality: Double, fps: Double, personMask: Bool) {
        self.rgbWidth = rgbWidth; self.rgbHeight = rgbHeight; self.jpegQuality = jpegQuality
        self.fps = fps; self.personMask = personMask
    }

    public static let defaults = StreamSettings(rgbWidth: 960, rgbHeight: 720, jpegQuality: 0.7, fps: 30, personMask: true)

    /// Clamp a requested config: rgb 16...1920 x 16...1440 rounded down to even, quality 0.05...1, fps 1...60.
    public init(clamping c: StreamConfig) {
        func even(_ v: Int, _ lo: Int, _ hi: Int) -> Int { min(max(v, lo), hi) & ~1 }
        self.init(
            rgbWidth: even(c.rgb.width, 16, 1920), rgbHeight: even(c.rgb.height, 16, 1440),
            jpegQuality: min(max(c.rgb.quality.isFinite ? c.rgb.quality : 0.7, 0.05), 1),
            fps: min(max(c.fps.isFinite ? c.fps : 30, 1), 60), personMask: c.personMask)
    }
}

/// Clock ping responder: t1 = device receive time, t2 = device send time (`device-unix-ms`).
public enum ClockResponder {
    public static func pong(t0: Double, t1: Double, t2: Double) -> ControlMessage {
        .pong(t0: t0, t1: t1, t2: t2)
    }
}

/// What the app must do in response to one incoming control message.
public enum StreamAction: Equatable, Sendable {
    case send(ControlMessage)
    case startCapture
    case stopCapture
    case applySettings(StreamSettings)
}

/// Device-side control protocol state (ARKit/Network-independent).
public struct StreamController: Sendable {
    public private(set) var settings: StreamSettings

    public init(settings: StreamSettings = .defaults) {
        self.settings = settings
    }

    public mutating func handle(_ m: ControlMessage, receivedAtMs: Double, nowMs: () -> Double) -> [StreamAction] {
        switch m {
        case .ping(let t0):
            return [.send(ClockResponder.pong(t0: t0, t1: receivedAtMs, t2: nowMs()))]
        case .start:
            return [.startCapture]
        case .stop:
            return [.stopCapture]
        case .config(let c):
            settings = StreamSettings(clamping: c)
            var out: [StreamAction] = [.applySettings(settings)]
            if c.depthEncoding != "f32" {
                out.append(.send(.error(
                    code: "unsupported-depth-encoding",
                    message: "depthEncoding \(c.depthEncoding) is not implemented; sending f32")))
            }
            return out
        case .pong, .status, .error:
            return []
        case .remoteOpen, .remoteSurface, .remoteValues, .remoteInput:
            // Not capture control; RcamCapturePlugin routes these to / from the WebView (F5-5a).
            return []
        }
    }
}

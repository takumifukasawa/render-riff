/// Mirrors `FrameFormatError` in packages/frame-format (same codes).
public struct FrameFormatError: Error, Equatable, CustomStringConvertible {
    public enum Code: String, Sendable {
        case messageTooLarge = "message-too-large"
        case truncated
        case badHeader = "bad-header"
        case badMagic = "bad-magic"
        case unsupportedVersion = "unsupported-version"
        case badMeta = "bad-meta"
        case badSection = "bad-section"
        case badControl = "bad-control"
        case readerFailed = "reader-failed"
    }

    public let code: Code
    public let message: String

    public init(_ code: Code, _ message: String) {
        self.code = code
        self.message = message
    }

    public var description: String { "\(code.rawValue): \(message)" }
}

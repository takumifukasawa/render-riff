import Foundation

/// Why a remote message from the WebView was refused (the bridge call rejects with this).
public enum RemoteLinkError: Error, Equatable, CustomStringConvertible {
    /// Only `remoteOpen` / `remoteInput` go device -> Mac.
    case kindNotAllowed(String)
    /// Not plain JSON, or the wire decoder refused it.
    case badMessage(String)
    /// Encoded payload over the 64 KiB control cap.
    case tooLarge(Int)

    public var description: String {
        switch self {
        case .kindNotAllowed(let k): "kind \"\(k)\" cannot be sent from the device (remoteOpen | remoteInput)"
        case .badMessage(let m): "bad remote message: \(m)"
        case .tooLarge(let n): "remote message is \(n) bytes (limit \(FrameFormatConstants.defaultMaxControlPayloadBytes))"
        }
    }
}

/// F5 remote control between the link and the WebView (docs/plans/active/f5-iphone-control.md "どうつなぐか").
/// The native side only routes and validates the wire shape; ids, ranges and `rev` are the Mac's job.
/// - WebView -> Mac: `outgoing` (bridge `sendRemote`). Remembers whether the remote screen is open so a new
///   connection gets `remoteOpen(true)` again without a bridge round trip (`onConnect`).
/// - Mac -> WebView: `webEvent` (`remoteSurface` / `remoteValues`, payload = the TS `Remote*Message` incl. `kind`).
/// - Every connect / disconnect: `connectionEvent` (`remoteConnection`).
public struct RemoteLink: Sendable {
    public static let connectionEventName = "remoteConnection"

    /// Last `remoteOpen.open` the WebView sent.
    public private(set) var open = false

    public init() {}

    /// Validate one message from the WebView (`{kind, ...fields}`, Foundation- or Swift-typed) into a wire message.
    public mutating func outgoing(_ message: [String: Any]) throws -> ControlMessage {
        let kindName = message["kind"] as? String ?? ""
        let kind: MessageKind
        switch kindName {
        case "remoteOpen": kind = .remoteOpen
        case "remoteInput": kind = .remoteInput
        default: throw RemoteLinkError.kindNotAllowed(kindName)
        }
        var body = message
        body.removeValue(forKey: "kind")
        let m: ControlMessage
        do {
            m = try ControlMessage(kind: kind, body: try JSONBridge.value(body))
        } catch let e as RemoteLinkError {
            throw e
        } catch {
            throw RemoteLinkError.badMessage("\(error)")
        }
        let size = (try? encodeControlPayload(m).count) ?? Int.max
        if size > FrameFormatConstants.defaultMaxControlPayloadBytes { throw RemoteLinkError.tooLarge(size) }
        if case .remoteOpen(let o) = m { open = o }
        return m
    }

    /// Messages to send right after a client connects.
    public func onConnect() -> [ControlMessage] { open ? [.remoteOpen(open: true)] : [] }

    /// Payload of the `remoteConnection` WebView event. `remoteOpen`: the device re-sent `remoteOpen(true)` itself.
    public func connectionEvent(connected: Bool, link: String?) -> [String: Any] {
        var p: [String: Any] = ["connected": connected, "remoteOpen": open]
        if let link { p["link"] = link }
        return p
    }

    /// WebView event for a Mac -> device remote message; nil for every other kind.
    public static func webEvent(for m: ControlMessage) -> (name: String, data: [String: Any])? {
        let name: String
        switch m {
        case .remoteSurface: name = "remoteSurface"
        case .remoteValues: name = "remoteValues"
        default: return nil
        }
        guard var data = JSONBridge.foundation(m.body) as? [String: Any] else { return nil }
        data["kind"] = name
        return (name, data)
    }
}

/// How an outgoing control message may replace a still-waiting one in the `SendQueue`.
public struct ControlCoalescing: Equatable, Sendable {
    public var key: String
    /// Move the replacement behind messages queued since (keeps `seq` ordered).
    public var moveToEnd: Bool

    public init(key: String, moveToEnd: Bool) { self.key = key; self.moveToEnd = moveToEnd }

    /// `status`: latest only. `remoteInput` with writes only: latest per set of ids, so a slow link keeps only the
    /// newest value of each control without dropping another control's last value. Inputs with `press` / `action`
    /// never coalesce (every press counts, in order).
    public static func of(_ m: ControlMessage) -> ControlCoalescing? {
        switch m {
        case .status:
            return ControlCoalescing(key: "status", moveToEnd: false)
        case .remoteInput(let i) where i.press.isEmpty && i.action == nil && !i.writes.isEmpty:
            let ids = Set(i.writes.map(\.id)).sorted().joined(separator: "\u{1F}")
            return ControlCoalescing(key: "remote.writes:" + ids, moveToEnd: true)
        default:
            return nil
        }
    }
}

/// Foundation (`JSONSerialization` / Capacitor `JSObject`) <-> `JSONValue`.
enum JSONBridge {
    static func value(_ any: Any) throws -> JSONValue {
        switch any {
        case is NSNull:
            return .null
        case let n as NSNumber:
            // Booleans arrive as NSNumber too; only CFBoolean is a boolean (1 is not true).
            if CFGetTypeID(n) == CFBooleanGetTypeID() { return .bool(n.boolValue) }
            let d = n.doubleValue
            guard d.isFinite else { throw RemoteLinkError.badMessage("non-finite number") }
            return .number(d)
        case let s as String:
            return .string(s)
        case let a as [Any]:
            return .array(try a.map(value))
        case let o as [String: Any]:
            return .object(try o.mapValues(value))
        default:
            throw RemoteLinkError.badMessage("unsupported value of type \(type(of: any))")
        }
    }

    static func foundation(_ v: JSONValue) -> Any {
        switch v {
        case .null: NSNull()
        case .bool(let b): b
        case .number(let d): d
        case .string(let s): s
        case .array(let a): a.map(foundation)
        case .object(let o): o.mapValues(foundation)
        }
    }
}

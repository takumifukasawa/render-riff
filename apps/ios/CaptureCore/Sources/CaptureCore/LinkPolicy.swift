import Foundation

/// Link policy (decision 0006): USB (usbmux) is the default and only always-on link. usbmux `Connect` reaches the
/// device app through a connection that arrives on LOOPBACK (127.0.0.1; the same assumption PeerTalk makes by
/// listening on `INADDR_LOOPBACK`), so a loopback-only listener accepts USB and nothing else. Wi-Fi listening and
/// Bonjour exist only while the user has the "Wi-Fi (insecure)" switch on.
///
/// Fallback if a device test shows usbmux arriving elsewhere: also bind `::1`, or use
/// `requiredInterfaceType = .loopback`; do NOT widen to all interfaces by default.

public enum ListenerScope: String, Equatable, Sendable {
    /// 127.0.0.1 only: reachable from usbmux, not from Wi-Fi or the CoreDevice link-local interface.
    case loopback
    /// All interfaces (Wi-Fi, link-local, loopback). Only with Wi-Fi enabled.
    case allInterfaces
}

public struct ListenerSpec: Equatable, Sendable {
    public var scope: ListenerScope
    public var advertiseBonjour: Bool

    public init(scope: ListenerScope, advertiseBonjour: Bool) {
        self.scope = scope; self.advertiseBonjour = advertiseBonjour
    }

    /// Names reported in the status (`usb`, `wifi`): which links this listener can serve.
    public var links: [String] {
        scope == .loopback ? ["usb"] : ["usb", "wifi"]
    }
}

/// Persistent link settings. `wifiEnabled` defaults to false: after a fresh install or a reset the phone is USB-only.
public struct LinkSettings: Equatable, Sendable {
    public var wifiEnabled: Bool

    public init(wifiEnabled: Bool = false) {
        self.wifiEnabled = wifiEnabled
    }

    public static let defaults = LinkSettings()
}

public enum ListenerPlan {
    /// The listener to run for the given settings. One listener at a time: the all-interfaces one also serves
    /// loopback (USB), and binding a second socket to the same port next to it would be an address conflict.
    public static func plan(for settings: LinkSettings) -> ListenerSpec {
        settings.wifiEnabled
            ? ListenerSpec(scope: .allInterfaces, advertiseBonjour: true)
            : ListenerSpec(scope: .loopback, advertiseBonjour: false)
    }
}

/// Minimal key-value storage so persistence is testable without UserDefaults.
public protocol SettingsStorage: AnyObject {
    func loadBool(_ key: String) -> Bool?
    func saveBool(_ value: Bool, _ key: String)
}

extension UserDefaults: SettingsStorage {
    public func loadBool(_ key: String) -> Bool? { object(forKey: key) as? Bool }
    public func saveBool(_ value: Bool, _ key: String) { set(value, forKey: key) }
}

public enum LinkSettingsStore {
    public static let wifiEnabledKey = "dev.renderriff.capture.wifiEnabled"

    public static func load(_ storage: SettingsStorage) -> LinkSettings {
        LinkSettings(wifiEnabled: storage.loadBool(wifiEnabledKey) ?? LinkSettings.defaults.wifiEnabled)
    }

    public static func save(_ settings: LinkSettings, to storage: SettingsStorage) {
        storage.saveBool(settings.wifiEnabled, wifiEnabledKey)
    }
}

public enum LinkClassifier {
    /// Link kind of a client: loopback = usbmux (`usb`); otherwise `wifi` when the path uses Wi-Fi, else unknown.
    public static func kind(isLoopback: Bool, usesWifi: Bool) -> String? {
        if isLoopback { return "usb" }
        return usesWifi ? "wifi" : nil
    }
}

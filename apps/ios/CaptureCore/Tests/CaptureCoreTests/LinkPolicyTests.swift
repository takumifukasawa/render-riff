import XCTest
@testable import CaptureCore

private final class MemoryStorage: SettingsStorage {
    var values: [String: Bool] = [:]
    func loadBool(_ key: String) -> Bool? { values[key] }
    func saveBool(_ value: Bool, _ key: String) { values[key] = value }
}

final class LinkPolicyTests: XCTestCase {
    func testDefaultIsUsbOnlyLoopbackWithoutBonjour() {
        XCTAssertFalse(LinkSettings.defaults.wifiEnabled)
        let spec = ListenerPlan.plan(for: .defaults)
        XCTAssertEqual(spec, ListenerSpec(scope: .loopback, advertiseBonjour: false))
        XCTAssertEqual(spec.links, ["usb"])
    }

    func testWifiEnabledListensOnAllInterfacesWithBonjour() {
        let spec = ListenerPlan.plan(for: LinkSettings(wifiEnabled: true))
        XCTAssertEqual(spec, ListenerSpec(scope: .allInterfaces, advertiseBonjour: true))
        XCTAssertEqual(spec.links, ["usb", "wifi"])
    }

    func testBonjourNeverAdvertisedOnLoopbackPlan() {
        for wifi in [false, true] {
            let spec = ListenerPlan.plan(for: LinkSettings(wifiEnabled: wifi))
            XCTAssertEqual(spec.advertiseBonjour, spec.scope == .allInterfaces)
        }
    }

    func testFreshStorageLoadsWifiOff() {
        XCTAssertEqual(LinkSettingsStore.load(MemoryStorage()), LinkSettings(wifiEnabled: false))
    }

    func testPersistenceRoundTrip() {
        let s = MemoryStorage()
        LinkSettingsStore.save(LinkSettings(wifiEnabled: true), to: s)
        XCTAssertTrue(LinkSettingsStore.load(s).wifiEnabled)
        LinkSettingsStore.save(LinkSettings(wifiEnabled: false), to: s)
        XCTAssertFalse(LinkSettingsStore.load(s).wifiEnabled)
    }

    func testUserDefaultsBackedStorage() {
        let suite = "dev.renderriff.tests.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: suite)!
        defer { d.removePersistentDomain(forName: suite) }
        XCTAssertFalse(LinkSettingsStore.load(d).wifiEnabled)
        LinkSettingsStore.save(LinkSettings(wifiEnabled: true), to: d)
        XCTAssertTrue(LinkSettingsStore.load(d).wifiEnabled)
    }

    func testLinkClassification() {
        XCTAssertEqual(LinkClassifier.kind(isLoopback: true, usesWifi: false), "usb")
        XCTAssertEqual(LinkClassifier.kind(isLoopback: false, usesWifi: true), "wifi")
        XCTAssertNil(LinkClassifier.kind(isLoopback: false, usesWifi: false))
    }
}

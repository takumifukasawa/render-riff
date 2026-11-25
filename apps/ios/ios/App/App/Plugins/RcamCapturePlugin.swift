import Capacitor
import CaptureCore
import Foundation

/// Bridge for capture control and status only (no frame data crosses the bridge).
/// S01 scaffold: no ARKit; emits a fake heartbeat so the UI event path can be verified.
@objc(RcamCapturePlugin)
public class RcamCapturePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RcamCapturePlugin"
    public let jsName = "RcamCapture"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
    ]

    private var capturing = false
    private var heartbeat = 0
    private var fpsCounter = FpsCounter(window: 2.0)
    private var timer: Timer?

    private var statusPayload: [String: Any] {
        [
            "capturing": capturing,
            "connection": "none",
            "fps": fpsCounter.fps,
            "tracking": "unavailable",
            "depthAvailable": false,
            "heartbeat": heartbeat,
        ]
    }

    @objc func start(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if !self.capturing {
                self.capturing = true
                self.fpsCounter = FpsCounter(window: 2.0)
                self.timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
                    self?.tick()
                }
            }
            call.resolve(self.statusPayload)
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.capturing = false
            self.timer?.invalidate()
            self.timer = nil
            self.fpsCounter = FpsCounter(window: 2.0)
            call.resolve(self.statusPayload)
        }
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(self.statusPayload) }
    }

    private func tick() {
        heartbeat += 1
        fpsCounter.record(timestamp: ProcessInfo.processInfo.systemUptime)
        notifyListeners("status", data: statusPayload)
    }
}

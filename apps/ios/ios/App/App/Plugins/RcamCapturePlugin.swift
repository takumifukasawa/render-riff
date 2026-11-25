import Capacitor
import CaptureCore
import Foundation
import UIKit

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
        CAPPluginMethod(name: "spikeRun", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "spikeAuto", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getReport", returnType: CAPPluginReturnPromise),
    ]

    private var capturing = false
    private var heartbeat = 0
    private var fpsCounter = FpsCounter(window: 2.0)
    private var timer: Timer?
    private let spike = DepthSpike()
    private var spikeBusy = false
    private var spikeProgress = "idle"

    public func autoStartIfRequested() {
        spikeLog("[spike] autoStart args=\(ProcessInfo.processInfo.arguments)")
        if ProcessInfo.processInfo.arguments.contains("--spike-auto") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.runAuto(seconds: 10) }
        }
    }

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

// MARK: - S02 device spike (temporary; removed once the real capture pipeline lands in S05)
extension RcamCapturePlugin {
    private func reportPayload() -> [String: Any] {
        let dev = UIDevice.current
        var sys = utsname(); uname(&sys)
        let model = withUnsafeBytes(of: &sys.machine) { String(cString: $0.bindMemory(to: CChar.self).baseAddress!) }
        return [
            "progress": spikeProgress,
            "device": ["model": model, "systemVersion": dev.systemVersion],
            "support": spike.support,
            "phases": spike.phases,
        ]
    }

    private func emitReport(final: Bool) {
        let payload = reportPayload()
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
           let text = String(data: data, encoding: .utf8) {
            if final {
                spikeLog("[spike-report] \(text)")
                if let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
                    try? text.write(to: dir.appendingPathComponent("spike-report.json"), atomically: true, encoding: .utf8)
                }
            }
            notifyListeners("report", data: ["json": text, "progress": spikeProgress, "final": final])
        }
    }

    fileprivate func runAuto(seconds: Double) {
        guard !spikeBusy else { return }
        spikeBusy = true
        _ = spike.probeSupport()
        spikeProgress = "depth"
        emitReport(final: false)
        spike.onFinished = { [weak self] in
            DispatchQueue.main.async {
                guard let self else { return }
                if self.spikeProgress == "depth" {
                    self.spikeProgress = "depthPerson"
                    self.emitReport(final: false)
                    self.spike.run(mode: .depthPerson, seconds: seconds)
                } else {
                    self.spike.stop()
                    self.spikeProgress = "done"
                    self.spikeBusy = false
                    self.emitReport(final: true)
                }
            }
        }
        spike.run(mode: .depth, seconds: seconds)
    }

    @objc func spikeAuto(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.runAuto(seconds: call.getDouble("seconds") ?? 10)
            call.resolve(["started": true])
        }
    }

    @objc func spikeRun(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard !self.spikeBusy else { return call.reject("spike busy") }
            let mode = DepthSpike.Mode(rawValue: call.getString("mode") ?? "depth") ?? .depth
            _ = self.spike.probeSupport()
            self.spikeBusy = true
            self.spikeProgress = mode.rawValue
            self.spike.onFinished = { [weak self] in
                DispatchQueue.main.async {
                    guard let self else { return }
                    self.spike.stop()
                    self.spikeProgress = "done"
                    self.spikeBusy = false
                    self.emitReport(final: true)
                }
            }
            self.spike.run(mode: mode, seconds: call.getDouble("seconds") ?? 10)
            call.resolve(["started": true])
        }
    }

    @objc func getReport(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let data = try? JSONSerialization.data(withJSONObject: self.reportPayload(), options: [.sortedKeys]) {
                print("[spike] getReport args=\(ProcessInfo.processInfo.arguments)"); fflush(stdout)
                call.resolve(["json": String(data: data, encoding: .utf8) ?? "{}", "progress": self.spikeProgress,
                              "autoRequested": ProcessInfo.processInfo.arguments.contains("--spike-auto")])
            } else { call.reject("serialize failed") }
        }
    }
}

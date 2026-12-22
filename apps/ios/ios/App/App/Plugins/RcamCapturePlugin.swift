import Capacitor
import CaptureCore
import Foundation
import UIKit

/// Bridge for capture control, status and the F5 remote-control messages. Frame data never crosses the Capacitor
/// bridge: frames go ARKit -> CaptureSession -> StreamServer (TCP) directly.
/// Remote control (`RemoteLink`): `remoteSurface` / `remoteValues` from the Mac become the WebView event `remote`, every
/// message from the Mac fires `rx` (stale check), `sendRemote({message})` sends `remoteOpen` / `remoteInput`.
/// Connect / disconnect reach the WebView through the `status` event (`connection`).
///
/// Capture can be started/stopped from the UI or by the connected Mac (`start` / `stop` messages).
/// The listener runs while the app is active; resigning active (before the background transition) suspends the preview,
/// stops capture and closes the listener and connection.
///
/// Capture started by the Mac stops (after a short grace) when the Mac goes away; capture started from the phone UI
/// keeps running (`ClientLossPolicy`).
@objc(RcamCapturePlugin)
public class RcamCapturePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RcamCapturePlugin"
    public let jsName = "RcamCapture"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPreview", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setWifiEnabled", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sendRemote", returnType: CAPPluginReturnPromise),
    ]

    /// Native preview layer behind the web view (set by RcamBridgeViewController before registration).
    var preview: PreviewView?

    /// Main-thread entry point for the interface orientation (read by the capture pipeline via a snapshot).
    let orientation = OrientationSnapshot()

    /// Owns all capture + network state.
    private let queue = DispatchQueue(label: "dev.renderriff.capture.pipeline", qos: .userInitiated)
    private lazy var capture = CaptureSession(queue: queue, orientation: orientation)
    private lazy var server = StreamServer(queue: queue, settings: LinkSettingsStore.load(UserDefaults.standard))
    private var controller = StreamController()
    private var loss = ClientLossPolicy()
    /// F5 remote control routing (WebView <-> link). On `queue`.
    private var remote = RemoteLink()
    private var statusTimer: DispatchSourceTimer?
    private var ticks = 0
    private var observers: [NSObjectProtocol] = []

    override public func load() {
        queue.async { self.setUp() }
        let nc = NotificationCenter.default
        // willResignActive (not didEnterBackground): Metal work must stop BEFORE the app leaves the foreground, and
        // `suspend` flips its flag synchronously on this (main) thread.
        observers.append(nc.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: nil) { [weak self] _ in
            self?.preview?.suspend()
            self?.queue.async { self?.enterBackground() }
        })
        observers.append(nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { [weak self] _ in
            self?.preview?.resume()
            self?.queue.async { self?.server.startListening() }
        })
    }

    // MARK: pipeline (on `queue`)

    private func setUp() {
        capture.wantsFrames = { [weak self] in self?.server.clientReady ?? false }
        capture.onFrame = { [weak self] bytes in self?.server.sendFrame(bytes) }
        capture.onPreviewFrame = { [weak self] frame in self?.preview?.submit(frame) }
        capture.onInterruptionChange = { [weak self] in
            self?.preview?.clear()
            self?.server.discardPendingFrames()
            self?.emitStatus()
        }
        capture.onError = { [weak self] _ in
            self?.preview?.clear()
            self?.server.discardPendingFrames()
            self?.setIdleTimer(disabled: false)
            self?.emitStatus()
        }
        server.onControl = { [weak self] m, receivedAt in self?.handle(m, receivedAt: receivedAt) }
        server.onConnectionChange = { [weak self] connected in
            guard let self else { return }
            // Client changed: nothing encoded or queued for the previous one may reach the next.
            self.capture.invalidateInFlight()
            self.server.discardPendingFrames()
            if connected {
                self.loss.clientConnected()
                self.server.sendControl(.status(self.streamStatus))
                for m in self.remote.onConnect() { self.server.sendControl(m) }
            } else {
                self.loss.clientLost(now: Self.now())
            }
            self.emitStatus()
        }
        server.startListening()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 0.5, repeating: 0.5)
        timer.setEventHandler { [weak self] in self?.tick() }
        timer.resume()
        statusTimer = timer
    }

    private func handle(_ m: ControlMessage, receivedAt: Double) {
        notifyListeners(RemoteLink.rxEventName, data: [:])
        if let event = RemoteLink.webEvent(for: m) {
            notifyListeners(RemoteLink.messageEventName, data: event)
            return
        }
        for action in controller.handle(m, receivedAtMs: receivedAt, nowMs: { FrameMetaBuilder.unixMs() }) {
            switch action {
            case .send(let reply): server.sendControl(reply)
            case .startCapture: startCapture(by: .client)
            case .stopCapture: stopCapture()
            case .applySettings(let s):
                capture.apply(s)
                server.discardPendingFrames()
            }
        }
        switch m {
        case .start, .stop, .config: server.sendControl(.status(streamStatus))
        default: break
        }
    }

    private func startCapture(by who: CaptureOwner) {
        capture.start()
        if capture.running {
            loss.captureStarted(by: who)
            setIdleTimer(disabled: true)
        }
        emitStatus()
    }

    private func stopCapture() {
        capture.stop()
        loss.captureStopped()
        preview?.clear()
        server.discardPendingFrames()
        setIdleTimer(disabled: false)
        emitStatus()
    }

    private func enterBackground() {
        stopCapture()
        server.stopListening()
    }

    private func tick() {
        ticks += 1
        server.dropIfSilent()
        if capture.running, loss.shouldStopCapture(now: Self.now()) { stopCapture() }
        // Status to the Mac once per second, to the UI twice per second.
        if ticks % 2 == 0, server.clientReady { server.sendControl(.status(streamStatus)) }
        emitStatus()
    }

    private static func now() -> Double { ProcessInfo.processInfo.systemUptime }

    private func setIdleTimer(disabled: Bool) {
        DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = disabled }
    }

    private var framesDropped: Int { server.framesDropped + capture.framesDroppedEncoder }

    private var streamStatus: StreamStatus {
        StreamStatus(
            state: capture.lastError != nil ? "error" : (capture.running ? (capture.interrupted ? "interrupted" : "streaming") : "idle"),
            fps: (capture.sentFps.fps * 100).rounded() / 100,
            framesSent: server.framesSent,
            framesDropped: framesDropped,
            personMaskSupported: capture.personMask == .active,
            thermalState: Self.thermal(ProcessInfo.processInfo.thermalState),
            link: server.link)
    }

    /// UI snapshot. Mirrors `CaptureStatus` in src/rcam-capture.ts.
    private var statusPayload: [String: Any] {
        let s = capture.settings
        var p: [String: Any] = [
            "capturing": capture.running,
            "interrupted": capture.interrupted,
            "rejectedConnections": server.rejectedConnections,
            "connection": server.clientReady ? "connected" : server.listenerState.rawValue,
            "port": Int(StreamPort.tcp),
            "fps": (capture.sentFps.fps * 10).rounded() / 10,
            "sourceFps": (capture.sourceFps.fps * 10).rounded() / 10,
            "framesSent": server.framesSent,
            "framesDropped": framesDropped,
            "framesWithoutDepth": capture.framesWithoutDepth,
            "queueDepth": server.queueDepth,
            "tracking": capture.tracking,
            "depthAvailable": capture.depthAvailable,
            "personMask": capture.personMask.rawValue,
            "rgb": "\(s.rgbWidth)x\(s.rgbHeight) q\(s.jpegQuality)",
            "targetFps": s.fps,
            "sessionId": capture.metaBuilder.sessionId,
            "thermal": Self.thermal(ProcessInfo.processInfo.thermalState),
        ]
        let pv = preview?.currentSettings ?? PreviewSettings.defaults
        p["preview"] = [
            "mode": pv.mode.rawValue, "near": Double(pv.near), "far": Double(pv.far), "maskAlpha": Double(pv.maskAlpha),
        ] as [String: Any]
        if let v = server.peer { p["peer"] = v }
        if let v = server.link { p["link"] = v }
        if let v = capture.trackingReason { p["trackingReason"] = v }
        if let v = capture.lastError ?? server.listenerError { p["error"] = v }
        p["wifiEnabled"] = server.wifiEnabled
        p["listeners"] = server.activeLinks
        if server.wifiEnabled, let v = wifiIPv4Address() { p["address"] = v }
        return p
    }

    private func emitStatus() {
        notifyListeners("status", data: statusPayload)
    }

    private static func thermal(_ s: ProcessInfo.ThermalState) -> String {
        switch s {
        case .nominal: "nominal"
        case .fair: "fair"
        case .serious: "serious"
        case .critical: "critical"
        @unknown default: "nominal"
        }
    }

    // MARK: bridge methods

    @objc func start(_ call: CAPPluginCall) {
        queue.async {
            self.startCapture(by: .ui)
            call.resolve(self.statusPayload)
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        queue.async {
            self.stopCapture()
            call.resolve(self.statusPayload)
        }
    }

    /// `setPreview({mode?, near?, far?, maskAlpha?})`: partial update, values clamped. Unknown mode rejects.
    @objc func setPreview(_ call: CAPPluginCall) {
        guard let preview else {
            call.reject("preview unavailable")
            return
        }
        guard
            let next = preview.currentSettings.applying(
                mode: call.getString("mode"), near: call.getDouble("near"), far: call.getDouble("far"),
                maskAlpha: call.getDouble("maskAlpha"))
        else {
            call.reject("unknown preview mode (rgb | depth | mask | confidence | off)")
            return
        }
        preview.apply(next)
        queue.async {
            self.emitStatus()
            call.resolve(self.statusPayload)
        }
    }

    /// `setWifiEnabled({enabled})`: persistent "Wi-Fi (insecure)" switch (decision 0006). Off (default) = loopback-only
    /// listener, no Bonjour; on = all interfaces + Bonjour.
    @objc func setWifiEnabled(_ call: CAPPluginCall) {
        guard let enabled = call.getBool("enabled") else {
            call.reject("enabled (boolean) is required")
            return
        }
        queue.async {
            LinkSettingsStore.save(LinkSettings(wifiEnabled: enabled), to: UserDefaults.standard)
            self.server.setWifiEnabled(enabled)
            self.emitStatus()
            call.resolve(self.statusPayload)
        }
    }

    /// `sendRemote({message})`: one `remoteOpen` / `remoteInput` (TS `RemoteOpenMessage` / `RemoteInputMessage`, with
    /// `kind`) to the Mac. Resolves `{sent}`: false while no client is connected (the message is dropped; the open
    /// state is still remembered and re-sent on the next connection). Rejects a refused or malformed message.
    @objc func sendRemote(_ call: CAPPluginCall) {
        guard let object = call.getObject("message") else {
            call.reject("message (object) is required")
            return
        }
        let message: [String: Any] = object
        queue.async {
            do {
                let m = try self.remote.outgoing(message)
                call.resolve(["sent": self.server.clientReady && self.server.sendControl(m)])
            } catch {
                call.reject("\(error)")
            }
        }
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        queue.async { call.resolve(self.statusPayload) }
    }
}

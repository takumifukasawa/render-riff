import Capacitor

/// App-local plugins are not auto-discovered by Capacitor; register them here.
class RcamBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(RcamCapturePlugin())
    }
}

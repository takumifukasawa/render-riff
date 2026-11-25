import Capacitor

/// App-local plugins are not auto-discovered by Capacitor; register them here.
class RcamBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        spikeLog("[spike] capacitorDidLoad")
        let plugin = RcamCapturePlugin()
        bridge?.registerPluginInstance(plugin)
        plugin.autoStartIfRequested()
    }
}

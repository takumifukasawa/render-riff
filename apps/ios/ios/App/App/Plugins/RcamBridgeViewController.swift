import Capacitor
import CaptureCore
import UIKit

/// App-local plugins are not auto-discovered by Capacitor; register them here.
///
/// Layering: Capacitor's `loadView` sets `view = webView`. In `capacitorDidLoad` (still inside loadView, webView not yet
/// in a hierarchy) the root view is replaced by a black container holding the native Metal `PreviewView` at the back and
/// the now-transparent WKWebView on top. The web UI stays interactive; the preview ignores touches.
class RcamBridgeViewController: CAPBridgeViewController {
    private(set) var previewView: PreviewView?
    private var capturePlugin: RcamCapturePlugin?

    override func capacitorDidLoad() {
        let preview = PreviewView()
        previewView = preview
        let plugin = RcamCapturePlugin()
        plugin.preview = preview
        capturePlugin = plugin
        bridge?.registerPluginInstance(plugin)

        guard let webView else { return }
        let container = UIView()
        container.backgroundColor = .black
        for v in [preview, webView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(v)
            NSLayoutConstraint.activate([
                v.leadingAnchor.constraint(equalTo: container.leadingAnchor),
                v.trailingAnchor.constraint(equalTo: container.trailingAnchor),
                v.topAnchor.constraint(equalTo: container.topAnchor),
                v.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            ])
        }
        // Transparent web view so the preview shows through (the web CSS background is transparent too).
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.isOpaque = false
        webView.scrollView.backgroundColor = .clear
        view = container
    }

    // MARK: interface orientation (main thread only)

    /// Pushes `windowScene.interfaceOrientation` into the snapshot the capture pipeline reads. Cheap and
    /// change-detected, so calling it on every layout pass is fine.
    private func publishOrientation() {
        let raw = view.window?.windowScene?.interfaceOrientation.rawValue ?? 0
        capturePlugin?.orientation.update(InterfaceOrientation(uiKitRawValue: raw))
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        publishOrientation()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        publishOrientation()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in self?.publishOrientation() }
    }
}

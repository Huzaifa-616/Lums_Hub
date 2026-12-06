import UIKit
import Capacitor

/// Custom Capacitor bridge controller so the app-local `WebSession` Swift plugin is
/// registered on iPhone & iPad (Capacitor only auto-registers npm plugins).
class BridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(WebSessionPlugin())
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // Match the app background behind the web content (no white flash on launch / rotation)
        view.backgroundColor = UIColor.systemBackground
        webView?.isOpaque = false
        webView?.backgroundColor = UIColor.clear
        webView?.scrollView.backgroundColor = UIColor.clear
        // Native iOS feel: no rubber-band bounce on the root shell (inner lists still scroll)
        webView?.scrollView.bounces = false
        webView?.scrollView.contentInsetAdjustmentBehavior = .never
        webView?.allowsBackForwardNavigationGestures = false
    }
}

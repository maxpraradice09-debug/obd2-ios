import UIKit
import WebKit

/// The whole app is one screen: the app page (the same one the Android app shows) and the bridge to the phone.
final class WebViewController: UIViewController, WKNavigationDelegate {
    private(set) var web: WKWebView!
    var current: (id: Int, link: AdapterLink)?
    var searchRun = 0
    private var darkBars = false
    private var immersive = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(PageHandler(), forURLScheme: PageHandler.scheme)
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.userContentController.add(self, name: "obd")
        configuration.userContentController.addUserScript(
            WKUserScript(source: startScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true))

        web = WKWebView(frame: view.bounds, configuration: configuration)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.contentInsetAdjustmentBehavior = .never   // the page keeps clear of the notch itself
        web.scrollView.bounces = false
        web.navigationDelegate = self
        view.addSubview(web)

        watchAccessories()
        web.load(URLRequest(url: PageHandler.home))
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { darkBars ? .lightContent : .darkContent }
    override var prefersStatusBarHidden: Bool { immersive }
    override var prefersHomeIndicatorAutoHidden: Bool { immersive }

    func setBars(dark: Bool) {
        darkBars = dark
        view.backgroundColor = dark ? UIColor(red: 27 / 255, green: 29 / 255, blue: 33 / 255, alpha: 1) : .white
        setNeedsStatusBarAppearanceUpdate()
    }

    func setImmersive(_ on: Bool) {
        immersive = on
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
    }

    // Nothing but the app's own page is ever shown here; web links open in Safari.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = navigationAction.request.url else { return .cancel }
        if url.scheme == PageHandler.scheme { return .allow }
        if url.scheme == "https" || url.scheme == "http" { _ = await UIApplication.shared.open(url) }
        return .cancel
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        web.scrollView.pinchGestureRecognizer?.isEnabled = false
        #if targetEnvironment(simulator)
        runSelfTest()
        #endif
    }
}

/// Serves the app page from inside the app under an address of its own, so that its settings are kept.
final class PageHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "obd"
    static let home = URL(string: "obd://app/index.html")!

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let file = Bundle.main.url(forResource: "index", withExtension: "html"),
              let page = try? Data(contentsOf: file),
              let response = HTTPURLResponse(url: task.request.url ?? PageHandler.home, statusCode: 200,
                                             httpVersion: "HTTP/1.1",
                                             headerFields: ["Content-Type": "text/html; charset=utf-8",
                                                            "Content-Length": String(page.count)])
        else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        task.didReceive(response)
        task.didReceive(page)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

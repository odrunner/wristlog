import SwiftUI
import WebKit
import UIKit
import StoreKit

struct WebView: UIViewRepresentable {
    let url: URL
    @Binding var isLoading: Bool
    @Binding var hasError: Bool
    var onReload: ((WKWebView) -> Void)?
    /// Fires after EVERY completed load, not just the first. `isLoading` only ever
    /// moves true → false (nothing sets it back on a navigation start), so an
    /// `onChange(of: isLoading)` observer fires exactly once per launch and misses
    /// every reload. Pending hand-offs (shared image, quick action, push route)
    /// hang off this instead.
    var onPageLoaded: (() -> Void)?

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.websiteDataStore = WKWebsiteDataStore.default()

        // JS → Native bridge for auth state changes + timegrapher + app actions + haptics
        let contentController = config.userContentController
        contentController.add(context.coordinator, name: "auth")
        contentController.add(context.coordinator, name: "timegrapher")
        contentController.add(context.coordinator, name: "appAction")
        contentController.add(context.coordinator, name: "haptic")
        contentController.add(context.coordinator, name: "magnet")

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.bounces = true

        // Pull-to-refresh
        let refreshControl = UIRefreshControl()
        refreshControl.addTarget(
            context.coordinator,
            action: #selector(Coordinator.handleRefresh(_:)),
            for: .valueChanged
        )
        webView.scrollView.addSubview(refreshControl)
        context.coordinator.refreshControl = refreshControl
        context.coordinator.webView = webView
        context.coordinator.timegrapherBridge.attach(to: webView)
        context.coordinator.magnetBridge.attach(to: webView)

        // Expose webView to parent for reload from offline screen
        DispatchQueue.main.async {
            self.onReload?(webView)
        }

        // Load the page once
        webView.load(URLRequest(url: url))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        // Intentionally empty — do NOT reload on SwiftUI re-render
    }

    // MARK: - Coordinator

    class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        let parent: WebView
        weak var webView: WKWebView?
        var refreshControl: UIRefreshControl?
        private let oauthManager = OAuthManager.shared
        let timegrapherBridge = TimegrapherBridge()
        let magnetBridge = MagnetBridge()

        init(parent: WebView) {
            self.parent = parent
        }

        // MARK: Pull-to-refresh

        @objc func handleRefresh(_ sender: UIRefreshControl) {
            webView?.reload()
        }

        // MARK: Navigation delegate

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }

            let host = url.host ?? ""

            // Intercept Supabase OAuth — hand off to ASWebAuthenticationSession
            if host == "api.wrotate.com" && url.path.contains("/auth/v1/authorize") {
                decisionHandler(.cancel)
                handleOAuth(url: url)
                return
            }

            // Allow wrotate.com and its API
            let allowed = ["wrotate.com", "www.wrotate.com", "api.wrotate.com"]
            if allowed.contains(host) {
                decisionHandler(.allow)
                return
            }

            // Allow Google OAuth intermediate pages (account chooser, consent).
            // Dot-anchored: a bare suffix match also allowed look-alike domains.
            if host == "google.com" || host.hasSuffix(".google.com")
                || host == "googleapis.com" || host.hasSuffix(".googleapis.com") {
                decisionHandler(.allow)
                return
            }

            // Everything else → open in Safari
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
        }

        /// Bundle version if it is a plain dotted number (e.g. "2.7"), else the fallback.
        /// Anything else (nil, "", "2.7 beta") would break every iosAtLeast() gate in JS.
        static func injectedAppVersion(bundle: String?, fallback: String) -> String {
            guard let v = bundle, v.range(of: #"^\d+(\.\d+)+$"#, options: .regularExpression) != nil else {
                return fallback
            }
            return v
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            parent.isLoading = false
            parent.hasError = false
            refreshControl?.endRefreshing()
            ShellTheme.capture(from: webView) // so the next launch's loading screen matches

            // Inject JS bridge for auth state → native push registration.
            // The version comes from the bundle (MARKETING_VERSION) so an Xcode-only bump
            // can no longer ship a stale string (2.4 build 1 did). The literal below is a
            // FALLBACK only, used if the bundle value is missing or not "N.N" shaped —
            // still bump it with MARKETING_VERSION so the fallback is never behind.
            // 2.1+ gates the Pro V2 beta toggle; 2.3+ BE display; 2.6+ push routing.
            let fallbackAppVersion = "2.13"
            let appVersion = Self.injectedAppVersion(
                bundle: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String,
                fallback: fallbackAppVersion)
            let js = """
            (function() {
                if (window._wrotateNativeBridgeInstalled) return;
                window._wrotateNativeBridgeInstalled = true;
                window._wrotateNativeTimegrapher = true;
                window._iosAppVersion = '\(appVersion)';
                window._nativePlatform = 'ios';
                window._nativeAppVersion = '\(appVersion)';

                // Wait for Supabase client to be ready
                var checkInterval = setInterval(function() {
                    if (typeof db !== 'undefined' && db.auth) {
                        clearInterval(checkInterval);
                        db.auth.onAuthStateChange(function(event, session) {
                            if (event === 'SIGNED_IN' && session && session.user) {
                                window.webkit.messageHandlers.auth.postMessage({
                                    event: 'SIGNED_IN',
                                    userId: session.user.id,
                                    accessToken: session.access_token
                                });
                            } else if (event === 'SIGNED_OUT') {
                                window.webkit.messageHandlers.auth.postMessage({
                                    event: 'SIGNED_OUT'
                                });
                            } else if (event === 'TOKEN_REFRESHED' && session) {
                                // Keeps native's copy current so sign-out can delete
                                // this device's push token as the user (RLS).
                                window.webkit.messageHandlers.auth.postMessage({
                                    event: 'TOKEN_REFRESHED',
                                    accessToken: session.access_token
                                });
                            }
                        });
                        // Check current session
                        db.auth.getSession().then(function(result) {
                            if (result.data.session && result.data.session.user) {
                                window.webkit.messageHandlers.auth.postMessage({
                                    event: 'SIGNED_IN',
                                    userId: result.data.session.user.id,
                                    accessToken: result.data.session.access_token
                                });
                            }
                        });
                    }
                }, 500);
            })();
            """
            webView.evaluateJavaScript(js, completionHandler: nil)

            // After the bridge, so anything handed over lands on a page that already
            // knows it is running natively (_iosAppVersion gates several flows).
            parent.onPageLoaded?()

            // Report the current OS push-notification status so the web primer only
            // shows when it's still notDetermined, and the settings row reflects reality.
            UNUserNotificationCenter.current().getNotificationSettings { settings in
                DispatchQueue.main.async {
                    self.reportPushStatus(PushManager.statusString(settings.authorizationStatus), to: webView)
                }
            }
        }

        // Push the OS push-auth status into the web layer.
        func reportPushStatus(_ status: String, to webView: WKWebView?) {
            let js = "window._pushAuthStatus='\(status)';if(window.onPushAuthStatus){window.onPushAuthStatus('\(status)');}"
            (webView ?? self.webView)?.evaluateJavaScript(js, completionHandler: nil)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            refreshControl?.endRefreshing()
            let nsError = error as NSError
            // Ignore cancelled navigations (e.g. OAuth interception)
            if nsError.code == NSURLErrorCancelled { return }
            parent.hasError = true
            parent.isLoading = false
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            refreshControl?.endRefreshing()
            let nsError = error as NSError
            if nsError.code == NSURLErrorCancelled { return }
            parent.hasError = true
            parent.isLoading = false
        }

        // MARK: UI delegate — handle target="_blank" links

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            // Open target="_blank" links in the same webview
            if navigationAction.targetFrame == nil {
                webView.load(navigationAction.request)
            }
            return nil
        }

        // Camera permission for the page (the wear test's live camera). Without this WebKit
        // shows its own question on top of the system one, and asks again after every page
        // load. The system's question (NSCameraUsageDescription) still comes once, and a
        // refusal in Settings still holds: `.grant` cannot override it.
        func webView(
            _ webView: WKWebView,
            requestMediaCapturePermissionFor origin: WKSecurityOrigin,
            initiatedByFrame frame: WKFrameInfo,
            type: WKMediaCaptureType,
            decisionHandler: @escaping (WKPermissionDecision) -> Void
        ) {
            let ours = origin.protocol == "https" && ["wrotate.com", "www.wrotate.com"].contains(origin.host)
            decisionHandler(ours && frame.isMainFrame && type == .camera ? .grant : .prompt)
        }

        // MARK: OAuth (PKCE — weekly security audit F1, mirrors Android 369f0fe1)

        /// Rewrite `redirect_to` to our custom scheme AND attach the code challenge, so GoTrue
        /// returns a one-time `?code=` instead of tokens in the fragment. The custom-scheme
        /// callback is claimable by any app on the device; a code without the in-process
        /// verifier is useless to an interceptor.
        static func pkceAuthorizeURL(_ url: URL, challenge: String) -> URL? {
            guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
            var queryItems = (components.queryItems ?? []).map { item in
                item.name == "redirect_to"
                    ? URLQueryItem(name: "redirect_to", value: "wrotate://auth-callback")
                    : item
            }
            queryItems.append(URLQueryItem(name: "code_challenge", value: challenge))
            queryItems.append(URLQueryItem(name: "code_challenge_method", value: "s256"))
            components.queryItems = queryItems
            return components.url
        }

        /// Pull the PKCE auth code from the callback URL's query; nil if absent or unsafe.
        /// GoTrue auth codes are UUIDs; anything outside this charset is a forgery attempt.
        static func parseAuthCode(_ url: URL) -> String? {
            guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  let code = components.queryItems?.first(where: { $0.name == "code" })?.value,
                  code.range(of: "^[A-Za-z0-9-]+$", options: .regularExpression) != nil
            else { return nil }
            return code
        }

        /// JS that hands the session to the page. Supabase tokens are base64url/JWT (letters,
        /// digits, '.', '_', '-'); anything else is an injection attempt — return nil rather
        /// than interpolate it into the setSession JS literal.
        static func sessionInjectionJS(accessToken: String, refreshToken: String) -> String? {
            let safe = "^[A-Za-z0-9._-]+$"
            guard accessToken.range(of: safe, options: .regularExpression) != nil,
                  refreshToken.range(of: safe, options: .regularExpression) != nil
            else { return nil }
            return """
            (function() {
                if (typeof db !== 'undefined' && db.auth) {
                    db.auth.setSession({
                        access_token: '\(accessToken)',
                        refresh_token: '\(refreshToken)'
                    }).then(function(result) {
                        if (result.error) {
                            console.error('[WRotate] setSession error:', result.error.message);
                        } else {
                            console.log('[WRotate] Session set successfully');
                            window.location.reload();
                        }
                    });
                } else {
                    window.location.hash = 'access_token=\(accessToken)&refresh_token=\(refreshToken)';
                    window.location.reload();
                }
                return true;
            })();
            """
        }

        private func injectSession(_ js: String) {
            DispatchQueue.main.async { [weak self] in
                self?.webView?.evaluateJavaScript(js) { _, error in
                    if let error = error {
                        print("[WRotate] OAuth JS error: \(error.localizedDescription)")
                    }
                }
            }
        }

        private func handleOAuth(url: URL) {
            // One verifier per flow, captured by the completion below — it never leaves the
            // process, and ASWebAuthenticationSession only fires for a flow this app started.
            let verifier = Pkce.generateVerifier()
            guard let authorizeURL = Self.pkceAuthorizeURL(url, challenge: Pkce.challenge(verifier)) else { return }

            oauthManager.startOAuthFlow(authURL: authorizeURL) { [weak self] callbackURL in
                guard let self = self, let callbackURL = callbackURL else {
                    print("[WRotate] OAuth: no callback URL received")
                    return
                }

                if let code = Self.parseAuthCode(callbackURL) {
                    // URLSession calls back off the main thread; injectSession hops back.
                    TokenExchange.exchange(code: code, verifier: verifier) { tokens in
                        guard let tokens = tokens,
                              let js = Self.sessionInjectionJS(accessToken: tokens.accessToken,
                                                               refreshToken: tokens.refreshToken) else {
                            print("[WRotate] OAuth: code exchange failed")
                            return
                        }
                        print("[WRotate] OAuth: injecting session via JS (pkce)")
                        self.injectSession(js)
                    }
                    return
                }

                // Transitional safety net: implicit-flow tokens in the fragment (challenge
                // params dropped or an old server). Same charset guard as the PKCE path.
                let fragment = callbackURL.fragment ?? ""
                var params: [String: String] = [:]
                for pair in fragment.split(separator: "&") {
                    let kv = pair.split(separator: "=", maxSplits: 1)
                    if kv.count == 2 {
                        params[String(kv[0])] = String(kv[1])
                    }
                }
                guard let accessToken = params["access_token"],
                      let refreshToken = params["refresh_token"],
                      let js = Self.sessionInjectionJS(accessToken: accessToken, refreshToken: refreshToken) else {
                    print("[WRotate] OAuth: no code and no usable tokens in callback")
                    return
                }
                print("[WRotate] OAuth: injecting session via JS (fragment fallback)")
                self.injectSession(js)
            }
        }

        // MARK: JS → Native message handler

        /// Origins allowed to use the JS → native bridge (main frame, https only).
        static let bridgeHosts: Set<String> = ["wrotate.com", "www.wrotate.com"]

        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage
        ) {
            // Only the wrotate.com page itself may drive native code. Handlers are
            // registered for every frame, so without this an iframe, or any page the
            // WebView navigated to (Google pages, api.wrotate.com documents), could
            // start the microphone or bind this device's push token to another
            // account (audit SEC-23-12).
            let origin = message.frameInfo.securityOrigin
            guard message.frameInfo.isMainFrame, origin.protocol == "https",
                  Self.bridgeHosts.contains(origin.host) else { return }

            // Route timegrapher messages to its bridge
            if message.name == "timegrapher" {
                if let body = message.body as? [String: Any] {
                    timegrapherBridge.handleMessage(body)
                }
                return
            }

            // Magnetism check (prototype): raw compass sensor to the page
            if message.name == "magnet" {
                if let body = message.body as? [String: Any] {
                    magnetBridge.handleMessage(body)
                }
                return
            }

            // Haptic feedback from JS
            if message.name == "haptic" {
                if let body = message.body as? [String: Any],
                   let type = body["type"] as? String {
                    switch type {
                    case "success":
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                    case "warning":
                        UINotificationFeedbackGenerator().notificationOccurred(.warning)
                    case "error":
                        UINotificationFeedbackGenerator().notificationOccurred(.error)
                    case "light":
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    case "medium":
                        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                    case "heavy":
                        UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
                    default:
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                    }
                }
                return
            }

            // App actions (review prompt, etc.)
            if message.name == "appAction" {
                if let body = message.body as? [String: Any],
                   let action = body["action"] as? String {
                    if action == "requestReview" {
                        DispatchQueue.main.async {
                            if let scene = UIApplication.shared.connectedScenes
                                .first(where: { $0.activationState == .foregroundActive }) as? UIWindowScene {
                                SKStoreReviewController.requestReview(in: scene)
                            }
                        }
                    } else if action == "requestPushPermission" {
                        // The one-shot FULL ask (sign-in only asks provisionally). JS fires
                        // this after the user acted on a quiet notification, or from the
                        // settings row's "Deliver prominently". Report the result back.
                        let wv = message.webView ?? self.webView
                        PushManager.shared.requestPermissionAndRegister(full: true) { status in
                            DispatchQueue.main.async { self.reportPushStatus(status, to: wv) }
                        }
                    } else if action == "openAppSettings" {
                        DispatchQueue.main.async {
                            // Land on WRotate's own Notifications pane where iOS allows it,
                            // not the Settings root — the only recovery path for "denied".
                            var str = UIApplication.openSettingsURLString
                            if #available(iOS 15.4, *) { str = UIApplication.openNotificationSettingsURLString }
                            if let url = URL(string: str) {
                                UIApplication.shared.open(url)
                            }
                        }
                    }
                }
                return
            }

            guard let body = message.body as? [String: Any],
                  let event = body["event"] as? String else { return }

            if event == "SIGNED_IN", let userId = body["userId"] as? String {
                let accessToken = body["accessToken"] as? String
                PushManager.shared.handleSignIn(userId: userId, accessToken: accessToken)
            } else if event == "TOKEN_REFRESHED", let token = body["accessToken"] as? String {
                PushManager.shared.updateAccessToken(token)
            } else if event == "SIGNED_OUT" {
                PushManager.shared.handleSignOut()
            } else if event == "BADGE_UPDATE" {
                let count = body["count"] as? Int ?? 0
                UNUserNotificationCenter.current().setBadgeCount(count)
            } else if event == "SESSION_REFRESH_DONE" {
                // The page finished (or skipped) the background token refresh.
                SessionRefresher.shared.finish()
            }
        }
    }
}

/// Renews the web session's login token when the app is BACKGROUNDED, so the next
/// launch finds a valid token instead of spending ~1 s refreshing it before any
/// request can leave (measured on every real open, 2026-09-18). Refreshing at
/// launch can't help — it takes longer than the page takes to load — so the work
/// moves to the way out.
///
/// The session lives in the WebView's localStorage, so the refresh itself is done
/// by the page (`_nativeRefreshSession()` in index.html, which only renews a token
/// older than an hour). Native's job is to keep the process alive long enough for
/// that request to finish: a UIKit background task, ended when the page posts
/// `SESSION_REFRESH_DONE`, when the timeout passes, or when iOS expires it.
final class SessionRefresher {
    static let shared = SessionRefresher()
    /// Upper bound on how long we hold the background task for one refresh.
    static let timeout: TimeInterval = 8

    private var task: UIBackgroundTaskIdentifier = .invalid
    private var generation = 0

    private init() {}

    func refreshOnBackground(webView: WKWebView?) {
        guard let webView = webView, task == .invalid else { return }
        task = UIApplication.shared.beginBackgroundTask(withName: "session-refresh") { [weak self] in
            self?.finish()
        }
        guard task != .invalid else { return }
        generation += 1
        let mine = generation

        // An older page (or the sign-in screen) has no such function → end at once.
        let js = "typeof _nativeRefreshSession === 'function' ? (_nativeRefreshSession(), true) : false"
        webView.evaluateJavaScript(js) { [weak self] result, _ in
            if (result as? Bool) != true { self?.finish() }
        }
        // Never hold the task past the timeout — and never let a stale timer end
        // a LATER refresh's task (generation check).
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.timeout) { [weak self] in
            guard let self = self, self.generation == mine else { return }
            self.finish()
        }
    }

    func finish() {
        guard task != .invalid else { return }
        let ended = task
        task = .invalid
        UIApplication.shared.endBackgroundTask(ended)
    }
}

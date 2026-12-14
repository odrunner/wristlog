package com.wrotate.app

import android.Manifest
import android.app.NotificationManager
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.MediaStore
import android.util.Log
import android.view.WindowManager
import android.webkit.ValueCallback
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.play.agesignals.AgeSignalsAccessRequest
import com.google.android.play.agesignals.AgeSignalsAccessResult
import com.google.android.play.agesignals.AgeSignalsManager
import com.google.android.play.agesignals.AgeSignalsManagerFactory
import com.google.android.play.agesignals.AgeSignalsRequest
import com.google.android.play.agesignals.AgeSignalsResult
import com.google.android.play.agesignals.ApplicableAgeFeaturesRequest
import com.google.android.play.agesignals.ApplicableAgeFeaturesResult
import com.google.android.play.agesignals.model.AgeSignalsStatus
import com.google.android.play.agesignals.model.ApplicableAgeFeature
import com.google.android.play.agesignals.testing.FakeAgeSignalsManager
import com.wrotate.engine.TimegrapherCore
import org.json.JSONObject
import java.io.File

/**
 * The WRotate Android shell: one Activity hosting a WebView that loads live wrotate.com, mirroring
 * the iOS WKWebView. It injects the native bridge shim (see [buildBridgeScript]) at every wrotate.com
 * page start so the page's existing measurement/haptic/auth JS runs unchanged, and returns native
 * results via [callJs]. The bridge is gated to the wrotate.com origin; everything else opens
 * externally, so no third-party page can reach the native interface (mirrors the iOS host policy).
 */
class ShellActivity : ComponentActivity() {

    private lateinit var webView: WebView
    private var pausedAtMs = 0L
    private val idleReloadMs = 30 * 60 * 1000L

    private lateinit var measurement: MeasurementController
    private lateinit var authHandler: AuthHandler
    private var pendingStartJson: String? = null

    // The committed main-frame host; the bridge acts only while this is wrotate.com.
    @Volatile private var currentHost: String? = null
    // Hold-until-loaded for the OAuth session injection (cold-start return lands before the page).
    @Volatile private var pageLoaded = false
    private var pendingInjectJs: String? = null

    // WebView file chooser (add-watch-photo / avatar / share-to-feed file inputs).
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var captureCandidates: List<Pair<Uri, File>> = emptyList()
    private val fileChooser =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val cb = filePathCallback; filePathCallback = null
            if (cb == null) return@registerForActivityResult
            val uris: Array<Uri>? = when {
                result.resultCode != RESULT_OK -> null
                result.data?.data != null || result.data?.clipData != null ->
                    WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
                // Camera wrote into one of our pre-created temp files; data comes back null.
                else -> pickWrittenCapture(captureCandidates.map { it.first to it.second.length() })
                    ?.let { arrayOf(it) }
            }
            captureCandidates = emptyList()
            cb.onReceiveValue(uris)
        }
    private val micPermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val json = pendingStartJson; pendingStartJson = null
            if (granted && json != null) safeHandle(json)
            else if (!granted) callJs(BridgeMessages.error("Microphone permission denied. Allow it in Settings to measure."))
        }
    // The camera permission is asked for two things: the page's live camera (the wear
    // test) and a photo request that offers the camera. Since the manifest declares
    // CAMERA, Android refuses to open a camera app for us until it is granted.
    private var pendingCameraRequest: PermissionRequest? = null
    private var pendingChooserParams: WebChromeClient.FileChooserParams? = null
    private val cameraPermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val req = pendingCameraRequest; pendingCameraRequest = null
            if (req != null) {
                if (granted) req.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) else req.deny()
            }
            val params = pendingChooserParams; pendingChooserParams = null
            if (params != null) openPhotoChooser(params, cameraAllowed = granted)
        }
    private val notifPermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            getSharedPreferences("push", MODE_PRIVATE).edit().putBoolean("asked", true).apply()
            reportPushStatus()
            if (granted) PushRegistrar.register(this)
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Let the page draw under the display cutout so its viewport-fit=cover + env(safe-area-inset-*)
        // top handling (index.html header) works like iOS, instead of us double-insetting the top.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }

        // Debug builds only: lets chrome://inspect attach to the WebView for diagnosis.
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)

        // The window and the WebView behind the page, in the member's remembered theme, so the
        // wait for the first paint is the page background rather than white.
        val shellBg = palette.getColor(R.color.wr_bg)
        window.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(shellBg))

        webView = WebView(this).apply {
            setBackgroundColor(shellBg)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            // Honor the page's <meta viewport width=device-width> like Chrome does; without these
            // the layout viewport is wrong and the vh-sized modals/sheets collapse (found on device).
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            addJavascriptInterface(AndroidBridge(), "AndroidBridge")
            webViewClient = object : WebViewClient() {
                override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                    super.onPageStarted(view, url, favicon)
                    runOnUiThread { errorOverlay.visibility = android.view.View.GONE }
                    pageLoaded = false
                    currentHost = url?.let { Uri.parse(it).host }
                    // Install the bridge shim only on our own origin.
                    if (HostPolicy.isAppHost(currentHost)) {
                        view.evaluateJavascript(
                            buildBridgeScript(BuildConfig.NATIVE_CAPABILITY_VERSION, BuildConfig.VERSION_NAME),
                            null,
                        )
                    }
                }
                override fun onPageFinished(view: WebView, url: String?) {
                    super.onPageFinished(view, url)
                    pageLoaded = true
                    captureTheme()
                    pendingInjectJs?.let { view.evaluateJavascript(it, null); pendingInjectJs = null }
                    drainPending()
                }
                override fun onReceivedError(
                    view: WebView,
                    request: WebResourceRequest,
                    error: android.webkit.WebResourceError,
                ) {
                    super.onReceivedError(view, request, error)
                    if (LoadErrorPolicy.showOverlay(request.isForMainFrame)) {
                        runOnUiThread { errorOverlay.visibility = android.view.View.VISIBLE }
                    }
                }
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val u = request.url
                    // Google blocks OAuth inside a WebView: hand the Supabase authorize URL to a
                    // Chrome Custom Tab (mirror iOS decidePolicyFor + handleOAuth).
                    if (u.host == "api.wrotate.com" && (u.path ?: "").contains("/auth/v1/authorize")) {
                        authHandler.startOAuth(u.toString())
                        return true
                    }
                    // Keep our own origin in the WebView; send everything else to the browser so no
                    // third-party page can host the native bridge (mirrors the iOS allow-list).
                    if (HostPolicy.staysInWebView(u.host)) return false
                    if (request.isForMainFrame) {
                        try { startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (e: Exception) { }
                    }
                    return true
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    view: WebView,
                    callback: ValueCallback<Array<Uri>>,
                    params: FileChooserParams,
                ): Boolean {
                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = callback
                    return launchPhotoChooser(params)
                }

                // The page's live camera (the wear test). Only the app's own page, only the
                // camera; a refusal makes the page fall back to the phone's camera app.
                override fun onPermissionRequest(request: PermissionRequest) {
                    runOnUiThread {
                        if (!shouldGrantCamera(request.origin?.host, request.resources)) { request.deny(); return@runOnUiThread }
                        if (hasCameraPermission()) { request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE)); return@runOnUiThread }
                        pendingCameraRequest?.deny()
                        pendingCameraRequest = request
                        cameraPermission.launch(Manifest.permission.CAMERA)
                    }
                }

                override fun onPermissionRequestCanceled(request: PermissionRequest) {
                    if (pendingCameraRequest === request) pendingCameraRequest = null
                }
            }
        }

        // Wrap the WebView in a plain FrameLayout and pad THAT for the system bars / keyboard
        // (targetSdk 35 is edge-to-edge by default, so without this the nav sits under the status
        // bar and gesture bar). FrameLayout is not a nested-scrolling parent, so — unlike
        // SwipeRefreshLayout — it keeps the WebView's height constrained and `100vh` correct.
        val root = android.widget.FrameLayout(this).apply { addView(webView) }
        errorOverlay = buildErrorOverlay()
        root.addView(errorOverlay)
        ageBlockOverlay = buildAgeBlockOverlay()
        root.addView(ageBlockOverlay)
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            // Top is handled by the page itself (env(safe-area-inset-top)); we only inset the sides,
            // the bottom nav bar, and the keyboard.
            v.setPadding(bars.left, 0, bars.right, maxOf(bars.bottom, ime.bottom))
            insets
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        })

        measurement = buildMeasurement()
        authHandler = AuthHandler(
            openCustomTab = { url -> CustomTabsIntent.Builder().build().launchUrl(this, Uri.parse(url)) },
            inject = { js ->
                runOnUiThread {
                    if (pageLoaded) webView.evaluateJavascript(js, null) else pendingInjectJs = js
                }
            },
            exchange = TokenExchange::exchange,
            ioExecutor = { body -> Thread(body, "pkce-exchange").start() },
        )

        val restored = savedInstanceState != null && webView.restoreState(savedInstanceState) != null
        // A device already known to belong to an under-13 user never loads the site; the check
        // below still runs, so a corrected age in Play lifts the block on the next launch.
        if (agePrefs.getBoolean("blocked", false)) showAgeBlock(true)
        else if (!restored) webView.loadUrl(SITE_URL)
        handleAuthIntent(intent)
        handlePushTapIntent(intent)
        checkAge()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState) // survive process death on return from Custom Tab / camera
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthIntent(intent)
        handlePushTapIntent(intent)
    }

    // Pending hand-offs (shared image; quick actions ride the same hook), drained on every page
    // load and on foreground — the iOS ContentView.drainPending() pattern. The share stays stored
    // until the page answers `true` (see PendingShare), so an early drain never loses it.
    private val pendingShare by lazy {
        PendingShare(load = { SharedImageStore.loadB64(this) }, clear = { SharedImageStore.clear(this) })
    }
    @Volatile private var pendingQuickAction: String? = null
    @Volatile private var pendingGo: String? = null
    @Volatile private var pendingPushTap: Pair<String, String?>? = null

    private fun drainPending() {
        if (!HostPolicy.isAppHost(currentHost)) return
        pendingPushTap?.let { (route, id) ->
            pendingPushTap = null
            PushTapJs.dispatchJs(route, id)?.let { webView.evaluateJavascript(it, null) }
        }
        pendingQuickAction?.let { action ->
            pendingQuickAction = null
            QuickActions.dispatchJs(action)?.let { webView.evaluateJavascript(it, null) }
        }
        pendingGo?.let { key ->
            pendingGo = null
            GoLink.dispatchJs(key)?.let { webView.evaluateJavascript(it, null) }
        }
        pendingShare.drain { js, onResult -> webView.evaluateJavascript(js) { onResult(it) } }
    }

    private fun handleAuthIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme == "wrotate" && data.host == "auth-callback") {
            authHandler.onCallback(data.toString())
        }
        // Held here, drained by onResume (which always follows onNewIntent) or onPageFinished —
        // draining immediately as well double-evaluated the pending share.
        QuickActions.parse(data.toString())?.let { pendingQuickAction = it }
        // An email button that names a screen (https://wrotate.com/open?…&go=<key>).
        GoLink.parse(data.toString())?.let { pendingGo = it }
    }

    private fun handlePushTapIntent(intent: Intent?) {
        if (intent == null) return
        // Foreground taps carry push_-prefixed extras (PushService); background/killed-app taps
        // carry the FCM data map's raw keys (route/id) — the system builds that intent itself.
        val tap = PushPayload.tapRoute { k -> intent.getStringExtra(k) } ?: return
        pendingPushTap = tap
        for (k in listOf("push_route", "route", "push_id", "id")) intent.removeExtra(k)
    }

    private fun hasCameraPermission(): Boolean =
        checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    private fun wantsImage(types: String) = types.isBlank() || types.contains("image") || types.contains("*/*")
    private fun wantsVideo(types: String) = types.contains("video") || types.contains("*/*")

    /** Asks for the camera first when the request would offer it; the chooser follows the answer. */
    private fun launchPhotoChooser(params: WebChromeClient.FileChooserParams): Boolean {
        if (hasCameraPermission()) return openPhotoChooser(params, cameraAllowed = true)
        pendingChooserParams = params
        return try {
            cameraPermission.launch(Manifest.permission.CAMERA)
            true
        } catch (e: Exception) {
            pendingChooserParams = null
            openPhotoChooser(params, cameraAllowed = false)
        }
    }

    /**
     * The photo request itself. Without the camera permission only the library is offered.
     * A camera-only image input (the wear test's fallback) opens the camera directly.
     */
    private fun openPhotoChooser(params: WebChromeClient.FileChooserParams, cameraAllowed: Boolean): Boolean {
        val content = params.createIntent() // honors the input's acceptTypes + multiple
        val types = params.acceptTypes.joinToString(",")
        val extras = ArrayList<Intent>()
        val candidates = ArrayList<Pair<Uri, File>>()
        if (cameraAllowed && wantsImage(types)) buildCaptureIntent(MediaStore.ACTION_IMAGE_CAPTURE, ".jpg", candidates)?.let { extras.add(it) }
        if (cameraAllowed && wantsVideo(types)) buildCaptureIntent(MediaStore.ACTION_VIDEO_CAPTURE, ".mp4", candidates)?.let { extras.add(it) }
        captureCandidates = candidates
        val direct = captureOnly(params.isCaptureEnabled, types)
        if (direct && extras.isEmpty()) {
            // A fresh photo was asked for and there is no camera to take it with.
            filePathCallback?.onReceiveValue(null); filePathCallback = null
            return true
        }
        val launch = if (direct) extras[0] else Intent(Intent.ACTION_CHOOSER).apply {
            putExtra(Intent.EXTRA_INTENT, content)
            putExtra(Intent.EXTRA_TITLE, getString(R.string.photo_chooser_title))
            if (extras.isNotEmpty()) putExtra(Intent.EXTRA_INITIAL_INTENTS, extras.toTypedArray())
        }
        return try {
            fileChooser.launch(launch)
            true
        } catch (e: Exception) {
            filePathCallback?.onReceiveValue(null); filePathCallback = null
            true // we consumed the callback; returning true keeps the WebView contract honored
        }
    }

    private fun buildCaptureIntent(action: String, suffix: String, candidates: MutableList<Pair<Uri, File>>): Intent? {
        val capture = Intent(action)
        if (capture.resolveActivity(packageManager) == null) return null
        return try {
            val file = File.createTempFile("capture_", suffix, cacheDir)
            val uri = FileProvider.getUriForFile(this, "com.wrotate.app.fileprovider", file)
            capture.putExtra(MediaStore.EXTRA_OUTPUT, uri)
            capture.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            candidates.add(uri to file)
            capture
        } catch (e: Exception) {
            null
        }
    }

    private fun buildMeasurement(): MeasurementController {
        val core = TimegrapherCore(analysisExecutor = null)
        val capture = AudioCapture(
            this, core,
            log = { line -> Log.i("WRotateTG", line) },
            onState = { state -> callJs(BridgeMessages.interruption(state)) },
        )
        return MeasurementController(
            core = core,
            capture = capture,
            emit = { json -> callJs(json) },
            deviceModel = tuneSafeModel(Build.MODEL),
            onMeasuringChange = { on -> setKeepScreenOn(on) },
        )
    }

    /** Runs on the UI thread. A `start` needs the mic permission first; everything else passes through. */
    private fun routeTimegrapher(json: String) {
        val action = try { JSONObject(json).optString("action") } catch (e: Exception) { "" }
        if (action == "stop") pendingStartJson = null // cancel a start waiting on the permission prompt
        if (action == "start" &&
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
        ) {
            pendingStartJson = json
            micPermission.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        safeHandle(json)
    }

    /** A thrown AudioRecord/parse error must surface as an event, never crash the process. */
    private fun safeHandle(json: String) {
        try {
            measurement.handleTimegrapherMessage(json)
        } catch (e: Exception) {
            setKeepScreenOn(false)
            callJs(BridgeMessages.error("Measurement error: ${e.message ?: "unknown"}"))
        }
    }

    override fun onPause() {
        super.onPause()
        pausedAtMs = System.currentTimeMillis()
        captureTheme()
    }

    override fun onResume() {
        super.onResume()
        if (pausedAtMs != 0L && System.currentTimeMillis() - pausedAtMs > idleReloadMs) {
            webView.reload() // drainPending() runs from this load's onPageFinished
        } else if (pageLoaded) {
            drainPending()
        }
        pausedAtMs = 0L
    }

    /** Keep the screen on while a measurement is active; the measurement bridge toggles it. */
    fun setKeepScreenOn(on: Boolean) {
        runOnUiThread {
            if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    /** Return a native result to the page, exactly as iOS does. */
    fun callJs(json: String) {
        runOnUiThread {
            webView.evaluateJavascript("if(window._tgNativeCallback)window._tgNativeCallback($json);", null)
        }
    }

    // ── Palette ───────────────────────────────────────────────────────────────
    // Colours come from res/values/palette.xml (light) and res/values-night/palette.xml (dark),
    // generated from design-system.css. Which of the two is the member's theme on the page as
    // remembered by [ShellTheme], not the system's night setting, so the lookup goes through a
    // context with the night bit set to match. Resolved once per launch.
    private val palette: android.content.Context by lazy {
        val saved = getSharedPreferences(ShellTheme.PREFS, MODE_PRIVATE).getString(ShellTheme.KEY, null)
        val config = Configuration(resources.configuration)
        config.uiMode = (config.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
            (if (ShellTheme.isDark(saved)) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
        createConfigurationContext(config)
    }

    /** Copy the theme the page is showing, for the next launch. Our own origin only. */
    private fun captureTheme() {
        if (!pageLoaded || !HostPolicy.isAppHost(currentHost)) return
        webView.evaluateJavascript(ShellTheme.CAPTURE_JS) { raw ->
            val theme = ShellTheme.parse(raw) ?: return@evaluateJavascript
            getSharedPreferences(ShellTheme.PREFS, MODE_PRIVATE).edit().putString(ShellTheme.KEY, theme).apply()
        }
    }

    private lateinit var errorOverlay: android.view.View

    /** Full-screen load-error state with retry (iOS OfflineView parity); hidden on page start. */
    private fun buildErrorOverlay(): android.view.View {
        val dp = resources.displayMetrics.density
        val column = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            gravity = android.view.Gravity.CENTER
            setBackgroundColor(palette.getColor(R.color.wr_bg))
            isClickable = true // swallow touches so the error page behind is inert
        }
        column.addView(android.widget.TextView(this).apply {
            text = getString(R.string.offline_title)
            textSize = 20f
            setTextColor(palette.getColor(R.color.wr_text))
            typeface = android.graphics.Typeface.DEFAULT_BOLD
        })
        column.addView(android.widget.TextView(this).apply {
            text = getString(R.string.offline_message)
            textSize = 14f
            setTextColor(palette.getColor(R.color.wr_muted))
            setPadding(0, (8 * dp).toInt(), 0, (24 * dp).toInt())
        })
        column.addView(android.widget.Button(this).apply {
            text = getString(R.string.offline_retry)
            backgroundTintList = ColorStateList.valueOf(palette.getColor(R.color.wr_gold))
            setTextColor(palette.getColor(R.color.wr_on_gold))
            setOnClickListener {
                errorOverlay.visibility = android.view.View.GONE
                webView.reload()
            }
        })
        column.visibility = android.view.View.GONE
        return column
    }

    // ── Age check (Play Age Signals) ──────────────────────────────────────────
    // Decisions live in [AgeGate]. Asked once per launch; a user outside the regulated regions
    // costs one local call and sees nothing. Every failure leaves the app as it was.
    private lateinit var ageBlockOverlay: android.view.View
    private val agePrefs get() = getSharedPreferences("age", MODE_PRIVATE)

    private fun checkAge() {
        try {
            val manager = ageSignalsManager()
            manager.getApplicableAgeFeatures(ApplicableAgeFeaturesRequest.builder().build())
                .addOnSuccessListener(this) { applicable ->
                    if (!AgeGate.sharingIsMandatory(applicable.features())) return@addOnSuccessListener
                    val access = AgeSignalsAccessRequest.builder().setActivity(this).build()
                    manager.requestAgeSignalsAccess(access).addOnSuccessListener(this) { result ->
                        if (!AgeGate.shared(result.ageSignalsStatus())) return@addOnSuccessListener
                        manager.checkAgeSignals(AgeSignalsRequest.builder().build())
                            .addOnSuccessListener(this) { signals ->
                                applyAgeVerdict(AgeGate.verdict(signals.ageLower(), signals.ageUpper()))
                            }
                    }
                }
        } catch (e: Exception) {
        }
    }

    private fun applyAgeVerdict(verdict: AgeGate.Verdict) {
        val wasBlocked = agePrefs.getBoolean("blocked", false)
        when (verdict) {
            AgeGate.Verdict.BLOCK -> {
                agePrefs.edit().putBoolean("blocked", true).apply()
                showAgeBlock(true)
            }
            AgeGate.Verdict.ALLOW -> if (wasBlocked) {
                agePrefs.edit().remove("blocked").apply()
                showAgeBlock(false)
                webView.loadUrl(SITE_URL)
            }
            AgeGate.Verdict.UNKNOWN -> {}
        }
    }

    private fun showAgeBlock(on: Boolean) {
        if (on) {
            webView.stopLoading()
            webView.loadUrl("about:blank") // sign-in, feed and messages are gone, not just covered
        }
        webView.visibility = if (on) android.view.View.INVISIBLE else android.view.View.VISIBLE
        ageBlockOverlay.visibility = if (on) android.view.View.VISIBLE else android.view.View.GONE
    }

    private fun buildAgeBlockOverlay(): android.view.View {
        val dp = resources.displayMetrics.density
        val pad = (32 * dp).toInt()
        val column = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            gravity = android.view.Gravity.CENTER
            setBackgroundColor(palette.getColor(R.color.wr_bg))
            setPadding(pad, pad, pad, pad)
            isClickable = true
        }
        column.addView(android.widget.TextView(this).apply {
            text = getString(R.string.age_block_title)
            textSize = 20f
            gravity = android.view.Gravity.CENTER
            setTextColor(palette.getColor(R.color.wr_text))
            typeface = android.graphics.Typeface.DEFAULT_BOLD
        })
        column.addView(android.widget.TextView(this).apply {
            text = getString(R.string.age_block_message)
            textSize = 14f
            gravity = android.view.Gravity.CENTER
            setTextColor(palette.getColor(R.color.wr_muted))
            setPadding(0, (8 * dp).toInt(), 0, 0)
        })
        // An adult on a mis-dated account must not be left at a dead end: checkAge() runs on
        // every launch, so a corrected date of birth lifts the block by itself.
        column.addView(android.widget.TextView(this).apply {
            text = getString(R.string.age_block_fix)
            textSize = 14f
            gravity = android.view.Gravity.CENTER
            setTextColor(palette.getColor(R.color.wr_muted))
            setPadding(0, (16 * dp).toInt(), 0, 0)
        })
        column.visibility = android.view.View.GONE
        return column
    }

    /** Debug builds only: `--es age_test child|teen|adult` on the launch intent replays a Play
     *  answer through the real flow, so the block screen can be seen outside a regulated region. */
    private fun ageSignalsManager(): AgeSignalsManager {
        val test = if (BuildConfig.DEBUG) intent?.getStringExtra("age_test") else null
        val bracket = when (test) {
            "child" -> 0 to 12
            "teen" -> 13 to 15
            "adult" -> 18 to null
            else -> return AgeSignalsManagerFactory.create(applicationContext)
        }
        return FakeAgeSignalsManager().apply {
            setNextApplicableAgeFeaturesResult(
                ApplicableAgeFeaturesResult.builder()
                    .setFeatures(setOf(ApplicableAgeFeature.MANDATORY_SHARING)).build(),
            )
            setNextAgeSignalsAccessResult(
                AgeSignalsAccessResult.builder().setAgeSignalsStatus(AgeSignalsStatus.SHARED).build(),
            )
            setNextAgeSignalsResult(
                AgeSignalsResult.builder().setAgeLower(bracket.first).setAgeUpper(bracket.second).build(),
            )
        }
    }

    // ── Push (FCM) ────────────────────────────────────────────────────────────
    // Sign-in (spec §3): Android has no provisional state, so the full POST_NOTIFICATIONS ask
    // happens at sign-in; the token registers once granted (or immediately below API 33,
    // where the permission is auto-granted and no dialog exists).
    private fun onSignedIn(uid: String, accessToken: String) {
        PushRegistrar.onSession(this, uid, accessToken)
        val asked = getSharedPreferences("push", MODE_PRIVATE).getBoolean("asked", false)
        when (PushRegistrar.signInAction(pushPermissionGranted(), asked)) {
            "register" -> { reportPushStatus(); PushRegistrar.register(this) }
            // Auto-ask exactly once: supabase-js re-emits SIGNED_IN on every foreground, and
            // re-launching the dialog there would nag a decliner forever. The settings row's
            // "Turn on" (requestPushPermission) remains the manual retry.
            "ask" -> askPushPermission()
            else -> reportPushStatus()
        }
    }

    private fun pushPermissionGranted(): Boolean =
        android.os.Build.VERSION.SDK_INT < 33 ||
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED

    private fun askPushPermission() {
        if (android.os.Build.VERSION.SDK_INT >= 33 && !pushPermissionGranted()) {
            notifPermission.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        } else {
            reportPushStatus()
            PushRegistrar.register(this)
        }
    }

    private fun openNotificationSettings() {
        try {
            startActivity(
                Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, packageName),
            )
        } catch (e: Exception) {
        }
    }

    /** Pushes the OS permission state into the page (renders the settings row + records the
     *  per-platform status server-side via onPushAuthStatus → record_push_auth_status). */
    private fun reportPushStatus() {
        val asked = getSharedPreferences("push", MODE_PRIVATE).getBoolean("asked", false)
        val status = PushRegistrar.statusString(pushPermissionGranted(), asked, android.os.Build.VERSION.SDK_INT)
        val js = "window._pushAuthStatus='$status'; if (typeof onPushAuthStatus==='function') onPushAuthStatus('$status');"
        runOnUiThread { if (pageLoaded) webView.evaluateJavascript(js, null) else pendingInjectJs = js }
    }

    /** Play in-app review, fire-and-forget (iOS SKStoreReviewController parity): Play decides
     *  whether a sheet actually shows, and every failure is silently dropped. */
    private fun launchPlayReview() {
        try {
            val manager = com.google.android.play.core.review.ReviewManagerFactory.create(this)
            manager.requestReviewFlow().addOnSuccessListener { info ->
                manager.launchReviewFlow(this, info)
            }
        } catch (e: Exception) {
        }
    }

    private fun vibrate() {
        val v = getSystemService(Vibrator::class.java) ?: return
        v.vibrate(VibrationEffect.createOneShot(10, VibrationEffect.DEFAULT_AMPLITUDE))
    }

    /** The single @JavascriptInterface the shim forwards every handler's postMessage to. */
    inner class AndroidBridge {
        @android.webkit.JavascriptInterface
        fun post(handler: String, json: String) {
            // Only our own origin may reach native (a linked third-party page must not).
            if (!HostPolicy.isAppHost(currentHost)) return
            when (handler) {
                "haptic" -> vibrate()
                "timegrapher" -> runOnUiThread { routeTimegrapher(json) }
                // Session events drive FCM token registration (iOS PushManager parity).
                "auth" -> BridgeMessages.parseAuthEvent(json)?.let { (event, uid, token) ->
                    when (event) {
                        "SIGNED_IN", "TOKEN_REFRESHED" -> if (uid != null && token != null) {
                            runOnUiThread { onSignedIn(uid, token) }
                        }
                        "SIGNED_OUT" -> PushRegistrar.onSignedOut(this@ShellActivity)
                        // The page posts BADGE_UPDATE when its unread count changes; 0 means the
                        // user just viewed their notifications, so the delivered ones (and the
                        // launcher dot they keep alive) are stale — iOS clears via setBadgeCount.
                        "BADGE_UPDATE" -> if (BridgeMessages.parseBadgeCount(json) == 0) {
                            getSystemService(NotificationManager::class.java)?.cancelAll()
                        }
                    }
                }
                "appAction" -> when (BridgeMessages.parseAppAction(json)) {
                    "requestReview" -> runOnUiThread { launchPlayReview() }
                    "requestPushPermission" -> runOnUiThread { askPushPermission() }
                    "openAppSettings" -> runOnUiThread { openNotificationSettings() }
                    else -> {} // unknown actions stay a safe no-op
                }
                // Decoded and written here, on the bridge thread (one call at a time); the
                // share sheet opens on the UI thread.
                "shareImage" -> {
                    val req = ImageShare.parse(json)
                    val file = req?.let { writeShareImage(it.jpeg) }
                    runOnUiThread { shareImage(file, req?.text) }
                }
            }
        }
    }

    /** The year picture to [ImageShare.DIR]/[ImageShare.FILE_NAME] in the cache, replacing the
     *  last one; null if it could not be written. */
    private fun writeShareImage(jpeg: ByteArray): File? = try {
        val dir = File(cacheDir, ImageShare.DIR).apply { mkdirs() }
        File(dir, ImageShare.FILE_NAME).apply { writeBytes(jpeg) }
    } catch (e: Exception) {
        null
    }

    /** Opens the system share sheet with the written picture and its text, then tells the page
     *  whether it opened (it copies the link instead on false). Runs on the UI thread. */
    private fun shareImage(file: File?, text: String?) {
        val ok = file != null && text != null && try {
            val uri = FileProvider.getUriForFile(this, "com.wrotate.app.fileprovider", file)
            val spec = ImageShare.sendSpec(text)
            val send = Intent(spec.action).apply {
                type = spec.mimeType
                putExtra(Intent.EXTRA_STREAM, uri)
                spec.text?.let { putExtra(Intent.EXTRA_TEXT, it) }
                // ClipData carries the read grant through the chooser to the chosen app.
                clipData = android.content.ClipData.newRawUri(null, uri)
                addFlags(spec.flags)
            }
            startActivity(Intent.createChooser(send, null))
            true
        } catch (e: Exception) {
            false
        }
        webView.evaluateJavascript(ImageShare.resultJs(ok), null)
    }

    companion object {
        const val SITE_URL = "https://wrotate.com"
    }
}

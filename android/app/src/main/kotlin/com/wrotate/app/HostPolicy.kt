package com.wrotate.app

/**
 * Which hosts the shell trusts, and for what. Two different questions that used to be one
 * check (`isWrotateHost`, which also said yes to api.wrotate.com for both):
 *
 *  - [isAppHost]: the page may use the native bridge (microphone, push, review sheet, …).
 *    Only the app's own origin. api.wrotate.com serves files members upload, so a page
 *    opened from there must never reach native (weekly security report 2026-11-29, F7).
 *  - [staysInWebView]: the link loads inside the app instead of the browser. The app's own
 *    origin plus api.wrotate.com, whose sign-in redirects pass through the WebView.
 */
object HostPolicy {
    fun isAppHost(host: String?): Boolean = host == "wrotate.com" || host == "www.wrotate.com"

    fun staysInWebView(host: String?): Boolean = isAppHost(host) || host == "api.wrotate.com"
}

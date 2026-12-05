package com.wrotate.app

/**
 * The theme the page last painted in, remembered natively so the window, the offline screen and
 * the under-13 screen can match it BEFORE the page exists (iOS ShellTheme parity). The choice
 * lives in the page's localStorage, which native code cannot read until the page has loaded, so
 * the resolved theme is copied after every load and on pause, and the next launch reads the copy.
 */
object ShellTheme {
    const val PREFS = "shell"
    const val KEY = "wr_theme"

    /** What the page is showing right now: it sets data-theme="dark" on <html>, or nothing. */
    const val CAPTURE_JS =
        "(function(){try{return document.documentElement.getAttribute('data-theme')==='dark'?'dark':'light'}catch(e){return ''}})()"

    /** evaluateJavascript hands the value back JSON-encoded ("\"dark\""); anything else is not a theme. */
    fun parse(raw: String?): String? = when (raw?.trim()?.trim('"')) {
        "dark" -> "dark"
        "light" -> "light"
        else -> null
    }

    /** Never saved = light, the page's own default. */
    fun isDark(saved: String?): Boolean = saved == "dark"
}

package com.wrotate.app

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ShellThemeTest {

    // evaluateJavascript returns the page's string JSON-encoded.
    @Test
    fun parsesTheQuotedValueTheWebViewReturns() {
        assertEquals("dark", ShellTheme.parse("\"dark\""))
        assertEquals("light", ShellTheme.parse("\"light\""))
        assertEquals("dark", ShellTheme.parse("dark"))
    }

    // A failed script, an empty page or anything unexpected must not overwrite the saved theme.
    @Test
    fun anythingElseIsNotATheme() {
        assertNull(ShellTheme.parse(null))
        assertNull(ShellTheme.parse("null"))
        assertNull(ShellTheme.parse("\"\""))
        assertNull(ShellTheme.parse("\"os\""))
    }

    @Test
    fun neverSavedIsLightLikeThePage() {
        assertFalse(ShellTheme.isDark(null))
        assertFalse(ShellTheme.isDark("light"))
        assertTrue(ShellTheme.isDark("dark"))
    }
}

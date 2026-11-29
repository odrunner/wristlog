package com.wrotate.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HostPolicyTest {
    @Test
    fun onlyTheAppsOwnOriginGetsTheBridge() {
        assertTrue(HostPolicy.isAppHost("wrotate.com"))
        assertTrue(HostPolicy.isAppHost("www.wrotate.com"))
        assertFalse(HostPolicy.isAppHost("api.wrotate.com"))
        assertFalse(HostPolicy.isAppHost("click.wrotate.com"))
        assertFalse(HostPolicy.isAppHost("wrotate.com.evil.example"))
        assertFalse(HostPolicy.isAppHost("evilwrotate.com"))
        assertFalse(HostPolicy.isAppHost(""))
        assertFalse(HostPolicy.isAppHost(null))
    }

    @Test
    fun signInRedirectsStillLoadInsideTheApp() {
        assertTrue(HostPolicy.staysInWebView("wrotate.com"))
        assertTrue(HostPolicy.staysInWebView("www.wrotate.com"))
        assertTrue(HostPolicy.staysInWebView("api.wrotate.com"))
        assertFalse(HostPolicy.staysInWebView("accounts.google.com"))
        assertFalse(HostPolicy.staysInWebView("api.wrotate.com.evil.example"))
        assertFalse(HostPolicy.staysInWebView(null))
    }
}

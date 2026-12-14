package com.wrotate.app

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class CameraGrantTest {
    private val video = "android.webkit.resource.VIDEO_CAPTURE"
    private val audio = "android.webkit.resource.AUDIO_CAPTURE"

    @Test
    fun theAppsOwnPageMayUseTheCamera() {
        assertTrue(shouldGrantCamera("wrotate.com", arrayOf(video)))
        assertTrue(shouldGrantCamera("www.wrotate.com", arrayOf(video)))
    }

    @Test
    fun anotherHostMayNot() {
        assertFalse(shouldGrantCamera("api.wrotate.com", arrayOf(video)))   // serves members' uploads
        assertFalse(shouldGrantCamera("evil.example", arrayOf(video)))
        assertFalse(shouldGrantCamera(null, arrayOf(video)))
    }

    @Test
    fun onlyTheCameraAloneIsGranted() {
        assertFalse(shouldGrantCamera("wrotate.com", arrayOf(video, audio)))
        assertFalse(shouldGrantCamera("wrotate.com", arrayOf(audio)))
        assertFalse(shouldGrantCamera("wrotate.com", emptyArray()))
    }

    @Test
    fun aCameraOnlyImageInputSkipsTheChooser() {
        assertTrue(captureOnly(true, "image/*"))
        assertTrue(captureOnly(true, "image/jpeg,image/png"))
        assertFalse(captureOnly(false, "image/*"))
        assertFalse(captureOnly(true, "video/*"))
        assertFalse(captureOnly(true, "image/*,video/*"))
        assertFalse(captureOnly(true, ""))
    }
}

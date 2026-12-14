package com.wrotate.app

/**
 * The wear test's live camera (getUserMedia in the page) and camera-only photo inputs.
 * Pure rules, tested in CameraGrantTest; ShellActivity does the asking.
 */

/** PermissionRequest.RESOURCE_VIDEO_CAPTURE, spelled out so the rule runs in a plain unit test. */
private const val VIDEO_CAPTURE = "android.webkit.resource.VIDEO_CAPTURE"

/**
 * True only when the app's own page asks for the camera and nothing else. Sound is never
 * granted this way: measuring uses the native microphone, not the page's.
 */
fun shouldGrantCamera(originHost: String?, resources: Array<String>): Boolean =
    HostPolicy.isAppHost(originHost) && resources.size == 1 && resources[0] == VIDEO_CAPTURE

/**
 * True when a file input asked for a fresh photo from the camera and nothing else
 * (a file input that accepts images and has the capture attribute): the camera then opens directly, with
 * no chooser in between.
 */
fun captureOnly(isCaptureEnabled: Boolean, acceptTypes: String): Boolean {
    if (!isCaptureEnabled) return false
    val types = acceptTypes.split(",").map { it.trim() }.filter { it.isNotEmpty() }
    return types.isNotEmpty() && types.all { it.startsWith("image/") }
}

package com.wrotate.app

import android.content.Intent
import java.util.Base64

/**
 * The page's `shareImage` bridge message ({"image": <base64 JPEG>, "text": <text and link>}):
 * the year story's picture handed to the system share sheet, which a WebView cannot reach
 * (no navigator.share). Everything decidable lives here so it runs on the JVM; [ShellActivity]
 * only writes the file and starts the chooser.
 *
 * The page never names the file: it is always [DIR]/[FILE_NAME] under the cache directory,
 * which the FileProvider's `cache-path "."` already exposes, overwritten by each share.
 * The payload is never logged.
 */
object ImageShare {
    /** About 2 MB decoded; the year picture (1080 x 1920 at JPEG 0.9) is well under it. */
    const val MAX_BYTES = 2 * 1024 * 1024
    const val MAX_TEXT = 2000
    const val MIME = "image/jpeg"
    const val DIR = "share-out"
    const val FILE_NAME = "wrotate.jpg"

    /** Longest base64 that can decode to [MAX_BYTES]: checked before decoding anything. */
    const val MAX_B64 = (MAX_BYTES + 2) / 3 * 4

    /** Longest raw message: the image, the text and room for the JSON around them. Checked
     *  before parsing, since an OutOfMemoryError in JSONObject is not an Exception. */
    const val MAX_JSON = MAX_B64 + MAX_TEXT + 256

    class Request(val jpeg: ByteArray, val text: String)

    /** The validated request, or null for anything that is not a JPEG of at most [MAX_BYTES]
     *  with at most [MAX_TEXT] characters of text. */
    fun parse(json: String): Request? = if (json.length > MAX_JSON) null else try {
        val o = org.json.JSONObject(json)
        val b64 = o.optString("image", "")
        val text = o.optString("text", "")
        if (b64.isEmpty() || b64.length > MAX_B64 || text.length > MAX_TEXT) {
            null
        } else {
            val bytes = Base64.getDecoder().decode(b64)
            if (bytes.size <= MAX_BYTES && isJpeg(bytes)) Request(bytes, text) else null
        }
    } catch (e: Exception) {
        null
    }

    /** JPEG files start with SOI (FF D8) followed by a marker (FF). */
    fun isJpeg(bytes: ByteArray): Boolean =
        bytes.size >= 3 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() && bytes[2] == 0xFF.toByte()

    /** What the share sheet's target intent carries besides the file's content URI
     *  (EXTRA_STREAM + ClipData, set by the activity): one JPEG, the text when there is
     *  some, and read access for whichever app the member picks. */
    class SendSpec(val action: String, val mimeType: String, val text: String?, val flags: Int)

    fun sendSpec(text: String): SendSpec =
        SendSpec(Intent.ACTION_SEND, MIME, text.ifEmpty { null }, Intent.FLAG_GRANT_READ_URI_PERMISSION)

    /** The answer to the page: true once the share sheet is open, false if anything failed. */
    fun resultJs(ok: Boolean): String =
        "if(window._nativeShareImageResult)window._nativeShareImageResult($ok);"
}

package com.wrotate.app

import android.content.Intent
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ImageShareTest {

    private val jpeg = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 1, 2, 3)
    private fun b64(bytes: ByteArray) = Base64.getEncoder().encodeToString(bytes)
    private fun msg(image: String?, text: String? = "My 2026 https://x") = org.json.JSONObject().apply {
        if (image != null) put("image", image)
        if (text != null) put("text", text)
    }.toString()

    @Test
    fun acceptsAJpegWithItsText() {
        val req = assertNotNull(ImageShare.parse(msg(b64(jpeg))))
        assertContentEquals(jpeg, req.jpeg)
        assertEquals("My 2026 https://x", req.text)
    }

    @Test
    fun textIsOptional() {
        assertEquals("", assertNotNull(ImageShare.parse(msg(b64(jpeg), text = null))).text)
    }

    // Only a JPEG goes out under image/jpeg: the first three bytes must be FF D8 FF.
    @Test
    fun rejectsAnythingThatIsNotAJpeg() {
        val png = byteArrayOf(0x89.toByte(), 'P'.code.toByte(), 'N'.code.toByte(), 'G'.code.toByte(), 0x0D, 0x0A)
        assertNull(ImageShare.parse(msg(b64(png))), "png")
        assertNull(ImageShare.parse(msg(b64(byteArrayOf(0xFF.toByte(), 0xD8.toByte())))), "too short to be a JPEG")
        assertNull(ImageShare.parse(msg(b64(ByteArray(0)))), "empty")
        assertNull(ImageShare.parse(msg("not base64 !!")), "not base64")
        assertNull(ImageShare.parse(msg("data:image/jpeg;base64," + b64(jpeg))), "a data URL is not bare base64")
        assertNull(ImageShare.parse(msg(null)), "no image")
        assertNull(ImageShare.parse("{"), "not JSON")
        assertNull(ImageShare.parse("[]"), "not an object")
    }

    // About 2 MB decoded at most; a larger picture is refused, before decoding where the
    // encoded length already says so.
    @Test
    fun capsTheDecodedSize() {
        val atCap = ByteArray(ImageShare.MAX_BYTES).also { jpeg.copyInto(it) }
        assertNotNull(ImageShare.parse(msg(b64(atCap))), "exactly at the cap")
        val overCap = ByteArray(ImageShare.MAX_BYTES + 1).also { jpeg.copyInto(it) }
        assertNull(ImageShare.parse(msg(b64(overCap))), "one byte over")
        assertEquals(2 * 1024 * 1024, ImageShare.MAX_BYTES)
    }

    // The raw message is measured before it is parsed: an oversized string never reaches
    // JSONObject (an OutOfMemoryError there would get past `catch (e: Exception)`).
    @Test
    fun refusesAnOversizedMessageBeforeParsingIt() {
        assertEquals(ImageShare.MAX_B64 + ImageShare.MAX_TEXT + 256, ImageShare.MAX_JSON)
        val small = msg(b64(jpeg))
        assertNotNull(ImageShare.parse(small + " ".repeat(ImageShare.MAX_JSON - small.length)), "at the limit")
        assertNull(ImageShare.parse(small + " ".repeat(ImageShare.MAX_JSON - small.length + 1)), "one over")
        // The largest message that passes the other checks still fits under the limit.
        val atCap = ByteArray(ImageShare.MAX_BYTES).also { jpeg.copyInto(it) }
        assertNotNull(ImageShare.parse(msg(b64(atCap), "a".repeat(ImageShare.MAX_TEXT))), "biggest valid message")
    }

    @Test
    fun capsTheText() {
        assertNotNull(ImageShare.parse(msg(b64(jpeg), "a".repeat(ImageShare.MAX_TEXT))))
        assertNull(ImageShare.parse(msg(b64(jpeg), "a".repeat(ImageShare.MAX_TEXT + 1))))
    }

    // The page never names the file: one fixed file in a cache subfolder the FileProvider's
    // cache-path (".") already covers.
    @Test
    fun theFileIsFixedInsideTheCache() {
        assertEquals("share-out", ImageShare.DIR)
        assertEquals("wrotate.jpg", ImageShare.FILE_NAME)
        assertTrue(!ImageShare.DIR.contains("/") && !ImageShare.FILE_NAME.contains("/"))
    }

    @Test
    fun theSendIntentCarriesOneJpegTheReceiverMayRead() {
        val spec = ImageShare.sendSpec("My 2026 https://x")
        assertEquals(Intent.ACTION_SEND, spec.action)
        assertEquals("image/jpeg", spec.mimeType)
        assertEquals("My 2026 https://x", spec.text)
        assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, spec.flags)
        assertNull(ImageShare.sendSpec("").text, "no EXTRA_TEXT when there is no text")
    }

    // The answer reaches the page the way the timegrapher's does: a call into a page function,
    // guarded so a page without it does nothing. Only true or false is ever written.
    @Test
    fun resultJsCallsThePageCallback() {
        assertEquals(
            "if(window._nativeShareImageResult)window._nativeShareImageResult(true);",
            ImageShare.resultJs(true),
        )
        assertEquals(
            "if(window._nativeShareImageResult)window._nativeShareImageResult(false);",
            ImageShare.resultJs(false),
        )
    }
}

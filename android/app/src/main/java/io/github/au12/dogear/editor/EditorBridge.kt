package io.github.au12.dogear.editor

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import io.github.au12.dogear.data.Api
import io.github.au12.dogear.data.ApiException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.io.ByteArrayInputStream
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import io.github.au12.dogear.data.json as Json

/** Messages from the editor page. */
sealed interface EditorEvent {
    data object Ready : EditorEvent
    data class State(val id: String, val state: String, val text: String, val dirty: Boolean) : EditorEvent
    data class Status(val id: String, val status: String) : EditorEvent
    data class Peers(val id: String, val names: List<Pair<String, String>>) : EditorEvent
    data class OpenLink(val href: String) : EditorEvent
    data class OpenWiki(val target: String) : EditorEvent
    data class OpenTag(val tag: String) : EditorEvent
    data class OpenNote(val id: String) : EditorEvent
    data object RequestImage : EditorEvent
    data object RequestFile : EditorEvent
    /** A file pasted or dropped into the note, for the app to upload (base64). */
    data class Upload(val rid: Int, val name: String, val mime: String, val data: String) : EditorEvent
    /** Something to tell the person (a snackbar). */
    data class Message(val text: String) : EditorEvent
    data class Focus(val focused: Boolean) : EditorEvent
    /** A formula is being edited, with its own keyboard up (Back closes it first). */
    data class Formula(val editing: Boolean) : EditorEvent
    data object SignedOut : EditorEvent
}

/**
 * The WebView that holds the note editor, and everything it needs from the app: the page
 * itself (from the app's assets), pictures (fetched with the session and kept for offline),
 * and the live-editing connection (opened here, with the session and the server's origin).
 *
 * `paper` is the colour of the page behind the note (the theme's paper): the WebView shows it
 * until the page has drawn the note, so opening a note never flashes white.
 */
@SuppressLint("SetJavaScriptEnabled")
class EditorBridge(context: Context, val api: Api, paper: Int, onEvent: (EditorEvent) -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private val sockets = ConcurrentHashMap<Int, WebSocket>()
    private var replyProxy: JavaScriptReplyProxy? = null
    private var ready = false
    private val queue = ArrayDeque<String>()
    private val filesDir = File(context.cacheDir, "files").apply { mkdirs() }
    private var onEvent: (EditorEvent) -> Unit = onEvent

    /** The activity the WebView was made for (a spare page is only used there). */
    val owner: Context = context
    var destroyed = false
        private set

    private val assets = WebViewAssetLoader.Builder()
        .setDomain(HOST)
        .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
        .addPathHandler("/files/", WebViewAssetLoader.PathHandler { path -> fileResponse(path) })
        .build()

    val webView: WebView = WebView(context).apply {
        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            textZoom = 100
            mediaPlaybackRequiresUserGesture = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            offscreenPreRaster = true
        }
        // A WebView is white until its page draws something; this one is the colour of paper.
        setBackgroundColor(paper)
        isVerticalScrollBarEnabled = true
        overScrollMode = WebView.OVER_SCROLL_IF_CONTENT_SCROLLS
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SAFE_BROWSING_ENABLE)) androidx.webkit.WebSettingsCompat.setSafeBrowsingEnabled(settings, false)
        webViewClient = object : WebViewClientCompat() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = assets.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                // The editor never navigates; a link tapped in it goes to the app.
                val url = request.url.toString()
                if (request.url.host != HOST) main.post { onEvent(EditorEvent.OpenLink(url)) }
                return true
            }
        }
        webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                Log.d(TAG, "page: ${m.message()} (${m.sourceId()}:${m.lineNumber()})")
                return true
            }
        }
    }

    init {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, "DogEarNative", setOf("https://$HOST")) { _, message: WebMessageCompat, _, isMainFrame, proxy ->
                if (!isMainFrame) return@addWebMessageListener
                replyProxy = proxy
                message.data?.let { handle(it) }
            }
        } else {
            webView.addJavascriptInterface(Js(), "DogEarNative")
        }
        webView.loadUrl("https://$HOST/assets/editor/index.html")
    }

    /** Older WebViews: the page posts through this. */
    inner class Js {
        @JavascriptInterface
        fun post(message: String) {
            main.post { handle(message) }
        }
    }

    // ---------------------------------------------------------------- calling the page

    /** Calls `window.DogEar[fn](...args)` in the page (queued until the page is ready). */
    fun call(fn: String, vararg args: JsonElement) {
        val msg = Json.encodeToString(JsonElement.serializer(), buildJsonObject {
            put("fn", fn)
            put("args", JsonArray(args.toList()))
        })
        main.post {
            if (destroyed) return@post
            if (!ready) queue.addLast(msg) else deliver(msg)
        }
    }

    private fun deliver(msg: String) {
        val proxy = replyProxy
        if (proxy != null) {
            proxy.postMessage(msg)
        } else {
            val quoted = JsonPrimitive(msg).toString()
            webView.evaluateJavascript("window.DogEarReceive && window.DogEarReceive($quoted)", null)
        }
    }

    /** Who hears from the page from now on (a spare page handed to a note screen). */
    fun rebind(handler: (EditorEvent) -> Unit) {
        onEvent = handler
    }

    /** The colour behind the note, for when the theme changes. */
    fun setPaper(color: Int) {
        if (!destroyed) webView.setBackgroundColor(color)
    }

    fun destroy() {
        if (destroyed) return
        destroyed = true
        onEvent = {}
        for (ws in sockets.values) ws.close(1001, "closed")
        sockets.clear()
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.stopLoading()
        webView.destroy()
    }

    // ---------------------------------------------------------------- messages from the page

    private fun handle(raw: String) {
        val m = runCatching { Json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return
        val type = m["type"]?.jsonPrimitive?.contentOrNull ?: return
        fun s(k: String) = m[k]?.jsonPrimitive?.contentOrNull ?: ""
        when (type) {
            "ready" -> {
                ready = true
                while (queue.isNotEmpty()) deliver(queue.removeFirst())
                onEvent(EditorEvent.Ready)
            }
            "state" -> onEvent(EditorEvent.State(s("id"), s("state"), s("text"), m["dirty"]?.jsonPrimitive?.contentOrNull == "true"))
            "status" -> onEvent(EditorEvent.Status(s("id"), s("status")))
            "peers" -> {
                val peers = (m["peers"] as? JsonArray)?.mapNotNull { p ->
                    val o = p as? JsonObject ?: return@mapNotNull null
                    (o["name"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null) to (o["color"]?.jsonPrimitive?.contentOrNull ?: "#c2410c")
                } ?: emptyList()
                onEvent(EditorEvent.Peers(s("id"), peers))
            }
            "openLink" -> onEvent(EditorEvent.OpenLink(s("href")))
            "openWiki" -> onEvent(EditorEvent.OpenWiki(s("target")))
            "openTag" -> onEvent(EditorEvent.OpenTag(s("tag")))
            "openNote" -> onEvent(EditorEvent.OpenNote(s("id")))
            "requestImage" -> onEvent(EditorEvent.RequestImage)
            "requestFile" -> onEvent(EditorEvent.RequestFile)
            "upload" -> onEvent(EditorEvent.Upload(m["rid"]?.jsonPrimitive?.intOrNull ?: return, s("name"), s("mime"), s("data")))
            "message" -> onEvent(EditorEvent.Message(s("text")))
            "toolbar" -> Unit
            "focus" -> onEvent(EditorEvent.Focus(m["focused"]?.jsonPrimitive?.contentOrNull == "true"))
            "formula" -> onEvent(EditorEvent.Formula(m["editing"]?.jsonPrimitive?.contentOrNull == "true"))
            "signedOut" -> onEvent(EditorEvent.SignedOut)
            "log" -> Log.w(TAG, "page ${s("level")}: ${s("message")}")
            "ws:open" -> openSocket(m["sid"]?.jsonPrimitive?.intOrNull ?: return, s("url"))
            "ws:send" -> {
                val ws = sockets[m["sid"]?.jsonPrimitive?.intOrNull ?: return] ?: return
                val bytes = android.util.Base64.decode(s("data"), android.util.Base64.DEFAULT)
                ws.send(bytes.toByteString())
            }
            "ws:close" -> {
                val sid = m["sid"]?.jsonPrimitive?.intOrNull ?: return
                val code = m["code"]?.jsonPrimitive?.intOrNull ?: 1000
                sockets.remove(sid)?.close(if (code == 1000 || code in 3000..4999) code else 1000, s("reason").take(100))
                wsEvent(sid, "close", null, code, s("reason"))
            }
        }
    }

    // ---------------------------------------------------------------- the live connection

    private fun openSocket(sid: Int, url: String) {
        val target = Uri.parse(url)
        val server = api.server
        // Only ever to our own server, which is who the session cookie is for.
        if (server == null || target.host != server.host || target.path != "/api/collab") {
            wsEvent(sid, "close", null, 1008, "refused")
            return
        }
        val req = try {
            Request.Builder()
                .url(url.replaceFirst(Regex("^ws"), "http"))
                .header("Origin", api.origin())
                .header("User-Agent", api.userAgent)
                .build()
        } catch (e: IllegalArgumentException) {
            wsEvent(sid, "close", null, 1008, "bad address")
            return
        }
        val ws = api.http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = wsEvent(sid, "open")
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) = wsEvent(sid, "message", bytes.base64())
            override fun onMessage(webSocket: WebSocket, text: String) = wsEvent(sid, "message", text.encodeToByteArray().toByteString().base64())
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, null)
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (sockets.remove(sid) != null) wsEvent(sid, "close", null, code, reason)
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (sockets.remove(sid) != null) {
                    wsEvent(sid, "error")
                    wsEvent(sid, "close", null, if (response?.code == 401) 4401 else 1006, t.message ?: "")
                }
            }
        })
        sockets[sid] = ws
    }

    private fun wsEvent(sid: Int, kind: String, data: String? = null, code: Int? = null, reason: String? = null) {
        call("ws", JsonPrimitive(sid), JsonPrimitive(kind), data?.let { JsonPrimitive(it) } ?: JsonNull, code?.let { JsonPrimitive(it) } ?: JsonNull, reason?.let { JsonPrimitive(it) } ?: JsonNull)
    }

    // ---------------------------------------------------------------- pictures

    private fun fileResponse(path: String): WebResourceResponse {
        val spaceId = path.substringBefore('/').toLongOrNull() ?: return notFound()
        val rest = path.substringAfter('/', "")
        if (rest.isEmpty() || rest.split('/').any { it == ".." }) return notFound()
        val encoded = rest.split('/').joinToString("/") { Uri.encode(it) }
        val key = sha1("$spaceId/$rest")
        val body = File(filesDir, key)
        val meta = File(filesDir, "$key.meta")
        val cachedType = meta.takeIf { it.exists() }?.readLines()
        val etag = cachedType?.getOrNull(1)?.takeIf { it.isNotBlank() && body.exists() }
        try {
            api.file(spaceId, encoded, etag).use { res ->
                when {
                    res.code == 304 && body.exists() -> return cached(body, cachedType?.firstOrNull())
                    res.isSuccessful -> {
                        val bytes = res.body.bytes()
                        val type = res.header("Content-Type")?.substringBefore(';') ?: guessType(rest)
                        body.writeBytes(bytes)
                        meta.writeText("$type\n${res.header("ETag") ?: ""}\n")
                        return WebResourceResponse(type, null, ByteArrayInputStream(bytes))
                    }
                    else -> if (res.code == 404) return notFound()
                }
            }
        } catch (e: Exception) {
            if (e !is java.io.IOException && e !is ApiException) Log.w(TAG, "picture failed", e)
        }
        return if (body.exists()) cached(body, cachedType?.firstOrNull()) else notFound()
    }

    private fun cached(f: File, type: String?) = WebResourceResponse(type ?: guessType(f.name), null, f.inputStream())

    private fun notFound() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    private fun guessType(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "gif" -> "image/gif"
        "webp" -> "image/webp"
        "svg" -> "image/svg+xml"
        "avif" -> "image/avif"
        "heic" -> "image/heic"
        else -> "application/octet-stream"
    }

    private fun sha1(s: String): String = MessageDigest.getInstance("SHA-1").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }

    companion object {
        const val HOST = "appassets.androidplatform.net"
        private const val TAG = "DogEarEditor"

        fun str(v: String?): JsonElement = v?.let { JsonPrimitive(it) } ?: JsonNull
        fun num(v: Long): JsonElement = JsonPrimitive(v)
        fun bool(v: Boolean): JsonElement = JsonPrimitive(v)

        @Suppress("unused")
        private fun JsonObject.long(k: String) = this[k]?.jsonPrimitive?.longOrNull
    }
}

package io.github.au12.dogear.data

import android.content.Context
import io.github.au12.dogear.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.serializer
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.source
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resumeWithException

val json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = true
    coerceInputValues = true
}

/** The server said no (status and its message), or couldn't be reached (status 0). */
class ApiException(val status: Int, message: String, val code: String? = null) : IOException(message) {
    val offline get() = status == 0 || status == 502 || status == 503 || status == 504
}

/** Session cookies, kept in the app's private storage (never backed up). */
class CookieStore(context: Context) : CookieJar {
    @Serializable
    private data class Saved(val url: String, val header: String)

    private val file = File(context.noBackupFilesDir, "cookies.json")
    private val cookies = mutableListOf<Cookie>()

    init {
        runCatching {
            if (file.exists()) {
                val saved = json.decodeFromString(ListSerializer(Saved.serializer()), file.readText())
                for (s in saved) {
                    val url = s.url.toHttpUrlOrNull() ?: continue
                    Cookie.parse(url, s.header)?.let { cookies += it }
                }
            }
        }
    }

    @Synchronized
    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        for (c in cookies) {
            this.cookies.removeAll { it.name == c.name && it.domain == c.domain && it.path == c.path }
            if (c.expiresAt > System.currentTimeMillis()) this.cookies += c
        }
        persist(url)
    }

    @Synchronized
    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        val now = System.currentTimeMillis()
        cookies.removeAll { it.expiresAt <= now }
        return cookies.filter { it.matches(url) }
    }

    @Synchronized
    fun clear() {
        cookies.clear()
        file.delete()
    }

    @Synchronized
    fun header(url: HttpUrl): String = loadForRequest(url).joinToString("; ") { "${it.name}=${it.value}" }

    private fun persist(url: HttpUrl) {
        val base = url.newBuilder().encodedPath("/").query(null).build().toString()
        // Session cookies (no expiry) are kept too: the app is the browser here.
        val saved = cookies.map { Saved(base, it.toString()) }
        runCatching {
            val tmp = File(file.path + ".tmp")
            tmp.writeText(json.encodeToString(ListSerializer(Saved.serializer()), saved))
            tmp.renameTo(file)
        }
    }
}

class Api(context: Context, private val cookieStore: CookieStore) {
    @Volatile var server: HttpUrl? = null
    @Volatile var csrf: String? = null

    /** Called when the server says the session is over. */
    var onSignedOut: (() -> Unit)? = null

    val http: OkHttpClient = OkHttpClient.Builder()
        .cookieJar(cookieStore)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .cache(okhttp3.Cache(File(context.cacheDir, "http"), 64L * 1024 * 1024))
        .build()

    val userAgent = "DogEar-Android/${BuildConfig.VERSION_NAME} (Android ${android.os.Build.VERSION.RELEASE})"

    fun url(path: String): HttpUrl {
        val base = server ?: throw ApiException(0, "No server set")
        return base.resolve(path) ?: throw ApiException(400, "Bad address")
    }

    /** The server's own origin, which the live connection must present. */
    fun origin(): String {
        val s = server ?: return ""
        val port = if (s.port == HttpUrl.defaultPort(s.scheme)) "" else ":${s.port}"
        return "${s.scheme}://${s.host}$port"
    }

    fun cookieHeader(): String = server?.let { cookieStore.header(it) } ?: ""

    fun clearCookies() = cookieStore.clear()

    private fun request(method: String, path: String, body: RequestBody? = null): Request {
        val b = Request.Builder()
            .url(url(path))
            .header("X-Requested-With", "dogear")
            .header("User-Agent", userAgent)
            .header("Accept", "application/json")
            .method(method, body ?: if (method == "GET" || method == "HEAD") null else ByteArray(0).toRequestBody())
        csrf?.let { b.header("X-DogEar-CSRF", it) }
        if (method == "GET") b.header("Cache-Control", "no-store")
        return b.build()
    }

    suspend fun <T> call(method: String, path: String, body: JsonElement? = null, ser: KSerializer<T>, timeoutMs: Long = 0): T = withContext(Dispatchers.IO) {
        val rb = body?.let { json.encodeToString(JsonElement.serializer(), it).toRequestBody(JSON) }
        val req = request(method, path, rb)
        val client = if (timeoutMs > 0) http.newBuilder().callTimeout(timeoutMs, TimeUnit.MILLISECONDS).build() else http
        val res = try {
            client.newCall(req).await()
        } catch (e: IOException) {
            if (e is ApiException) throw e
            throw ApiException(0, "Can't reach the server")
        }
        res.use { r ->
            val text = r.body.string()
            if (!r.isSuccessful) {
                val err = runCatching { json.decodeFromString(ErrorBody.serializer(), text) }.getOrNull()
                if (r.code == 401 && err?.code == "signed-out") onSignedOut?.invoke()
                throw ApiException(r.code, err?.error ?: if (r.code >= 500) "The server had a problem" else (r.message.ifBlank { "Request failed (${r.code})" }), err?.code)
            }
            json.decodeFromString(ser, text.ifBlank { "null" })
        }
    }

    suspend inline fun <reified T> get(path: String): T = call("GET", path, null, serializer())
    suspend inline fun <reified T> post(path: String, body: JsonElement? = null, timeoutMs: Long = 0): T = call("POST", path, body ?: JsonObject(emptyMap()), serializer(), timeoutMs)
    suspend inline fun <reified T> patch(path: String, body: JsonElement): T = call("PATCH", path, body, serializer())
    suspend inline fun <reified T> put(path: String, body: JsonElement): T = call("PUT", path, body, serializer())
    suspend inline fun <reified T> delete(path: String): T = call("DELETE", path, null, serializer())

    // ---------------------------------------------------------------- endpoints

    suspend fun authState(): AuthState = get<AuthState>("/api/auth/state").also { csrf = it.csrf }

    suspend fun login(username: String, password: String): LoginResult =
        post<LoginResult>("/api/auth/login", buildJsonObject { put("username", username); put("password", password) }).also { csrf = it.csrf }

    suspend fun mfa(code: String, recovery: Boolean): LoginResult =
        post<LoginResult>("/api/auth/mfa", buildJsonObject { put("code", code); put("recovery", recovery) }).also { csrf = it.csrf }

    /** First run: the setup code from the container log makes the first (admin) account. */
    suspend fun setup(code: String, displayName: String, username: String, password: String): LoginResult =
        post<LoginResult>("/api/setup", buildJsonObject { put("code", code); put("displayName", displayName); put("username", username); put("password", password) }).also { csrf = it.csrf }

    suspend fun inviteInfo(token: String): InviteInfo = get("/api/invite/${java.net.URLEncoder.encode(token, "UTF-8")}")

    /** An invite or password-reset link: choose a password (and, for an invite, a name). */
    suspend fun acceptInvite(token: String, password: String, displayName: String): LoginResult =
        post<LoginResult>("/api/invite", buildJsonObject { put("token", token); put("password", password); put("displayName", displayName) }).also { csrf = it.csrf }

    suspend fun logout() {
        runCatching { post<JsonElement>("/api/auth/logout") }
        csrf = null
        clearCookies()
    }

    suspend fun sync(since: Long, epoch: Long): SyncResponse = get("/api/sync?since=$since&epoch=$epoch")

    suspend fun ysync(items: List<YItemIn>): YSyncResponse =
        call("POST", "/api/ysync", json.encodeToJsonElement(Wrapper.serializer(), Wrapper(items)), YSyncResponse.serializer(), 90_000)

    @Serializable
    private data class Wrapper(val items: List<YItemIn>)

    suspend fun upload(noteId: String, name: String, mime: String, bytes: ByteArray): Attachment =
        uploadPart(noteId, name, bytes.toRequestBody((mime.ifBlank { "application/octet-stream" }).toMediaType()))

    /** A file streamed from wherever it is (a big one needn't fit in memory). */
    suspend fun uploadStream(noteId: String, name: String, mime: String, size: Long, open: () -> java.io.InputStream): Attachment =
        uploadPart(noteId, name, object : RequestBody() {
            override fun contentType() = mime.ifBlank { "application/octet-stream" }.toMediaType()
            override fun contentLength() = if (size >= 0) size else -1
            override fun writeTo(sink: okio.BufferedSink) {
                open().use { input -> sink.writeAll(input.source()) }
            }
        })

    private suspend fun uploadPart(noteId: String, name: String, part: RequestBody): Attachment = withContext(Dispatchers.IO) {
        val body = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("file", name, part)
            .build()
        val res = try {
            // Big files over a phone connection take a while.
            http.newBuilder().writeTimeout(5, TimeUnit.MINUTES).readTimeout(5, TimeUnit.MINUTES).build()
                .newCall(request("POST", "/api/notes/$noteId/attachments", body)).await()
        } catch (e: IOException) {
            throw ApiException(0, "Can't reach the server")
        }
        res.use { r ->
            val text = r.body.string()
            if (!r.isSuccessful) {
                val err = runCatching { json.decodeFromString(ErrorBody.serializer(), text) }.getOrNull()
                throw ApiException(r.code, err?.error ?: "Upload failed (${r.code})", err?.code)
            }
            json.decodeFromString(Attachment.serializer(), text)
        }
    }

    /** Every picture and file in the notes on this account. 404 from a server older than 1.5.2. */
    suspend fun offlineFiles(): List<OfflineFile> = get<OfflineFiles>("/api/offline-files").files

    /**
     * A file from a note, by its path in the space (not URL-encoded). FileStore keeps it, so it
     * stays out of the HTTP cache.
     */
    fun file(spaceId: Long, path: String): Response {
        val u = url("/api/files/$spaceId/").newBuilder().addEncodedPathSegments(path.split('/').joinToString("/") { android.net.Uri.encode(it) }).build()
        val req = Request.Builder().url(u).header("X-Requested-With", "dogear").header("User-Agent", userAgent).header("Cache-Control", "no-store")
        return http.newCall(req.build()).execute()
    }

    companion object {
        val JSON = "application/json; charset=utf-8".toMediaType()

        /**
         * "notes.example.com" → https://notes.example.com/ ; keeps http:// only for addresses on the
         * home network. Anything else goes over https even when typed with http://, since a plain-http
         * sign-in sends the password and the session over the internet for anyone on the way to read.
         */
        fun normalizeServer(input: String): HttpUrl? {
            var s = input.trim().trimEnd('/')
            if (s.isEmpty()) return null
            if (!s.contains("://")) {
                val authority = s.substringBefore('/')
                val host = if (authority.startsWith("[")) authority.substringAfter('[').substringBefore(']') else authority.substringBefore(':')
                s = (if (isHomeHost(host)) "http://" else "https://") + s
            }
            var u = "$s/".toHttpUrlOrNull() ?: return null
            if (u.scheme != "http" && u.scheme != "https") return null
            if (u.scheme == "http" && !isHomeHost(u.host)) u = u.newBuilder().scheme("https").port(if (u.port == 80) 443 else u.port).build()
            return u.newBuilder().query(null).fragment(null).build()
        }

        /** An address on the home network (or a tailnet), where plain http is acceptable. */
        fun isHomeHost(raw: String): Boolean {
            val host = raw.lowercase().removePrefix("[").removeSuffix("]")
            if (host == "localhost" || listOf(".local", ".lan", ".home.arpa", ".internal", ".localhost").any { host.endsWith(it) }) return true
            if (!host.contains('.') && !host.contains(':')) return host.isNotEmpty() // a bare name like "unraid"
            val v4 = Regex("""^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$""").find(host)
            if (v4 != null) {
                val (a, b) = v4.destructured.let { it.component1().toInt() to it.component2().toInt() }
                return a == 10 || a == 127 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 169 && b == 254) || (a == 100 && b in 64..127)
            }
            if (host.contains(':')) return host == "::1" || host.startsWith("fd") || host.startsWith("fc") || host.startsWith("fe80:")
            return false
        }
    }
}

suspend fun Call.await(): Response = suspendCancellableCoroutine { cont ->
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) {
            if (!cont.isCancelled) cont.resumeWithException(e)
        }

        override fun onResponse(call: Call, response: Response) {
            cont.resume(response) { _, _, _ -> response.close() }
        }
    })
    cont.invokeOnCancellation { runCatching { cancel() } }
}

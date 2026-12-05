package io.github.au12.dogear.data

import android.content.Context
import android.util.Base64
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Request
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources
import java.security.SecureRandom
import java.text.Normalizer

enum class Stage { LOADING, SIGNED_OUT, MFA, ENROLL, READY }

data class SyncState(
    /** The server answered the last time we asked. */
    val reachable: Boolean = true,
    val syncing: Boolean = false,
    /** Changes made here that the server hasn't got yet. */
    val pending: Int = 0,
    val lastSyncedMs: Long = 0,
)

/** A change made on the phone, sent in order when the server can be reached. */
@Serializable
data class Op(
    val kind: String,
    val id: String,
    val folderId: String? = null,
    val parentId: String? = null,
    val title: String? = null,
    val name: String? = null,
    val prefs: JsonObject? = null,
    val fallback: Boolean = false,
)

/**
 * The phone's copy of everything, and keeping it in step with the server. Works the same
 * way as the web app's offline mode: notebooks and notes come from /api/sync, changes go
 * out through an ordered outbox, note text syncs through /api/ysync (whole states, which the
 * editor merges), and the open note edits live.
 */
class Repo(private val context: Context, val prefs: Prefs, val db: Db, val api: Api) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val stage = MutableStateFlow(Stage.LOADING)
    val me = MutableStateFlow<User?>(null)
    val folders = MutableStateFlow<Map<String, Folder>>(emptyMap())
    val notes = MutableStateFlow<Map<String, Note>>(emptyMap())
    val people = MutableStateFlow<Map<Long, Person>>(emptyMap())
    val sharesOut = MutableStateFlow<List<ShareOut>>(emptyList())
    val sharesIn = MutableStateFlow<List<ShareIn>>(emptyList())
    val sync = MutableStateFlow(SyncState())
    val messages = MutableSharedFlow<String>(extraBufferCapacity = 16)
    /** Notes whose text changed on the phone (for previews of notes edited offline). */
    val localTexts = MutableStateFlow<Map<String, String>>(emptyMap())

    var trashDays = 30
        private set
    var serverVersion = ""
        private set
    var signInError: String? = null

    /** The note open in the editor: its text syncs live, not here. */
    @Volatile var openNoteId: String? = null
    /** A note made on the phone reached the server (the editor can go live). */
    var onNoteOnServer: ((String) -> Unit)? = null

    private var cursor = 0L
    private var epoch = 0L
    private val pullLock = Mutex()
    private val outboxLock = Mutex()
    private val docLock = Mutex()
    private var events: EventSource? = null
    private var eventsJob: Job? = null
    @Volatile private var foreground = false

    init {
        api.onSignedOut = { scope.launch { sessionEnded() } }
    }

    // ---------------------------------------------------------------- start, sign in, sign out

    fun start() {
        val server = prefs.server?.toHttpUrlOrNull()
        if (server == null) {
            stage.value = Stage.SIGNED_OUT
            return
        }
        api.server = server
        loadLocal()
        scope.launch { checkSession() }
    }

    private fun loadLocal() {
        folders.value = db.allJson("folders").mapNotNull { runCatching { json.decodeFromString(Folder.serializer(), it) }.getOrNull() }.associateBy { it.id }
        notes.value = db.allJson("notes").mapNotNull { runCatching { json.decodeFromString(Note.serializer(), it) }.getOrNull() }.associateBy { it.id }
        me.value = db.meta("me")?.let { runCatching { json.decodeFromString(User.serializer(), it) }.getOrNull() }
        cursor = db.meta("cursor")?.toLongOrNull() ?: 0
        epoch = db.meta("epoch")?.toLongOrNull() ?: 0
        people.value = db.meta("people")?.let { runCatching { json.decodeFromString(ListSerializer(Person.serializer()), it) }.getOrNull() }?.associateBy { it.id } ?: emptyMap()
        sharesOut.value = db.meta("sharesOut")?.let { runCatching { json.decodeFromString(ListSerializer(ShareOut.serializer()), it) }.getOrNull() } ?: emptyList()
        sharesIn.value = db.meta("sharesIn")?.let { runCatching { json.decodeFromString(ListSerializer(ShareIn.serializer()), it) }.getOrNull() } ?: emptyList()
        trashDays = db.meta("trashDays")?.toIntOrNull() ?: 30
        if (me.value != null && folders.value.isNotEmpty()) stage.value = Stage.READY
        refreshPending()
    }

    private suspend fun checkSession() {
        try {
            val st = api.authState()
            trashDays = st.trashDays
            serverVersion = st.version
            db.setMeta("trashDays", st.trashDays.toString())
            when (st.session) {
                "full" -> {
                    val u = st.user ?: throw ApiException(401, "Signed out")
                    becomeUser(u)
                    stage.value = Stage.READY
                    startSync()
                }
                "mfa" -> stage.value = Stage.MFA
                "enroll" -> stage.value = Stage.ENROLL
                else -> stage.value = Stage.SIGNED_OUT
            }
        } catch (e: ApiException) {
            if (e.offline && me.value != null) {
                // Offline: work from what's on the phone.
                stage.value = Stage.READY
                sync.update { it.copy(reachable = false) }
                scheduleWork(context)
            } else {
                if (e.offline) signInError = "Can't reach your DogEar server."
                stage.value = Stage.SIGNED_OUT
            }
        }
    }

    private fun becomeUser(u: User) {
        val prev = me.value
        if (prev != null && prev.id != u.id) wipeLocal()
        me.value = u
        db.setMeta("me", json.encodeToString(User.serializer(), u))
    }

    /** Signs in. Returns null when done, else what's next ("mfa", "enroll") or an error message. */
    suspend fun signIn(serverInput: String, username: String, password: String): String? {
        val url = Api.normalizeServer(serverInput) ?: return "That doesn't look like a web address."
        val changedServer = prefs.server != null && prefs.server != url.toString()
        api.server = url
        return try {
            if (changedServer) {
                api.clearCookies()
                wipeLocal()
            }
            val r = api.login(username.trim(), password)
            prefs.server = url.toString()
            prefs.lastUsername = username.trim()
            when (r.next) {
                "mfa" -> { stage.value = Stage.MFA; "mfa" }
                "enroll" -> { stage.value = Stage.ENROLL; "enroll" }
                else -> { finishSignIn(); null }
            }
        } catch (e: ApiException) {
            when {
                e.status == 0 -> "Can't reach $url. Check the address and that your phone can reach it."
                e.status == 404 -> "There's no DogEar server at $url."
                else -> e.message
            }
        }
    }

    suspend fun secondStep(code: String, recovery: Boolean): String? = try {
        val r = api.mfa(code.trim().replace(" ", ""), recovery)
        if (r.next == "enroll") {
            stage.value = Stage.ENROLL
            "enroll"
        } else {
            finishSignIn()
            r.recoveryCodesLeft?.let { if (it <= 3) messages.tryEmit("You have $it recovery codes left. Make new ones in Settings on the web.") }
            null
        }
    } catch (e: ApiException) {
        if (e.code == "signed-out") stage.value = Stage.SIGNED_OUT
        if (e.status == 0) "Can't reach the server." else e.message
    }

    private suspend fun finishSignIn() {
        val st = api.authState()
        trashDays = st.trashDays
        serverVersion = st.version
        val u = st.user ?: throw ApiException(401, "Signed out")
        becomeUser(u)
        stage.value = Stage.READY
        startSync()
    }

    suspend fun signOut() {
        stopEvents()
        api.logout()
        wipeLocal()
        me.value = null
        prefs.clearAccount()
        cancelWork(context)
        stage.value = Stage.SIGNED_OUT
    }

    private suspend fun sessionEnded() {
        if (stage.value != Stage.READY) return
        stopEvents()
        signInError = "You were signed out. Sign in again; nothing on this phone was lost."
        stage.value = Stage.SIGNED_OUT
    }

    private fun wipeLocal() {
        db.wipe()
        cursor = 0
        epoch = 0
        folders.value = emptyMap()
        notes.value = emptyMap()
        people.value = emptyMap()
        sharesIn.value = emptyList()
        sharesOut.value = emptyList()
        localTexts.value = emptyMap()
        refreshPending()
    }

    // ---------------------------------------------------------------- syncing

    private fun startSync() {
        scheduleWork(context)
        scope.launch { syncOnce() }
        if (foreground) startEvents()
    }

    fun setForeground(on: Boolean) {
        foreground = on
        if (stage.value != Stage.READY) return
        if (on) {
            startEvents()
            scope.launch { syncOnce() }
        } else stopEvents()
    }

    private var soonJob: Job? = null
    fun syncSoon(delayMs: Long = 200) {
        soonJob?.cancel()
        soonJob = scope.launch {
            delay(delayMs)
            syncOnce()
        }
    }

    suspend fun syncOnce() {
        if (stage.value != Stage.READY || me.value == null) return
        processOutbox()
        pull()
        docSync()
    }

    suspend fun pull() = pullLock.withLock {
        sync.update { it.copy(syncing = true) }
        try {
            val res = api.sync(cursor, epoch)
            apply(res)
            sync.update { it.copy(reachable = true, lastSyncedMs = System.currentTimeMillis()) }
        } catch (e: ApiException) {
            if (e.offline) sync.update { it.copy(reachable = false) } else Log.w(TAG, "sync failed: ${e.message}")
        } finally {
            sync.update { it.copy(syncing = false) }
        }
    }

    private fun apply(res: SyncResponse) {
        val pendingTargets = db.outboxTargets()
        val curFolders = folders.value
        val curNotes = notes.value
        val nextFolders = if (res.full) curFolders.filterValues { it.local }.toMutableMap() else curFolders.toMutableMap()
        val nextNotes = if (res.full) curNotes.filterValues { it.local }.toMutableMap() else curNotes.toMutableMap()
        for (id in res.removedFolders) if (id !in pendingTargets) nextFolders.remove(id)
        for (id in res.removedNotes) if (id !in pendingTargets) nextNotes.remove(id)
        for (f in res.folders) if (f.id !in pendingTargets || f.id !in curFolders) nextFolders[f.id] = f
        for (n in res.notes) {
            val mine = curNotes[n.id]
            nextNotes[n.id] = if (n.id in pendingTargets && mine != null) n.copy(title = mine.title, folderId = mine.folderId, path = mine.path) else n
        }
        // A full answer drops notes that are gone; keep their unsent text out of harm's way.
        if (res.full) for (id in curNotes.keys - nextNotes.keys) if (db.docMeta(id)?.dirty != true) db.removeDoc(id)
        for (id in res.removedNotes) if (id !in pendingTargets && db.docMeta(id)?.dirty != true) db.removeDoc(id)
        folders.value = nextFolders
        notes.value = nextNotes
        people.value = res.people.associateBy { it.id }
        sharesOut.value = res.sharesOut
        sharesIn.value = res.sharesIn
        cursor = res.cursor
        epoch = res.epoch
        db.replaceAll("folders", nextFolders.mapValues { json.encodeToString(Folder.serializer(), it.value) })
        db.replaceAll("notes", nextNotes.mapValues { json.encodeToString(Note.serializer(), it.value) })
        db.setMeta("cursor", cursor.toString())
        db.setMeta("epoch", epoch.toString())
        db.setMeta("people", json.encodeToString(ListSerializer(Person.serializer()), res.people))
        db.setMeta("sharesOut", json.encodeToString(ListSerializer(ShareOut.serializer()), res.sharesOut))
        db.setMeta("sharesIn", json.encodeToString(ListSerializer(ShareIn.serializer()), res.sharesIn))
    }

    /** Sends note text changed here, and fetches note text changed elsewhere. */
    suspend fun docSync() = docLock.withLock {
        if (me.value == null) return@withLock
        val metas = db.allDocMeta()
        val keepAll = prefs.keepAll.value
        val ids = notes.value.values.filter { n ->
            if (n.local || n.id == openNoteId) return@filter false
            val d = metas[n.id]
            (d != null && (d.dirty || d.rev < n.rev)) || (d == null && keepAll)
        }.sortedByDescending { it.updatedMs }.map { it.id }
        for (chunk in ids.chunked(20)) {
            val versions = HashMap<String, Long>()
            val items = chunk.map { id ->
                val d = metas[id]
                val note = notes.value[id]
                val send = d != null && d.dirty && note?.writable == true
                if (d != null) versions[id] = d.version
                YItemIn(id, update = if (send) b64(db.state(id) ?: EMPTY_STATE) else null, full = true)
            }
            val res = try {
                api.ysync(items)
            } catch (e: ApiException) {
                if (e.offline) sync.update { it.copy(reachable = false) }
                break
            }
            for (item in res.items) {
                if (item.error != null) {
                    if ((item.error == "gone" || item.error == "forbidden") && db.docMeta(item.id)?.dirty != true) db.removeDoc(item.id)
                    continue
                }
                val update = item.update ?: continue
                if (item.id == openNoteId) continue
                db.saveFromServer(item.id, unb64(update), item.text, item.rev ?: 0, versions[item.id])
            }
        }
        refreshTexts()
        refreshPending()
    }

    // ---------------------------------------------------------------- the outbox

    private fun enqueue(op: Op) {
        // Consecutive renames of the same thing go as one.
        if (op.kind == "updateNote" || op.kind == "updateFolder" || op.kind == "prefs") {
            val last = db.outbox().lastOrNull()
            val prev = last?.let { runCatching { json.decodeFromString(Op.serializer(), it.json) }.getOrNull() }
            if (prev != null && prev.kind == op.kind && prev.id == op.id && !outboxLock.isLocked) {
                val merged = prev.copy(
                    folderId = op.folderId ?: prev.folderId,
                    parentId = op.parentId ?: prev.parentId,
                    title = op.title ?: prev.title,
                    name = op.name ?: prev.name,
                    prefs = op.prefs ?: prev.prefs,
                )
                db.replaceOp(last.seq, json.encodeToString(Op.serializer(), merged))
                kick()
                return
            }
        }
        db.addOp(op.id, json.encodeToString(Op.serializer(), op))
        kick()
    }

    private fun kick() {
        refreshPending()
        scope.launch { processOutbox() }
        enqueueSync(context)
    }

    suspend fun processOutbox() {
        if (me.value == null || stage.value != Stage.READY) return
        var needFullPull = false
        outboxLock.withLock {
            while (true) {
                val next = db.outbox().firstOrNull() ?: break
                val op = runCatching { json.decodeFromString(Op.serializer(), next.json) }.getOrNull()
                if (op == null) {
                    db.removeOp(next.seq)
                    continue
                }
                try {
                    send(op)
                    db.removeOp(next.seq)
                    sync.update { it.copy(reachable = true) }
                } catch (e: ApiException) {
                    if (e.offline) {
                        sync.update { it.copy(reachable = false) }
                        break
                    }
                    if (e.status == 401) break
                    val root = myRoot()
                    if (op.kind == "createNote" && !op.fallback && (e.status == 403 || e.status == 404) && root != null) {
                        db.replaceOp(next.seq, json.encodeToString(Op.serializer(), op.copy(folderId = root.id, fallback = true)))
                        messages.tryEmit("A note couldn't go where you put it, so it's in your top level.")
                        continue
                    }
                    db.removeOp(next.seq)
                    messages.tryEmit(e.message ?: "A change couldn't be saved")
                    needFullPull = true
                }
            }
        }
        refreshPending()
        if (needFullPull) epoch = -1
        if (db.outbox().isEmpty()) scope.launch { pull() }
    }

    private suspend fun send(op: Op) {
        when (op.kind) {
            "createNote" -> {
                val state = db.state(op.id) ?: EMPTY_STATE
                val n = api.post<Note>("/api/notes", buildJsonObject {
                    put("id", op.id)
                    put("folderId", op.folderId)
                    put("title", op.title)
                    put("state", b64(state))
                })
                val cur = notes.value[op.id]
                upsertNote(n.copy(title = if (cur != null && cur.title != op.title) cur.title else n.title, local = false))
                // What was sent is on the server now; later edits are still to send.
                db.docMeta(op.id)?.let { d -> if (db.state(op.id)?.contentEquals(state) == true) db.saveFromServer(op.id, state, d.text, n.rev, d.version) }
                if (openNoteId == op.id) onNoteOnServer?.invoke(op.id)
            }
            "updateNote" -> {
                val n = api.patch<Note>("/api/notes/${op.id}", buildJsonObject {
                    op.title?.let { put("title", it) }
                    op.folderId?.let { put("folderId", it) }
                })
                upsertNote(n)
            }
            "trashNote" -> api.delete<JsonElement>("/api/notes/${op.id}")
            "createFolder" -> {
                val f = api.post<Folder>("/api/folders", buildJsonObject {
                    put("id", op.id)
                    put("parentId", op.parentId)
                    put("name", op.name)
                })
                upsertFolder(f.copy(local = false))
            }
            "updateFolder" -> {
                val f = api.patch<Folder>("/api/folders/${op.id}", buildJsonObject {
                    op.name?.let { put("name", it) }
                    op.parentId?.let { put("parentId", it) }
                })
                upsertFolder(f)
                scope.launch { pull() }
            }
            "trashFolder" -> api.delete<JsonElement>("/api/folders/${op.id}")
            "prefs" -> {
                val u = api.patch<User>("/api/me", buildJsonObject { put("prefs", op.prefs ?: JsonObject(emptyMap())) })
                me.value = u
                db.setMeta("me", json.encodeToString(User.serializer(), u))
            }
        }
    }

    private fun upsertNote(n: Note) {
        notes.update { it + (n.id to n) }
        db.put("notes", n.id, json.encodeToString(Note.serializer(), n))
    }

    private fun upsertFolder(f: Folder) {
        folders.update { it + (f.id to f) }
        db.put("folders", f.id, json.encodeToString(Folder.serializer(), f))
    }

    fun refreshPending() {
        val n = db.outbox().size + db.dirtyDocCount()
        sync.update { it.copy(pending = n) }
    }

    private fun refreshTexts() {
        localTexts.value = db.docTexts()
    }

    // ---------------------------------------------------------------- live updates (server-sent events)

    private fun startEvents() {
        if (events != null || stage.value != Stage.READY) return
        val req = try {
            Request.Builder().url(api.url("/api/events")).header("User-Agent", api.userAgent).header("Accept", "text/event-stream").build()
        } catch (e: ApiException) {
            return
        }
        events = EventSources.createFactory(api.http.newBuilder().readTimeout(0, java.util.concurrent.TimeUnit.MILLISECONDS).build()).newEventSource(req, object : EventSourceListener() {
            override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
                when (type) {
                    "hello" -> {
                        sync.update { it.copy(reachable = true) }
                        scope.launch { processOutbox(); pull(); docSync() }
                    }
                    "changed" -> syncSoon(150)
                    "signed-out" -> scope.launch { sessionEnded() }
                }
            }

            override fun onFailure(eventSource: EventSource, t: Throwable?, response: Response?) {
                events = null
                if (response?.code == 401) {
                    scope.launch { sessionEnded() }
                    return
                }
                sync.update { it.copy(reachable = false) }
                if (foreground) {
                    eventsJob?.cancel()
                    eventsJob = scope.launch {
                        delay(5_000)
                        if (foreground) startEvents()
                    }
                }
            }

            override fun onClosed(eventSource: EventSource) {
                events = null
                if (foreground) {
                    eventsJob?.cancel()
                    eventsJob = scope.launch {
                        delay(2_000)
                        if (foreground) startEvents()
                    }
                }
            }
        })
    }

    private fun stopEvents() {
        eventsJob?.cancel()
        events?.cancel()
        events = null
    }

    /** The network came back. */
    fun online() {
        if (stage.value != Stage.READY) return
        if (foreground) startEvents()
        syncSoon(500)
    }

    // ---------------------------------------------------------------- notebooks

    fun myRoot(): Folder? {
        val id = me.value?.id ?: return null
        return folders.value.values.firstOrNull { it.spaceId == id && it.parentId == null }
    }

    /** Notebooks at the top: mine, then ones shared with me. */
    fun topFolders(): List<Folder> {
        val all = folders.value
        val root = myRoot()
        val mine = all.values.filter { it.parentId == root?.id && root != null }
        val shared = all.values.filter { it.parentId != null && it.parentId !in all && it.spaceId != me.value?.id }
        return mine.sortedBy { it.name.lowercase() } + shared.sortedBy { it.name.lowercase() }
    }

    fun children(id: String): List<Folder> = folders.value.values.filter { it.parentId == id }.sortedBy { it.name.lowercase() }

    fun ownerName(spaceId: Long): String? = if (spaceId == me.value?.id) null else people.value[spaceId]?.displayName

    fun canWrite(folderId: String): Boolean = folders.value[folderId]?.access.let { it == "owner" || it == "write" }

    // ---------------------------------------------------------------- note text for the editor

    data class DocForEditor(val state: ByteArray?, val pending: List<ByteArray>, val dirty: Boolean, val hasCopy: Boolean)

    fun docForEditor(id: String): DocForEditor {
        val meta = db.docMeta(id)
        return DocForEditor(db.state(id), db.pending(id), meta?.dirty == true, meta != null && db.state(id) != null)
    }

    /** Fetches a note's text now (opening a note that isn't on the phone yet). */
    suspend fun fetchDoc(id: String): Boolean {
        val res = try {
            api.ysync(listOf(YItemIn(id, null, true)))
        } catch (e: ApiException) {
            return false
        }
        val item = res.items.firstOrNull() ?: return false
        val update = item.update ?: return false
        db.saveFromServer(id, unb64(update), item.text, item.rev ?: 0, db.docMeta(id)?.version)
        return true
    }

    fun saveFromEditor(id: String, stateB64: String, text: String, dirty: Boolean) {
        db.saveFromEditor(id, unb64(stateB64), text, dirty)
        localTexts.update { it + (id to text) }
        refreshPending()
        if (dirty) enqueueSync(context)
    }

    // ---------------------------------------------------------------- what the screens do

    private fun uniqueTitle(folderId: String, base: String, exceptId: String? = null): String {
        val taken = notes.value.values.filter { it.folderId == folderId && it.id != exceptId }.map { it.title.lowercase() }.toSet()
        var t = base
        var i = 2
        while (t.lowercase() in taken) t = "$base (${i++})"
        return t
    }

    private fun folderPath(parent: Folder?, name: String) = if (parent != null && parent.path.isNotEmpty()) "${parent.path}/$name" else name

    fun createNote(folderId: String?, title: String = ""): String {
        val folder = folderId?.let { folders.value[it] }?.takeIf { canWrite(it.id) } ?: myRoot() ?: throw IllegalStateException("No notebooks yet")
        val id = newId()
        val t = uniqueTitle(folder.id, safeName(title))
        val now = System.currentTimeMillis()
        upsertNote(Note(id = id, spaceId = folder.spaceId, folderId = folder.id, path = folderPath(folder, "$t.md"), title = t, createdMs = now, updatedMs = now, updatedBy = me.value?.id, rev = 0, writable = true, local = true))
        enqueue(Op("createNote", id, folderId = folder.id, title = t))
        return id
    }

    fun renameNote(id: String, raw: String) {
        val n = notes.value[id] ?: return
        val t = uniqueTitle(n.folderId, safeName(raw, n.title), id)
        if (t == n.title) return
        upsertNote(n.copy(title = t, path = folderPath(folders.value[n.folderId], "$t.md")))
        if (n.local) {
            val create = db.outbox().firstOrNull { runCatching { json.decodeFromString(Op.serializer(), it.json) }.getOrNull()?.let { o -> o.kind == "createNote" && o.id == id } == true }
            if (create != null && !outboxLock.isLocked) {
                val o = json.decodeFromString(Op.serializer(), create.json)
                db.replaceOp(create.seq, json.encodeToString(Op.serializer(), o.copy(title = t)))
                return
            }
        }
        enqueue(Op("updateNote", id, title = t))
    }

    fun moveNote(id: String, folderId: String) {
        val n = notes.value[id] ?: return
        val f = folders.value[folderId] ?: return
        if (n.folderId == folderId) return
        val t = uniqueTitle(folderId, n.title, id)
        upsertNote(n.copy(folderId = folderId, spaceId = f.spaceId, title = t, path = folderPath(f, "$t.md")))
        enqueue(Op("updateNote", id, folderId = folderId))
    }

    fun trashNote(id: String) {
        notes.update { it - id }
        db.remove("notes", id)
        enqueue(Op("trashNote", id))
    }

    fun createFolder(parentId: String?, raw: String): String? {
        val parent = parentId?.let { folders.value[it] } ?: myRoot() ?: return null
        val taken = folders.value.values.filter { it.parentId == parent.id }.map { it.name.lowercase() }.toSet()
        val base = safeName(raw, "New notebook")
        var name = base
        var i = 2
        while (name.lowercase() in taken) name = "$base (${i++})"
        val id = newId()
        upsertFolder(Folder(id = id, spaceId = parent.spaceId, parentId = parent.id, path = folderPath(parent, name), name = name, access = if (parent.access == "read") "read" else parent.access, local = true))
        enqueue(Op("createFolder", id, parentId = parent.id, name = name))
        return id
    }

    fun renameFolder(id: String, raw: String) {
        val f = folders.value[id] ?: return
        val name = safeName(raw, f.name)
        if (name == f.name) return
        upsertFolder(f.copy(name = name, path = folderPath(f.parentId?.let { folders.value[it] }, name)))
        enqueue(Op("updateFolder", id, name = name))
    }

    fun trashFolder(id: String) {
        val f = folders.value[id] ?: return
        val drop = folders.value.values.filter { it.id == id || (it.spaceId == f.spaceId && it.path.startsWith("${f.path}/")) }.map { it.id }.toSet()
        folders.update { m -> m.filterKeys { it !in drop } }
        notes.update { m -> m.filterValues { it.folderId !in drop } }
        db.replaceAll("folders", folders.value.mapValues { json.encodeToString(Folder.serializer(), it.value) })
        db.replaceAll("notes", notes.value.mapValues { json.encodeToString(Note.serializer(), it.value) })
        enqueue(Op("trashFolder", id))
    }

    /** Dog-ears are DogEar's favourites: kept in the account, in order. */
    fun dogears(): List<String> = (me.value?.prefs?.get("dogears") as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content } ?: emptyList()

    fun setDogear(noteId: String, on: Boolean) {
        val u = me.value ?: return
        val list = dogears().filter { it != noteId }.toMutableList()
        if (on) list.add(0, noteId)
        val prefs = JsonObject(u.prefs + ("dogears" to JsonArray(list.take(300).map { JsonPrimitive(it) })))
        me.value = u.copy(prefs = prefs)
        db.setMeta("me", json.encodeToString(User.serializer(), me.value!!))
        enqueue(Op("prefs", "me", prefs = prefs))
    }

    // ---------------------------------------------------------------- online-only things

    suspend fun search(q: String): List<SearchHit> = api.get("/api/search?q=${java.net.URLEncoder.encode(q, "UTF-8")}")

    /** Search what's on the phone (offline). */
    fun searchLocal(q: String): List<SearchHit> {
        val words = q.lowercase().split(Regex("\\s+")).filter { it.isNotBlank() }
        if (words.isEmpty()) return emptyList()
        val texts = db.docTexts()
        return notes.value.values.mapNotNull { n ->
            val text = texts[n.id] ?: n.excerpt
            val hay = (n.title + "\n" + text).lowercase()
            if (!words.all { hay.contains(it) }) return@mapNotNull null
            val at = hay.indexOf(words.first()).coerceAtLeast(0)
            val start = (at - 40).coerceAtLeast(0)
            val snippet = (n.title + "\n" + text).substring(start, (at + 120).coerceAtMost(hay.length)).replace('\n', ' ')
            SearchHit(n.id, n.spaceId, n.folderId, n.title, n.updatedMs, snippet)
        }.sortedByDescending { it.updatedMs }.take(60)
    }

    suspend fun trash(): List<TrashItem> = api.get("/api/trash")
    suspend fun restore(id: String) {
        api.post<JsonElement>("/api/trash/$id/restore")
        pull()
    }
    suspend fun purge(id: String) {
        api.delete<JsonElement>("/api/trash/$id")
    }

    suspend fun upload(noteId: String, name: String, mime: String, bytes: ByteArray): Attachment = api.upload(noteId, name, mime, bytes)

    companion object {
        private const val TAG = "DogEar"
        /** A Yjs document with nothing in it. */
        val EMPTY_STATE = byteArrayOf(0, 0)
        private val random = SecureRandom()

        fun newId(): String {
            val b = ByteArray(12)
            random.nextBytes(b)
            return Base64.encodeToString(b, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        }

        fun b64(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)
        fun unb64(s: String): ByteArray = Base64.decode(s, Base64.DEFAULT)

        private val reserved = Regex("^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\\..*)?$", RegexOption.IGNORE_CASE)

        /** The same file-name rules as the web app (titles are file names). */
        fun safeName(input: String, fallback: String = "Untitled"): String {
            var s = Normalizer.normalize(input, Normalizer.Form.NFC)
            s = s.replace(Regex("[/\\\\|]"), " - ").replace(":", " -").replace(Regex("[*?\"<>]"), "").replace(Regex("[\\u0000-\\u001f\\u007f]"), "")
            s = s.replace(Regex("\\s+"), " ").trim()
            s = s.replace(Regex("^[.@#~$]+"), "").replace(Regex("[. ]+$"), "").trim()
            if (Regex("^_(attachments|resources)$", RegexOption.IGNORE_CASE).matches(s)) s = s.substring(1)
            while (s.toByteArray().size > 200) s = s.dropLast(1)
            s = s.replace(Regex("[. ]+$"), "").trim()
            if (s.isEmpty()) s = fallback
            if (reserved.matches(s)) s = "${s}_"
            return s
        }
    }
}

package io.github.au12.dogear

import android.app.Application
import androidx.work.Configuration
import androidx.work.WorkManager
import io.github.au12.dogear.data.Api
import io.github.au12.dogear.data.CookieStore
import io.github.au12.dogear.data.Db
import io.github.au12.dogear.data.FileStore
import io.github.au12.dogear.data.Note
import io.github.au12.dogear.data.OfflineFile
import io.github.au12.dogear.data.Prefs
import io.github.au12.dogear.data.Repo
import io.github.au12.dogear.data.Stage
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The phone's copy, end to end: signs in to a stand-in server, syncs, and then the server is
 * gone. Every note, picture and file has to be on the phone by then, opened before or not.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class OfflineTest {
    private val ctx = RuntimeEnvironment.getApplication()
    private lateinit var web: MockWebServer
    private lateinit var repo: Repo

    /** What the server has: file path → contents. */
    private val files = ConcurrentHashMap<String, ByteArray>()
    private val etags = ConcurrentHashMap<String, String>()
    private val noteIds = (1..45).map { "note-$it" }
    private val fetched = CopyOnWriteArrayList<String>()
    /** Answers to give instead, once each, by file path. */
    private val trouble = ConcurrentHashMap<String, MockResponse>()
    @Volatile private var brokenNote: String? = null
    @Volatile private var oldServer = false

    private fun put(path: String, size: Int, tag: String = "\"$size\"") {
        files[path] = ByteArray(size) { (it * 31 + path.length).toByte() }
        etags[path] = tag
    }

    private fun respond(r: RecordedRequest): MockResponse {
        val url = r.requestUrl!!
        val path = url.encodedPath
        fun body(s: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(s)
        return when {
            path == "/api/auth/login" -> body("""{"next":"done","csrf":"x"}""")
            path == "/api/auth/state" -> body("""{"session":"full","csrf":"x","version":"1.5.2","user":{"id":1,"username":"adam","displayName":"Adam"}}""")
            path == "/api/sync" -> body(
                """{"cursor":5,"epoch":1,"full":true,"folders":[{"id":"root","spaceId":1,"path":"","name":""}],"notes":[""" +
                    noteIds.joinToString(",") { """{"id":"$it","spaceId":1,"folderId":"root","path":"$it.md","title":"$it","rev":3,"size":10}""" } + "]}",
            )
            path == "/api/ysync" -> {
                val ids = Regex("\"id\":\"([^\"]+)\"").findAll(r.body.readUtf8()).map { it.groupValues[1] }.toList()
                if (brokenNote in ids) MockResponse().setResponseCode(500).setBody("{}")
                else body("""{"items":[""" + ids.joinToString(",") { """{"id":"$it","update":"AAA=","rev":3,"text":"text of $it"}""" } + "]}")
            }
            path == "/api/offline-files" ->
                if (oldServer) MockResponse().setResponseCode(404).setBody("""{"error":"Not found"}""")
                else body("""{"files":[""" + files.keys.joinToString(",") { """{"spaceId":1,"path":"$it","size":${files[it]!!.size},"etag":${etags[it]!!.replace("\"", "\\\"").let { t -> "\"$t\"" }}}""" } + "]}")
            path.startsWith("/api/files/1/") -> {
                val p = url.pathSegments.drop(3).joinToString("/")
                fetched += p
                trouble.remove(p)?.let { return it }
                val b = files[p] ?: return MockResponse().setResponseCode(404)
                MockResponse().setHeader("Content-Type", "application/octet-stream").setHeader("ETag", etags[p]!!).setBody(Buffer().write(b))
            }
            else -> MockResponse().setResponseCode(404)
        }
    }

    private fun makeRepo() = Repo(ctx, Prefs(ctx), Db(ctx), Api(ctx, CookieStore(ctx)))

    @Before
    fun start() {
        if (!WorkManager.isInitialized()) WorkManager.initialize(ctx, Configuration.Builder().build())
        web = MockWebServer()
        web.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = respond(request)
        }
        web.start()
        put("_resources/photo one.png", 40_000)
        put("Work/_attachments/Q1 & Q2 #3 100%.pdf", 300_000)
        put("Work/_attachments/notes.md", 12)
        repeat(20) { put("_attachments/pic-$it.jpg", 1_000 + it) }
        repo = makeRepo()
    }

    @After
    fun stop() {
        runCatching { web.shutdown() }
    }

    private fun signIn() = runBlocking {
        assertNull(repo.signIn(web.url("/").toString(), "adam", "pw"))
        assertEquals(Stage.READY, repo.stage.value)
    }

    private fun waitFor(what: String, ms: Long = 30_000, ok: () -> Boolean) {
        val until = System.currentTimeMillis() + ms
        while (!ok()) {
            if (System.currentTimeMillis() > until) throw AssertionError("$what (files: ${repo.filesState.value}, notes: ${repo.notesKept()})")
            Thread.sleep(50)
        }
    }

    private fun allKept() = repo.filesState.value.run { known && missing == 0 && !running } && repo.notesKept() == (45 to 45)

    @Test
    fun everythingOpensWithTheServerGoneAndTheCacheEmptied() {
        signIn()
        waitFor("everything kept") { allKept() }
        web.shutdown()
        ctx.cacheDir.deleteRecursively() // what Android does when it wants the space

        // The app starts again with no connection.
        repo = makeRepo()
        repo.start()
        waitFor("started offline") { repo.stage.value == Stage.READY && !repo.sync.value.reachable }
        for (id in noteIds) {
            assertTrue(id, repo.docForEditor(id).hasCopy)
            assertEquals("text of $id", repo.db.docMeta(id)!!.text)
        }
        for ((path, bytes) in files) assertTrue(path, repo.openFile(1, path).readBytes().contentEquals(bytes))
        assertEquals(files.size, repo.filesState.value.total)
        assertEquals(0, repo.filesState.value.missing)
    }

    @Test
    fun aDownloadCutShortOrTurnedAwayIsTriedAgain() {
        val cut = "_resources/photo one.png"
        val busy = "_attachments/pic-3.jpg"
        trouble[cut] = MockResponse().setBody(Buffer().write(ByteArray(40_000))).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY)
        trouble[busy] = MockResponse().setResponseCode(429).setHeader("Retry-After", "1")
        signIn()
        waitFor("everything kept") { allKept() }
        assertTrue(repo.openFile(1, cut).readBytes().contentEquals(files[cut]))
        assertTrue(repo.openFile(1, busy).readBytes().contentEquals(files[busy]))
    }

    @Test
    fun oneNoteTheServerCantSendDoesntHoldUpTheRest() {
        brokenNote = "note-7"
        signIn()
        waitFor("the other notes") { repo.notesKept() == (44 to 45) }
        assertFalse(repo.docForEditor("note-7").hasCopy)
        brokenNote = null
        runBlocking { repo.syncOnce() }
        assertEquals(45 to 45, repo.notesKept())
        // A note whose file went missing is fetched again, though its record says it's current.
        File(ctx.noBackupFilesDir, "docs/note-9.y").delete()
        runBlocking { repo.syncOnce() }
        assertTrue(repo.docForEditor("note-9").hasCopy)
    }

    @Test
    fun anOlderServerIsSaidToBeOne() {
        oldServer = true
        signIn()
        waitFor("told") { repo.filesState.value.oldServer }
        // Opening a file still works, and keeps it.
        repo.openFile(1, "_attachments/pic-1.jpg")
        web.shutdown()
        assertTrue(repo.openFile(1, "_attachments/pic-1.jpg").readBytes().contentEquals(files["_attachments/pic-1.jpg"]))
    }

    @Test
    fun withKeepingOffOnlyWhatWasOpenedIsKept() {
        repo.prefs.setKeepAll(false)
        signIn()
        waitFor("the list") { repo.filesState.value.known }
        assertEquals(0, repo.filesState.value.have)
        assertTrue(fetched.isEmpty())
        repo.prefs.setKeepAll(true)
    }

    @Test
    fun signingOutLeavesNothing() {
        signIn()
        waitFor("everything kept") { allKept() }
        runBlocking { repo.signOut() }
        assertEquals(0L, repo.files.bytes())
        assertNull(repo.files.get(1, "_resources/photo one.png"))
    }

    @Test
    fun theStoreKeepsOnlyWholeCurrentFiles() {
        val dir = File(ctx.cacheDir, "store-test")
        val store = FileStore(dir)
        val f = OfflineFile(1, "a/b.png", 4, "\"t1\"")
        assertTrue(runCatching { store.save(1, f.path, "image/png", f.etag, 5, store.ticket(), "data".byteInputStream()) }.isFailure)
        assertNull(store.get(1, f.path))
        store.save(1, f.path, "image/png", "W/\"t1\"", 4, store.ticket(), "data".byteInputStream())
        assertTrue(store.isCurrent(f))
        assertFalse(store.isCurrent(f.copy(etag = "\"t2\"")))
        assertFalse(store.isCurrent(f.copy(size = 9)))
        assertEquals("image/png", store.get(1, f.path)!!.type)
        // No note uses it any more: kept for a day, then gone. One still in use stays.
        val day = 24 * 60 * 60 * 1000L
        store.prune(emptyList())
        assertNotNull(store.get(1, f.path))
        store.prune(listOf(f), System.currentTimeMillis() + 2 * day)
        assertNotNull(store.get(1, f.path))
        store.prune(emptyList(), System.currentTimeMillis() + 2 * day)
        assertNull(store.get(1, f.path))
        // A download that ends after signing out doesn't land.
        val ticket = store.ticket()
        store.wipe()
        assertTrue(runCatching { store.save(1, f.path, null, f.etag, 4, ticket, "data".byteInputStream()) }.isFailure)
        assertEquals(0, dir.list()!!.size)
    }

    @Test
    fun picturesFromAnOlderVersionsCacheAreTakenOver() {
        val old = File(ctx.cacheDir, "files").apply { mkdirs() }
        val store = FileStore(File(ctx.cacheDir, "was"))
        store.save(1, "x.png", "image/png", "\"1\"", 1, store.ticket(), "x".byteInputStream())
        File(ctx.cacheDir, "was").listFiles()!!.forEach { it.copyTo(File(old, it.name)) }
        val again = makeRepo()
        waitFor("taken over") { again.files.get(1, "x.png")?.etag == "\"1\"" }
        assertFalse(old.exists())
    }

    @Test
    fun longNotesGoInSmallerBatches() {
        fun note(id: String, size: Long) = Note(id = id, spaceId = 1, folderId = "f", path = "$id.md", title = id, size = size)
        assertEquals(listOf(20, 5), Repo.batches((1..25).map { note("$it", 10) }).map { it.size })
        assertEquals(listOf(listOf("a"), listOf("b", "c")), Repo.batches(listOf(note("a", 3_000_000), note("b", 1), note("c", 1))))
        assertTrue(Repo.isAttachment("Work/_attachments/readme.md"))
        assertFalse(Repo.isAttachment("Work/readme.md"))
    }
}

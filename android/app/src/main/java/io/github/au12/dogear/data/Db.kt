package io.github.au12.dogear.data

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.io.File

/** A note's shared-editing state on the phone. The state itself lives in a file (it can be big). */
data class DocMeta(val id: String, val rev: Long, val dirty: Boolean, val version: Long, val text: String)

data class OutboxOp(val seq: Long, val json: String)

/**
 * Everything kept on the phone: notebooks, notes, note text, and changes waiting to be sent.
 * Notebooks and notes are stored as the server's JSON; the app keeps them in memory.
 */
class Db(context: Context) : SQLiteOpenHelper(context, "dogear.db", null, 1) {
    private val docsDir = File(context.noBackupFilesDir, "docs").apply { mkdirs() }

    override fun onConfigure(db: SQLiteDatabase) {
        db.enableWriteAheadLogging()
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE folders (id TEXT PRIMARY KEY, json TEXT NOT NULL)")
        db.execSQL("CREATE TABLE notes (id TEXT PRIMARY KEY, json TEXT NOT NULL)")
        db.execSQL("CREATE TABLE docs (id TEXT PRIMARY KEY, rev INTEGER NOT NULL DEFAULT 0, dirty INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '', pending INTEGER NOT NULL DEFAULT 0)")
        db.execSQL("CREATE TABLE outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, target TEXT NOT NULL, json TEXT NOT NULL)")
        db.execSQL("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {}

    // ---------------------------------------------------------------- notebooks and notes

    fun allJson(table: String): List<String> = readableDatabase.rawQuery("SELECT json FROM $table", null).use { c ->
        buildList { while (c.moveToNext()) add(c.getString(0)) }
    }

    fun replaceAll(table: String, rows: Map<String, String>) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete(table, null, null)
            for ((id, j) in rows) db.insertWithOnConflict(table, null, ContentValues().apply { put("id", id); put("json", j) }, SQLiteDatabase.CONFLICT_REPLACE)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun put(table: String, id: String, j: String) {
        writableDatabase.insertWithOnConflict(table, null, ContentValues().apply { put("id", id); put("json", j) }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun remove(table: String, id: String) {
        writableDatabase.delete(table, "id = ?", arrayOf(id))
    }

    // ---------------------------------------------------------------- note text

    private fun stateFile(id: String) = File(docsDir, "${safe(id)}.y")
    private fun pendingFile(id: String, n: Int) = File(docsDir, "${safe(id)}.p$n")
    private fun safe(id: String) = id.replace(Regex("[^A-Za-z0-9_-]"), "_")

    fun docMeta(id: String): DocMeta? = readableDatabase.rawQuery("SELECT id, rev, dirty, version, text FROM docs WHERE id = ?", arrayOf(id)).use { c ->
        if (c.moveToFirst()) DocMeta(c.getString(0), c.getLong(1), c.getInt(2) != 0, c.getLong(3), c.getString(4)) else null
    }

    fun allDocMeta(): Map<String, DocMeta> = readableDatabase.rawQuery("SELECT id, rev, dirty, version, '' FROM docs", null).use { c ->
        buildMap { while (c.moveToNext()) put(c.getString(0), DocMeta(c.getString(0), c.getLong(1), c.getInt(2) != 0, c.getLong(3), "")) }
    }

    fun docTexts(): Map<String, String> = readableDatabase.rawQuery("SELECT id, text FROM docs", null).use { c ->
        buildMap { while (c.moveToNext()) put(c.getString(0), c.getString(1)) }
    }

    /** Whether a note's text is really here: its record and its file. Reads the folder once for many notes. */
    fun keptStates(): (String) -> Boolean {
        val names = docsDir.list()?.toHashSet() ?: hashSetOf()
        return { id -> "${safe(id)}.y" in names }
    }

    fun docsBytes(): Long = docsDir.listFiles()?.sumOf { it.length() } ?: 0

    fun state(id: String): ByteArray? = stateFile(id).takeIf { it.exists() }?.readBytes()

    fun pending(id: String): List<ByteArray> {
        val n = readableDatabase.rawQuery("SELECT pending FROM docs WHERE id = ?", arrayOf(id)).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }
        return (0 until n).mapNotNull { pendingFile(id, it).takeIf { f -> f.exists() }?.readBytes() }
    }

    private fun writeAtomic(f: File, bytes: ByteArray) {
        val tmp = File(f.path + ".tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(f)) {
            f.delete()
            tmp.renameTo(f)
        }
    }

    @Synchronized
    fun saveFromEditor(id: String, state: ByteArray, text: String, dirty: Boolean): Long {
        writeAtomic(stateFile(id), state)
        val db = writableDatabase
        val old = docMeta(id)
        val version = (old?.version ?: 0) + 1
        // The editor merged everything it was given: what's pending is in the state now.
        clearPendingFiles(id)
        db.insertWithOnConflict("docs", null, ContentValues().apply {
            put("id", id)
            put("rev", old?.rev ?: 0)
            put("dirty", if (dirty) 1 else 0)
            put("version", version)
            put("text", text.take(1_500_000))
            put("pending", 0)
        }, SQLiteDatabase.CONFLICT_REPLACE)
        return version
    }

    /** The server's whole merged state, after a sync. Only if nothing changed here meanwhile. */
    @Synchronized
    fun saveFromServer(id: String, state: ByteArray, text: String?, rev: Long, expectVersion: Long?): Boolean {
        val old = docMeta(id)
        if (old != null && expectVersion != null && old.version != expectVersion) {
            addPending(id, state)
            writableDatabase.execSQL("UPDATE docs SET rev = MAX(rev, ?) WHERE id = ?", arrayOf<Any>(rev, id))
            return false
        }
        writeAtomic(stateFile(id), state)
        clearPendingFiles(id)
        writableDatabase.insertWithOnConflict("docs", null, ContentValues().apply {
            put("id", id)
            put("rev", rev)
            put("dirty", 0)
            put("version", (old?.version ?: 0) + 1)
            put("text", (text ?: old?.text ?: "").take(1_500_000))
            put("pending", 0)
        }, SQLiteDatabase.CONFLICT_REPLACE)
        return true
    }

    @Synchronized
    fun addPending(id: String, update: ByteArray) {
        val n = readableDatabase.rawQuery("SELECT pending FROM docs WHERE id = ?", arrayOf(id)).use { c -> if (c.moveToFirst()) c.getInt(0) else -1 }
        if (n < 0) {
            writeAtomic(pendingFile(id, 0), update)
            writableDatabase.insertWithOnConflict("docs", null, ContentValues().apply { put("id", id); put("pending", 1) }, SQLiteDatabase.CONFLICT_REPLACE)
        } else {
            writeAtomic(pendingFile(id, n), update)
            writableDatabase.execSQL("UPDATE docs SET pending = ? WHERE id = ?", arrayOf<Any>(n + 1, id))
        }
    }

    private fun clearPendingFiles(id: String) {
        docsDir.listFiles { f -> f.name.startsWith("${safe(id)}.p") }?.forEach { it.delete() }
    }

    @Synchronized
    fun removeDoc(id: String) {
        stateFile(id).delete()
        clearPendingFiles(id)
        writableDatabase.delete("docs", "id = ?", arrayOf(id))
    }

    // ---------------------------------------------------------------- outbox

    fun outbox(): List<OutboxOp> = readableDatabase.rawQuery("SELECT seq, json FROM outbox ORDER BY seq", null).use { c ->
        buildList { while (c.moveToNext()) add(OutboxOp(c.getLong(0), c.getString(1))) }
    }

    fun outboxTargets(): Set<String> = readableDatabase.rawQuery("SELECT DISTINCT target FROM outbox", null).use { c ->
        buildSet { while (c.moveToNext()) add(c.getString(0)) }
    }

    fun addOp(target: String, j: String) {
        writableDatabase.insert("outbox", null, ContentValues().apply { put("target", target); put("json", j) })
    }

    fun replaceOp(seq: Long, j: String) {
        writableDatabase.update("outbox", ContentValues().apply { put("json", j) }, "seq = ?", arrayOf(seq.toString()))
    }

    fun removeOp(seq: Long) {
        writableDatabase.delete("outbox", "seq = ?", arrayOf(seq.toString()))
    }

    fun dirtyDocCount(): Int = readableDatabase.rawQuery("SELECT COUNT(*) FROM docs WHERE dirty = 1", null).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

    // ---------------------------------------------------------------- meta

    fun meta(key: String): String? = readableDatabase.rawQuery("SELECT value FROM meta WHERE key = ?", arrayOf(key)).use { c -> if (c.moveToFirst()) c.getString(0) else null }

    fun setMeta(key: String, value: String?) {
        if (value == null) writableDatabase.delete("meta", "key = ?", arrayOf(key))
        else writableDatabase.insertWithOnConflict("meta", null, ContentValues().apply { put("key", key); put("value", value) }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    /** Signing out (or another account): nothing of the old one stays. */
    @Synchronized
    fun wipe() {
        val db = writableDatabase
        for (t in listOf("folders", "notes", "docs", "outbox", "meta")) db.delete(t, null, null)
        docsDir.listFiles()?.forEach { it.delete() }
    }
}

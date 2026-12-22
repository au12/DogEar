package io.github.au12.dogear.data

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest

/** A file from a note, kept on the phone. */
class KeptFile(val file: File, val type: String?, val etag: String?)

/**
 * The pictures and files from notes, kept on the phone. They live in the app's own storage, not
 * its cache: Android empties an app's cache whenever it wants the space, and then a picture that
 * was there yesterday isn't there on the plane.
 *
 * Each file is stored under a hash of its space and path, next to a `.meta` with its type and the
 * server's tag. The tag is written last, so a download cut short never passes for a whole file.
 */
class FileStore(private val dir: File) {
    private var generation = 0

    init {
        dir.mkdirs()
    }

    private fun key(spaceId: Long, path: String): String =
        MessageDigest.getInstance("SHA-1").digest("$spaceId/$path".toByteArray()).joinToString("") { "%02x".format(it) }

    /** The copy here, whether or not it's the newest. */
    fun get(spaceId: Long, path: String): KeptFile? {
        val k = key(spaceId, path)
        val body = File(dir, k)
        if (!body.exists()) return null
        val meta = runCatching { File(dir, "$k.meta").readLines() }.getOrNull()
        return KeptFile(body, meta?.getOrNull(0)?.ifBlank { null }, meta?.getOrNull(1)?.ifBlank { null })
    }

    /** Whether the copy here is whole and the one the server has now. */
    fun isCurrent(f: OfflineFile): Boolean {
        val kept = get(f.spaceId, f.path) ?: return false
        return kept.file.length() == f.size && kept.etag != null && bare(kept.etag) == bare(f.etag)
    }

    /** Pass to [save] what this was before the download started: signing out meanwhile then drops it. */
    @Synchronized
    fun ticket(): Int = generation

    /**
     * Keeps a file. Throws if it isn't the size it should be ([size] below 0: not known), and
     * leaves the copy that was here alone.
     */
    fun save(spaceId: Long, path: String, type: String?, etag: String?, size: Long, ticket: Int, input: InputStream): File {
        val k = key(spaceId, path)
        val body = File(dir, k)
        val tmp = File.createTempFile("$k.", ".tmp", dir)
        try {
            tmp.outputStream().use { input.copyTo(it, 64 * 1024) }
            if (size >= 0 && tmp.length() != size) throw IOException("got ${tmp.length()} bytes of $size")
            synchronized(this) {
                if (ticket != generation) throw IOException("signed out")
                val meta = File(dir, "$k.meta")
                meta.delete()
                if (!tmp.renameTo(body)) throw IOException("couldn't keep the file")
                meta.writeText("${type ?: ""}\n${etag?.let(::bare) ?: ""}\n")
            }
            return body
        } finally {
            tmp.delete()
        }
    }

    /**
     * Forgets files no note uses any more. Ones that came in the last day stay: a picture just
     * added can be here before the server has the note that shows it.
     */
    @Synchronized
    fun prune(keep: Collection<OfflineFile>, now: Long = System.currentTimeMillis()) {
        val names = HashSet<String>(keep.size * 2)
        for (f in keep) names += key(f.spaceId, f.path)
        for (f in dir.listFiles() ?: return) {
            if (f.name.substringBefore('.') in names && !f.name.endsWith(".tmp")) continue
            if (now - f.lastModified() > DAY) f.delete()
        }
    }

    fun bytes(): Long = dir.listFiles()?.sumOf { it.length() } ?: 0

    fun freeSpace(): Long = dir.usableSpace

    /** Signing out: nothing stays, and nothing still on its way lands afterwards. */
    @Synchronized
    fun wipe() {
        generation++
        dir.listFiles()?.forEach { it.delete() }
    }

    /** Takes over what an older version kept in the cache (the names are the same). */
    fun adopt(old: File) {
        for (f in old.listFiles() ?: return) {
            val to = File(dir, f.name)
            if (to.exists() || !f.renameTo(to)) f.delete()
        }
        old.delete()
    }

    companion object {
        private const val DAY = 24 * 60 * 60 * 1000L

        /** A proxy that compresses marks the tag as weak: W/"abc" is still "abc". */
        fun bare(etag: String): String = etag.trim().removePrefix("W/")
    }
}

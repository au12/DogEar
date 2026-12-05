package io.github.au12.dogear.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/** What the server sends and takes. Field names match the web app's (server/src). */

@Serializable
data class User(
    val id: Long,
    val username: String,
    val displayName: String,
    val role: String = "user",
    val color: String = "#c2410c",
    val totpEnabled: Boolean = false,
    val recoveryCodesLeft: Int = 0,
    val prefs: JsonObject = JsonObject(emptyMap()),
)

@Serializable
data class AuthState(
    val needsSetup: Boolean = false,
    /** null (signed out), "mfa" (needs the code), "enroll" (must set up 2FA first), "full". */
    val session: String? = null,
    val csrf: String? = null,
    val user: User? = null,
    val require2fa: Boolean = false,
    val version: String = "",
    val trashDays: Int = 30,
)

@Serializable
data class LoginResult(val next: String, val csrf: String? = null, val recoveryCodesLeft: Int? = null)

@Serializable
data class Folder(
    val id: String,
    val spaceId: Long,
    val parentId: String? = null,
    val path: String,
    val name: String,
    val rev: Long = 0,
    /** owner, write or read. */
    val access: String = "owner",
    /** Made on this phone and not on the server yet. */
    val local: Boolean = false,
)

@Serializable
data class Note(
    val id: String,
    val spaceId: Long,
    val folderId: String,
    val path: String,
    val title: String,
    val excerpt: String = "",
    val tags: List<String> = emptyList(),
    val size: Long = 0,
    val createdMs: Long = 0,
    val updatedMs: Long = 0,
    val updatedBy: Long? = null,
    val rev: Long = 0,
    val writable: Boolean = true,
    val local: Boolean = false,
)

@Serializable
data class Person(val id: Long, val username: String, val displayName: String, val color: String = "#c2410c")

@Serializable
data class ShareOut(val folderId: String, val userId: Long, val permission: String)

@Serializable
data class ShareIn(val folderId: String, val spaceId: Long, val permission: String)

@Serializable
data class SyncResponse(
    val cursor: Long,
    val epoch: Long,
    val full: Boolean,
    val folders: List<Folder> = emptyList(),
    val notes: List<Note> = emptyList(),
    val removedFolders: List<String> = emptyList(),
    val removedNotes: List<String> = emptyList(),
    val sharesOut: List<ShareOut> = emptyList(),
    val sharesIn: List<ShareIn> = emptyList(),
    val people: List<Person> = emptyList(),
)

@Serializable
data class YItemIn(val id: String, val update: String? = null, val full: Boolean = true)

@Serializable
data class YItemOut(val id: String, val update: String? = null, val rev: Long? = null, val text: String? = null, val error: String? = null)

@Serializable
data class YSyncResponse(val items: List<YItemOut> = emptyList())

@Serializable
data class TrashItem(
    val id: String,
    val kind: String,
    val spaceId: Long,
    val title: String,
    val originalPath: String = "",
    val trashedMs: Long = 0,
    val trashedBy: Long? = null,
    val itemCount: Int = 1,
    val expiresMs: Long = 0,
)

@Serializable
data class SearchHit(val id: String, val spaceId: Long, val folderId: String, val title: String, val updatedMs: Long = 0, val snippet: String = "")

@Serializable
data class Attachment(val name: String = "", val path: String = "", val url: String = "", val mime: String = "")

@Serializable
data class ErrorBody(val error: String? = null, val code: String? = null)

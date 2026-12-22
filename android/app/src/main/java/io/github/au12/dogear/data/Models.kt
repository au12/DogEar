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
    /** user, or external (deleted outside DogEar). */
    val origin: String = "user",
    val itemCount: Int = 1,
    val expiresMs: Long = 0,
)

@Serializable
data class Restored(val kind: String, val id: String)

@Serializable
data class TextBody(val text: String = "")

@Serializable
data class SearchHit(val id: String, val spaceId: Long, val folderId: String, val title: String, val updatedMs: Long = 0, val snippet: String = "")

@Serializable
data class Attachment(val name: String = "", val path: String = "", val url: String = "", val mime: String = "")

/** A picture or file in a note, as the server has it now (what to keep for offline). */
@Serializable
data class OfflineFile(val spaceId: Long, val path: String, val size: Long = 0, val etag: String = "")

@Serializable
data class OfflineFiles(val files: List<OfflineFile> = emptyList())

@Serializable
data class ErrorBody(val error: String? = null, val code: String? = null)

// ---------------------------------------------------------------- sharing, history, links

/** Who a notebook is shared with: read or write. */
@Serializable
data class ShareEntry(val userId: Long, val permission: String)

/** An earlier version of a note. */
@Serializable
data class Version(
    val id: Long,
    val createdMs: Long = 0,
    val takenMs: Long = 0,
    val authors: List<Long> = emptyList(),
    /** edit, external (before a change outside DogEar) or before-restore. */
    val reason: String = "edit",
    val title: String = "",
    val size: Long = 0,
)

@Serializable
data class Backlink(val id: String, val title: String, val folderId: String = "", val excerpt: String = "")

// ---------------------------------------------------------------- your account

@Serializable
data class SessionInfo(val id: String, val current: Boolean = false, val createdMs: Long = 0, val lastSeenMs: Long = 0, val ip: String? = null, val userAgent: String? = null)

@Serializable
data class TotpBegin(val secret: String, val uri: String = "", val qrSvg: String = "")

@Serializable
data class RecoveryCodes(val recoveryCodes: List<String> = emptyList(), val next: String? = null, val csrf: String? = null)

@Serializable
data class PasswordChanged(val ok: Boolean = true, val signedOutOthers: Int = 0)

@Serializable
data class InviteInfo(val kind: String, val username: String, val displayName: String = "")

// ---------------------------------------------------------------- people and security (admins)

@Serializable
data class PendingLink(val kind: String, val expiresMs: Long = 0)

@Serializable
data class AdminUser(
    val id: Long,
    val username: String,
    val displayName: String,
    val role: String = "user",
    val color: String = "#c2410c",
    val disabled: Boolean = false,
    val totpEnabled: Boolean = false,
    val hasPassword: Boolean = true,
    val createdMs: Long = 0,
    val lastSeenMs: Long? = null,
    val pending: PendingLink? = null,
    val notes: Int = 0,
)

@Serializable
data class AddedUser(val user: AdminUser, val link: String, val adoptedFolder: Boolean = false)

@Serializable
data class LinkMade(val kind: String, val link: String, val expiresMs: Long = 0)

@Serializable
data class AdminSettings(val require2fa: Boolean = false)

@Serializable
data class AuditRow(val id: Long, val tsMs: Long = 0, val userId: Long? = null, val username: String? = null, val ip: String? = null, val event: String = "", val detail: String? = null)

@Serializable
data class ScanResult(val added: Int = 0, val changed: Int = 0, val removed: Int = 0)

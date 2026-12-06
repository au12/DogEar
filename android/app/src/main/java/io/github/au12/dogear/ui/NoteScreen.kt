package io.github.au12.dogear.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.outlined.Bookmark
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.au12.dogear.data.ApiException
import io.github.au12.dogear.data.Repo
import io.github.au12.dogear.editor.EditorBridge
import io.github.au12.dogear.editor.EditorEvent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.ByteArrayOutputStream

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NoteScreen(repo: Repo, nav: Nav, id: String, focusBody: Boolean, initialText: String?, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val notes by repo.notes.collectAsState()
    val me by repo.me.collectAsState()
    val theme by repo.prefs.theme.collectAsState()
    val textSize by repo.prefs.textSize.collectAsState()
    val align by repo.prefs.align.collectAsState()
    val note = notes[id]
    val folders by repo.folders.collectAsState()
    var status by remember { mutableStateOf("loading") }
    var peers by remember { mutableStateOf<List<Pair<String, String>>>(emptyList()) }
    var menu by remember { mutableStateOf(false) }
    var info by remember { mutableStateOf(false) }
    var moving by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var missing by remember { mutableStateOf<String?>(null) }
    var uploading by remember { mutableStateOf(false) }
    val isNew = remember { note != null && note.title == "Untitled" && focusBody }
    var title by remember { mutableStateOf(TextFieldValue(note?.title ?: "", if (isNew) TextRange(0, note?.title?.length ?: 0) else TextRange(note?.title?.length ?: 0))) }
    val titleFocus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    val dark = when (theme) {
        "dark" -> true
        "light" -> false
        else -> p.dark
    }
    val dogeared = remember(me) { id in repo.dogears() }
    val writable = note?.writable == true

    val bridgeRef = remember { mutableStateOf<EditorBridge?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri: Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        uploading = true
        scope.launch {
            try {
                if (repo.notes.value[id]?.local == true) repo.processOutbox()
                if (repo.notes.value[id]?.local == true) throw ApiException(0, "The note isn't on the server yet")
                val (name, mime, bytes) = withContext(Dispatchers.IO) { readPicture(context, uri) }
                val a = repo.upload(id, name, mime, bytes)
                bridgeRef.value?.call("insertImage", JsonPrimitive(a.url.ifBlank { a.path }), JsonPrimitive(name.substringBeforeLast('.')))
            } catch (e: ApiException) {
                snackbar.showSnackbar(if (e.status == 0) "Adding pictures needs a connection to your server." else (e.message ?: "The picture couldn't be added"))
            } catch (e: Exception) {
                snackbar.showSnackbar("The picture couldn't be added")
            } finally {
                uploading = false
            }
        }
    }
    val events = rememberUpdatedState<(EditorEvent) -> Unit> { e ->
        when (e) {
            is EditorEvent.Ready -> Unit
            is EditorEvent.State -> if (e.id == id) repo.saveFromEditor(e.id, e.state, e.text, e.dirty)
            is EditorEvent.Status -> if (e.id == id) status = e.status
            is EditorEvent.Peers -> if (e.id == id) peers = e.names
            is EditorEvent.OpenLink -> openLink(context, repo, nav, note?.path ?: "", note?.spaceId ?: 0, e.href) { scope.launch { snackbar.showSnackbar(it) } }
            is EditorEvent.OpenWiki -> {
                val target = e.target.trim()
                val found = repo.notes.value.values.filter { it.title.equals(target, ignoreCase = true) }.minByOrNull { if (it.spaceId == note?.spaceId) 0 else 1 }
                if (found != null) nav.push(Screen.Note(found.id))
                else scope.launch {
                    val r = snackbar.showSnackbar("There's no note called “$target” yet.", actionLabel = "Create it", withDismissAction = true)
                    if (r == androidx.compose.material3.SnackbarResult.ActionPerformed) {
                        runCatching { repo.createNote(note?.folderId, target) }.onSuccess { nav.push(Screen.Note(it, focus = true)) }
                    }
                }
            }
            is EditorEvent.OpenTag -> nav.push(Screen.Search("#${e.tag}"))
            is EditorEvent.RequestImage -> picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            is EditorEvent.Focus -> Unit
            is EditorEvent.SignedOut -> scope.launch { repo.syncOnce() }
        }
    }
    val bridge = remember { EditorBridge(context, repo.api) { e -> events.value(e) }.also { bridgeRef.value = it } }

    // Open the note once: from the phone's copy, or fetched first if it isn't on the phone.
    LaunchedEffect(id) {
        repo.openNoteId = id
        val n = repo.notes.value[id] ?: run {
            missing = "This note isn't here any more."
            return@LaunchedEffect
        }
        var doc = withContext(Dispatchers.IO) { repo.docForEditor(id) }
        if (!doc.hasCopy && !n.local) {
            status = "fetching"
            val ok = repo.fetchDoc(id)
            if (!ok) {
                missing = "This note isn't on this phone yet. Connect to the internet to open it."
                return@LaunchedEffect
            }
            doc = withContext(Dispatchers.IO) { repo.docForEditor(id) }
        }
        val cfg = buildJsonObject {
            put("id", id)
            put("state", doc.state?.let { Repo.b64(it) } ?: "")
            put("pending", JsonArray(doc.pending.map { JsonPrimitive(Repo.b64(it)) }))
            initialText?.let { put("text", it) }
            put("dirty", doc.dirty)
            put("readOnly", !n.writable)
            put("live", !n.local && repo.sync.value.reachable)
            put("server", repo.api.origin())
            put("csrf", repo.api.csrf ?: "")
            me?.let { u -> put("user", buildJsonObject { put("id", u.id); put("name", u.displayName); put("color", u.color) }) }
            put("spaceId", n.spaceId)
            put("notePath", n.path)
            put("theme", if (dark) "dark" else "light")
            put("textSize", textSize)
            put("align", align)
            put("focus", focusBody && !isNew)
        }
        bridge.call("setNotes", JsonArray(repo.notes.value.values.map { JsonPrimitive(it.title) }.distinct().take(5000)))
        bridge.call("open", cfg)
        status = "local"
        if (isNew) runCatching { titleFocus.requestFocus() }
    }

    // A note made here reached the server: edit it live from now on.
    DisposableEffect(id) {
        repo.onNoteOnServer = { nid -> if (nid == id) bridge.call("goLive", JsonPrimitive(id), JsonPrimitive(repo.api.origin()), JsonPrimitive(repo.api.csrf ?: "")) }
        onDispose { repo.onNoteOnServer = null }
    }

    LaunchedEffect(dark, textSize, align) {
        bridge.call("setLook", buildJsonObject { put("theme", if (dark) "dark" else "light"); put("textSize", textSize); put("align", align) })
    }

    // Leaving the note or the app: save now.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val obs = LifecycleEventObserver { _, ev ->
            if (ev == Lifecycle.Event.ON_STOP) bridge.call("flush")
            if (ev == Lifecycle.Event.ON_START) bridge.call("reconnect")
        }
        lifecycle.addObserver(obs)
        onDispose { lifecycle.removeObserver(obs) }
    }
    DisposableEffect(Unit) {
        onDispose {
            if (repo.openNoteId == id) repo.openNoteId = null
            bridge.call("close")
            // Give the page a moment to hand over its last changes, then let it go.
            scope.launch(Dispatchers.Main) {
                delay(1500)
                bridge.destroy()
                repo.syncSoon(300)
            }
        }
    }

    fun commitTitle() {
        val t = title.text
        if (note != null && writable && t.isNotBlank() && t != note.title) repo.renameNote(id, t)
    }

    BackHandler {
        commitTitle()
        nav.pop()
    }

    Scaffold(
        containerColor = p.paper,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = { commitTitle(); nav.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } },
                title = {
                    BasicTextField(
                        value = title,
                        onValueChange = { title = it.copy(text = it.text.replace("\n", " ")) },
                        readOnly = !writable,
                        singleLine = true,
                        textStyle = MaterialTheme.typography.titleLarge.copy(color = p.ink),
                        cursorBrush = SolidColor(p.ink),
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Next),
                        keyboardActions = KeyboardActions(onNext = {
                            commitTitle()
                            focusManager.clearFocus()
                            bridge.webView.requestFocus()
                            bridge.call("focus")
                        }),
                        modifier = Modifier.fillMaxWidth().focusRequester(titleFocus).onFocusChanged { if (!it.isFocused) commitTitle() },
                        decorationBox = { inner ->
                            Box {
                                if (title.text.isEmpty()) Text("Title", style = MaterialTheme.typography.titleLarge, color = p.faint)
                                inner()
                            }
                        },
                    )
                },
                actions = {
                    if (peers.isNotEmpty()) Row(Modifier.padding(end = 4.dp)) { for ((n, c) in peers.take(3)) PersonDot(n, c, 24.dp) }
                    IconButton(onClick = { repo.setDogear(id, !dogeared) }) {
                        Icon(if (dogeared) Icons.Outlined.Bookmark else Icons.Outlined.BookmarkBorder, if (dogeared) "Remove dog-ear" else "Dog-ear this note", tint = if (dogeared) p.fold else p.pencil)
                    }
                    Box {
                        IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, "More") }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(text = { Text("Share") }, leadingIcon = { Icon(Icons.Outlined.Share, null) }, onClick = {
                                menu = false
                                val text = repo.localTexts.value[id] ?: ""
                                context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, note?.title).putExtra(Intent.EXTRA_TEXT, text), "Share note"))
                            })
                            if (writable) DropdownMenuItem(text = { Text("Move to…") }, leadingIcon = { Icon(Icons.AutoMirrored.Outlined.DriveFileMove, null) }, onClick = { menu = false; moving = true })
                            DropdownMenuItem(text = { Text("Details") }, leadingIcon = { Icon(Icons.Outlined.Info, null) }, onClick = { menu = false; info = true })
                            if (writable) DropdownMenuItem(text = { Text("Delete", color = p.danger) }, leadingIcon = { Icon(Icons.Outlined.Delete, null, tint = p.danger) }, onClick = { menu = false; deleting = true })
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper, scrolledContainerColor = p.paper),
            )
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().imePadding()) {
            Banner(status, writable, note?.local == true, uploading)
            Box(Modifier.weight(1f).fillMaxWidth()) {
                AndroidView(factory = { bridge.webView }, modifier = Modifier.fillMaxSize())
                if (status == "loading" || status == "fetching") {
                    Box(Modifier.fillMaxSize().background(p.paper), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = p.pencil, strokeWidth = 2.5.dp, modifier = Modifier.size(28.dp))
                    }
                }
                missing?.let { m ->
                    Box(Modifier.fillMaxSize().background(p.paper), contentAlignment = Alignment.Center) {
                        EmptyState("Can't open this note", m) { TextButton(onClick = { nav.pop() }) { Text("Go back") } }
                    }
                }
            }
        }
    }

    if (info && note != null) {
        AlertDialog(
            onDismissRequest = { info = false },
            title = { Text("Details") },
            text = {
                Column {
                    InfoRow("Notebook", folders[note.folderId]?.let { if (it.parentId == null) "Top level" else it.path } ?: "")
                    InfoRow("File", note.path)
                    InfoRow("Changed", relTime(note.updatedMs) + (note.updatedBy?.let { uid -> repo.people.value[uid]?.displayName?.let { " by $it" } } ?: ""))
                    InfoRow("Created", if (note.createdMs > 0) java.text.DateFormat.getDateTimeInstance().format(java.util.Date(note.createdMs)) else "")
                    if (note.tags.isNotEmpty()) InfoRow("Tags", note.tags.joinToString("  ") { "#$it" })
                }
            },
            confirmButton = { TextButton(onClick = { info = false }) { Text("Done") } },
        )
    }
    if (moving && note != null) FolderPicker(repo, "Move to", note.folderId, { moving = false }) { f -> repo.moveNote(id, f.id); moving = false }
    if (deleting && note != null) {
        ConfirmDialog("Delete “${note.title}”?", "It goes to the trash, where you can get it back for ${repo.trashDays} days.", "Delete", danger = true, onDismiss = { deleting = false }) {
            deleting = false
            repo.trashNote(id)
            nav.pop()
        }
    }
}

@Composable
private fun InfoRow(label: String, value: String) {
    val p = LocalPaper.current
    if (value.isBlank()) return
    Column(Modifier.padding(vertical = 6.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = p.pencil)
        Text(value, style = MaterialTheme.typography.bodyMedium, color = p.ink)
    }
}

@Composable
private fun Banner(status: String, writable: Boolean, local: Boolean, uploading: Boolean) {
    val p = LocalPaper.current
    val (icon, text) = when {
        uploading -> null to "Adding the picture…"
        status == "gone" -> Icons.Outlined.Delete to "This note was deleted somewhere else. What's here is only on this phone."
        status == "denied" -> Icons.Outlined.Visibility to "You can't open this note any more."
        !writable -> Icons.Outlined.Visibility to "View only. This note is shared with you to read."
        local -> Icons.Outlined.CloudOff to "New note, saved on this phone. It goes to your server when you're online."
        status == "offline" -> Icons.Outlined.CloudOff to "Offline. Changes are saved on this phone and sync when you're back."
        else -> return
    }
    Row(Modifier.fillMaxWidth().background(p.leaf).padding(horizontal = 18.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
        if (icon != null) Icon(icon, null, tint = p.pencil, modifier = Modifier.size(18.dp))
        else CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = p.pencil)
        Spacer(Modifier.width(10.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = p.ink2, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
    HorizontalDivider(color = p.rule)
}

private fun openLink(context: Context, repo: Repo, nav: Nav, notePath: String, spaceId: Long, href: String, say: (String) -> Unit) {
    val uri = Uri.parse(href)
    if (uri.scheme == null) {
        // A link to another note by its file path ("Recipes/Pancakes.md").
        val rel = Uri.decode(href.substringBefore('#').substringBefore('?'))
        val dir = notePath.substringBeforeLast('/', "")
        val parts = (if (dir.isEmpty()) emptyList() else dir.split('/')).toMutableList()
        for (seg in rel.split('/')) when (seg) {
            "", "." -> Unit
            ".." -> if (parts.isNotEmpty()) parts.removeAt(parts.size - 1)
            else -> parts += seg
        }
        val path = parts.joinToString("/")
        val target = repo.notes.value.values.firstOrNull { it.spaceId == spaceId && (it.path.equals(path, true) || it.path.equals("$path.md", true)) }
        if (target != null) nav.push(Screen.Note(target.id)) else say("That link points to a note that isn't here.")
        return
    }
    try {
        context.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
    } catch (e: ActivityNotFoundException) {
        say("No app here can open that link.")
    }
}

/** A picked picture, made reasonably small: phone photos are huge and notes don't need that. */
private fun readPicture(context: Context, uri: Uri): Triple<String, String, ByteArray> {
    val cr = context.contentResolver
    var name = "picture"
    cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0)?.let { name = it } }
    val mime = cr.getType(uri) ?: "image/jpeg"
    val bytes = cr.openInputStream(uri)?.use { it.readBytes() } ?: throw IllegalStateException("unreadable")
    if (mime == "image/gif" || mime == "image/svg+xml" || bytes.size < 1_500_000) return Triple(name, mime, bytes)
    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
    val longest = maxOf(opts.outWidth, opts.outHeight)
    if (longest <= 0) return Triple(name, mime, bytes)
    var sample = 1
    while (longest / (sample * 2) >= 2560) sample *= 2
    val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return Triple(name, mime, bytes)
    val scale = 2560f / maxOf(bmp.width, bmp.height)
    val out = if (scale < 1f) Bitmap.createScaledBitmap(bmp, (bmp.width * scale).toInt(), (bmp.height * scale).toInt(), true) else bmp
    val buf = ByteArrayOutputStream()
    out.compress(Bitmap.CompressFormat.JPEG, 88, buf)
    // EXIF orientation is lost when re-encoding; rotate per the original's orientation.
    val rotated = rotateForExif(context, uri, buf.toByteArray())
    return Triple(name.substringBeforeLast('.') + ".jpg", "image/jpeg", rotated)
}

private fun rotateForExif(context: Context, uri: Uri, jpeg: ByteArray): ByteArray {
    val orientation = context.contentResolver.openInputStream(uri)?.use { androidx.exifinterface.media.ExifInterface(it).getAttributeInt(androidx.exifinterface.media.ExifInterface.TAG_ORIENTATION, 1) } ?: 1
    val degrees = when (orientation) {
        androidx.exifinterface.media.ExifInterface.ORIENTATION_ROTATE_90 -> 90f
        androidx.exifinterface.media.ExifInterface.ORIENTATION_ROTATE_180 -> 180f
        androidx.exifinterface.media.ExifInterface.ORIENTATION_ROTATE_270 -> 270f
        else -> return jpeg
    }
    val bmp = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size) ?: return jpeg
    val m = android.graphics.Matrix().apply { postRotate(degrees) }
    val r = Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, m, true)
    val buf = ByteArrayOutputStream()
    r.compress(Bitmap.CompressFormat.JPEG, 88, buf)
    return buf.toByteArray()
}

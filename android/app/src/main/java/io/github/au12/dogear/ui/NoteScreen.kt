package io.github.au12.dogear.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Bookmark
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.TextFields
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.au12.dogear.data.ApiException
import io.github.au12.dogear.data.Attachment
import io.github.au12.dogear.data.Repo
import io.github.au12.dogear.editor.EditorBridge
import io.github.au12.dogear.editor.EditorEvent
import io.github.au12.dogear.editor.EditorPool
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.ByteArrayOutputStream
import java.io.File

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NoteScreen(repo: Repo, nav: Nav, id: String, focusBody: Boolean, initialText: String?, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val notes by repo.notes.collectAsState()
    val me by repo.me.collectAsState()
    val people by repo.people.collectAsState()
    val theme by repo.prefs.theme.collectAsState()
    val textSize by repo.prefs.textSize.collectAsState()
    val align by repo.prefs.align.collectAsState()
    val width by repo.prefs.width.collectAsState()
    val kind by repo.prefs.editorKind.collectAsState()
    val noteMode by repo.prefs.noteMode.collectAsState()
    val sync by repo.sync.collectAsState()
    val note = notes[id]
    val folders by repo.folders.collectAsState()
    var status by remember { mutableStateOf("loading") }
    var peers by remember { mutableStateOf<List<Pair<String, String>>>(emptyList()) }
    var menu by remember { mutableStateOf(false) }
    var info by remember { mutableStateOf(false) }
    var moving by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var missing by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    var formulaOpen by remember { mutableStateOf(false) }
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
    val folder = note?.let { folders[it.folderId] }
    // Notes you can only read open as a page; yours as you last chose.
    val mode = if (!writable) "read" else noteMode

    val bridgeRef = remember { mutableStateOf<EditorBridge?>(null) }

    /** Uploads with the session, then hands the file to the editor. */
    suspend fun attach(what: String, send: suspend () -> Attachment) {
        busy = what
        try {
            if (repo.notes.value[id]?.local == true) repo.processOutbox()
            if (repo.notes.value[id]?.local == true) throw ApiException(0, "The note isn't on the server yet")
            val a = send()
            bridgeRef.value?.call("insertFile", JsonPrimitive(a.url.ifBlank { a.path }), JsonPrimitive(a.name), JsonPrimitive(a.mime))
        } catch (e: ApiException) {
            snackbar.showSnackbar(if (e.status == 0) "Adding files needs a connection to your server." else (e.message ?: "The file couldn't be added"))
        } catch (e: Exception) {
            snackbar.showSnackbar("The file couldn't be added")
        } finally {
            busy = null
        }
    }

    val picturePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri: Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            attach("Adding the picture…") {
                val (name, mime, bytes) = withContext(Dispatchers.IO) { readPicture(context, uri) }
                repo.upload(id, name, mime, bytes)
            }
        }
    }
    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            attach("Adding the file…") {
                val (name, mime, size) = withContext(Dispatchers.IO) { describe(context, uri) }
                if (mime.startsWith("image/") && mime != "image/gif" && mime != "image/svg+xml") {
                    val (n, m, bytes) = withContext(Dispatchers.IO) { readPicture(context, uri) }
                    repo.upload(id, n, m, bytes)
                } else {
                    repo.api.uploadStream(id, name, mime, size) { context.contentResolver.openInputStream(uri) ?: throw java.io.IOException("unreadable") }
                }
            }
        }
    }
    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/markdown")) { uri: Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            val ok = withContext(Dispatchers.IO) {
                runCatching { context.contentResolver.openOutputStream(uri, "wt")?.use { it.write(currentText(repo, id).toByteArray()) } != null }.getOrDefault(false)
            }
            snackbar.showSnackbar(if (ok) "Saved." else "Couldn't save the file there.")
        }
    }

    val events = rememberUpdatedState<(EditorEvent) -> Unit> { e ->
        when (e) {
            is EditorEvent.Ready -> Unit
            is EditorEvent.State -> if (e.id == id) repo.saveFromEditor(e.id, e.state, e.text, e.dirty)
            is EditorEvent.Status -> if (e.id == id) status = e.status
            is EditorEvent.Peers -> if (e.id == id) peers = e.names
            is EditorEvent.OpenLink -> openLink(context, repo, nav, note?.path ?: "", note?.spaceId ?: 0, e.href, { busy = it }) { scope.launch { snackbar.showSnackbar(it) } }
            is EditorEvent.OpenWiki -> {
                val target = e.target.trim()
                val found = repo.notes.value.values.filter { it.title.equals(target, ignoreCase = true) }
                    .maxByOrNull { (if (it.spaceId == note?.spaceId) 2 else 0) + (if (it.folderId == note?.folderId) 1 else 0) }
                if (found != null) nav.push(Screen.Note(found.id))
                else if (folder?.access == "read") scope.launch { snackbar.showSnackbar("There's no note called “$target”.") }
                else scope.launch {
                    val r = snackbar.showSnackbar("There's no note called “$target” yet.", actionLabel = "Create it", withDismissAction = true)
                    if (r == androidx.compose.material3.SnackbarResult.ActionPerformed) {
                        runCatching { repo.createNote(note?.folderId, target) }.onSuccess { nav.push(Screen.Note(it, focus = true)) }
                    }
                }
            }
            is EditorEvent.OpenTag -> nav.push(Screen.Notes("tag:${e.tag}"))
            is EditorEvent.OpenNote -> if (repo.notes.value.containsKey(e.id)) nav.push(Screen.Note(e.id))
            is EditorEvent.RequestImage -> picturePicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            is EditorEvent.RequestFile -> filePicker.launch(arrayOf("*/*"))
            is EditorEvent.Upload -> scope.launch {
                var result: Attachment? = null
                try {
                    if (repo.notes.value[id]?.local == true) repo.processOutbox()
                    if (repo.notes.value[id]?.local == true) throw ApiException(0, "The note isn't on the server yet")
                    val bytes = withContext(Dispatchers.Default) { android.util.Base64.decode(e.data, android.util.Base64.DEFAULT) }
                    result = repo.upload(id, e.name, e.mime, bytes)
                } catch (x: ApiException) {
                    snackbar.showSnackbar(if (x.status == 0) "Adding files needs a connection to your server." else (x.message ?: "The file couldn't be added"))
                } catch (x: Exception) {
                    snackbar.showSnackbar("The file couldn't be added")
                }
                val r = result
                bridgeRef.value?.call(
                    "uploaded",
                    JsonPrimitive(e.rid),
                    if (r == null) JsonNull else buildJsonObject { put("url", r.url.ifBlank { r.path }); put("name", r.name); put("mime", r.mime) },
                )
            }
            is EditorEvent.Message -> scope.launch { snackbar.showSnackbar(e.text) }
            is EditorEvent.Focus -> Unit
            is EditorEvent.Formula -> formulaOpen = e.editing
            is EditorEvent.SignedOut -> scope.launch { repo.syncOnce() }
        }
    }
    // The paper behind the note: what shows until the page has drawn it (never white).
    val paperArgb = (if (dark) DarkPaper else LightPaper).paper.toArgb()
    val bridge = remember { EditorPool.take(context, repo.api, paperArgb) { e -> events.value(e) }.also { bridgeRef.value = it } }

    // Open the note once: from the phone's copy, or fetched first if it isn't on the phone.
    LaunchedEffect(id) {
        repo.openNoteId = id
        val n = repo.notes.value[id] ?: run {
            missing = "This note isn't here any more. It may have been moved to the trash, or its notebook isn't shared with you now."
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
            put("width", width)
            put("platform", "android")
            put("toolbar", "phone")
            put("kind", kind)
            put("mode", if (!n.writable) "read" else noteMode)
            put("focus", focusBody && !isNew)
        }
        bridge.call("setNotes", JsonArray(repo.notes.value.values.filter { it.id != id }.map { JsonPrimitive(it.title) }.distinct().take(5000)))
        bridge.call("open", cfg)
        // The page says when it's showing the note (its status becomes "local"); until then the
        // paper covers it. If it hasn't said so in a few seconds, it's shown as it is.
        if (status == "loading" || status == "fetching") status = "opening"
        if (isNew) runCatching { titleFocus.requestFocus() }
        delay(6_000)
        if (status == "opening") status = "local"
    }

    // Notes that link here, shown under the note (online only).
    LaunchedEffect(id, note?.rev, note?.title, sync.reachable) {
        if (note == null || note.local || !sync.reachable) return@LaunchedEffect
        val list = runCatching { repo.backlinks(id) }.getOrNull() ?: return@LaunchedEffect
        bridge.call("setBacklinks", JsonArray(list.map { b -> buildJsonObject { put("id", b.id); put("title", b.title); put("excerpt", b.excerpt) } }), JsonPrimitive(id))
    }

    // A note made here reached the server: edit it live from now on.
    // (The note being left can be disposed after this one starts: it only clears its own handler.)
    DisposableEffect(id) {
        val handler: (String) -> Unit = { nid -> if (nid == id) bridge.call("goLive", JsonPrimitive(id), JsonPrimitive(repo.api.origin()), JsonPrimitive(repo.api.csrf ?: "")) }
        repo.onNoteOnServer = handler
        onDispose { if (repo.onNoteOnServer === handler) repo.onNoteOnServer = null }
    }

    LaunchedEffect(dark, textSize, align, width) {
        bridge.setPaper(paperArgb)
        bridge.call("setLook", buildJsonObject { put("theme", if (dark) "dark" else "light"); put("textSize", textSize); put("align", align); put("width", width) })
    }
    LaunchedEffect(kind) { bridge.call("setKind", JsonPrimitive(kind)) }
    LaunchedEffect(mode) { bridge.call("setMode", JsonPrimitive(mode)) }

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
            // Give the page a moment to hand over its last changes, then let it go, and have a
            // fresh page waiting for the next note. (In the app's scope: this screen's own is
            // cancelled as it leaves, which used to stop this from ever running.)
            repo.scope.launch(Dispatchers.Main) {
                delay(1500)
                bridge.destroy()
                repo.syncSoon(300)
                EditorPool.prepareWhenIdle(context, repo.api, paperArgb)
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
    // With a formula open, Back puts its keyboard away (as it does the phone's own keyboard).
    BackHandler(enabled = formulaOpen) {
        formulaOpen = false
        bridge.call("exec", JsonPrimitive("formulaDone"))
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
                        modifier = Modifier.fillMaxWidth().focusRequester(titleFocus).onFocusChanged { if (!it.isFocused) commitTitle() }.semantics { contentDescription = "Title" },
                        decorationBox = { inner ->
                            Box {
                                if (title.text.isEmpty()) Text("Title", style = MaterialTheme.typography.titleLarge, color = p.faint)
                                inner()
                            }
                        },
                    )
                },
                actions = {
                    if (peers.isNotEmpty()) {
                        val names = peers.map { it.first }
                        Row(Modifier.padding(end = 4.dp).semantics { contentDescription = if (names.size == 1) "${names[0]} is here" else "${names.joinToString(", ")} are here" }) {
                            for ((n, c) in peers.take(3)) PersonDot(n, c, 24.dp)
                        }
                    }
                    IconButton(onClick = { repo.setDogear(id, !dogeared) }) {
                        Icon(if (dogeared) Icons.Outlined.Bookmark else Icons.Outlined.BookmarkBorder, if (dogeared) "Remove dog-ear" else "Dog-ear this note", tint = if (dogeared) p.fold else p.pencil)
                    }
                    if (writable) {
                        IconButton(onClick = { repo.prefs.setNoteMode(if (mode == "read") "edit" else "read") }) {
                            Icon(if (mode == "read") Icons.Outlined.Edit else Icons.AutoMirrored.Outlined.MenuBook, if (mode == "read") "Edit" else "Read", tint = p.pencil)
                        }
                    }
                    Box {
                        IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, "Note options") }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            if (writable) {
                                DropdownMenuItem(
                                    text = { Text(if (kind == "rich") "Edit as Markdown" else "Edit as rich text") },
                                    leadingIcon = { Icon(if (kind == "rich") Icons.Outlined.Code else Icons.Outlined.TextFields, null) },
                                    onClick = {
                                        menu = false
                                        repo.prefs.setEditorKind(if (kind == "rich") "markdown" else "rich")
                                        repo.prefs.setNoteMode("edit")
                                    },
                                )
                                DropdownMenuItem(text = { Text("Add a file") }, leadingIcon = { Icon(Icons.Outlined.AttachFile, null) }, onClick = { menu = false; filePicker.launch(arrayOf("*/*")) })
                            }
                            if (note?.local == false) DropdownMenuItem(text = { Text("Version history") }, leadingIcon = { Icon(Icons.Outlined.History, null) }, onClick = { menu = false; bridge.call("flush"); nav.push(Screen.History(id)) })
                            if (writable) DropdownMenuItem(text = { Text("Move to…") }, leadingIcon = { Icon(Icons.AutoMirrored.Outlined.DriveFileMove, null) }, onClick = { menu = false; moving = true })
                            if (folder?.access == "owner") DropdownMenuItem(text = { Text("Share notebook…") }, leadingIcon = { Icon(Icons.Outlined.PersonAdd, null) }, onClick = { menu = false; nav.push(Screen.Share(folder.id)) })
                            DropdownMenuItem(text = { Text("Copy link") }, leadingIcon = { Icon(Icons.Outlined.ContentCopy, null) }, onClick = {
                                menu = false
                                copyText(context, "DogEar note", repo.noteLink(id))
                                scope.launch { snackbar.showSnackbar("Link copied. It works for anyone who can see this note.") }
                            })
                            DropdownMenuItem(text = { Text("Send a copy") }, leadingIcon = { Icon(Icons.AutoMirrored.Outlined.Send, null) }, onClick = {
                                menu = false
                                val text = currentText(repo, id)
                                context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, note?.title).putExtra(Intent.EXTRA_TEXT, text), "Send a copy"))
                            })
                            DropdownMenuItem(text = { Text("Download as Markdown") }, leadingIcon = { Icon(Icons.Outlined.Download, null) }, onClick = {
                                menu = false
                                bridge.call("flush")
                                saver.launch("${note?.title ?: "Note"}.md")
                            })
                            DropdownMenuItem(text = { Text("Details") }, leadingIcon = { Icon(Icons.Outlined.Info, null) }, onClick = { menu = false; info = true })
                            if (writable) {
                                HorizontalDivider(color = p.rule)
                                DropdownMenuItem(text = { Text("Move to trash", color = p.danger) }, leadingIcon = { Icon(Icons.Outlined.Delete, null, tint = p.danger) }, onClick = { menu = false; deleting = true })
                            }
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper, scrolledContainerColor = p.paper),
            )
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().imePadding()) {
            Banner(status, writable, note?.local == true, busy)
            note?.let { MetaRow(it, people, me?.id) { t -> nav.push(Screen.Notes("tag:$t")) } }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                AndroidView(factory = { bridge.webView }, modifier = Modifier.fillMaxSize())
                // Paper over the page until it shows the note, then fading away: no flash of an
                // empty or half-drawn page.
                val covering = status == "loading" || status == "fetching" || status == "opening"
                val cover by animateFloatAsState(if (covering) 1f else 0f, if (covering) snap() else tween(durationMillis = 160), label = "cover")
                if (cover > 0f) {
                    Box(Modifier.fillMaxSize().graphicsLayer { alpha = cover }.background(p.paper), contentAlignment = Alignment.Center) {
                        // A spinner only when it takes a while; a quick open shows none at all.
                        var slow by remember { mutableStateOf(false) }
                        LaunchedEffect(Unit) {
                            delay(400)
                            slow = true
                        }
                        if (slow && covering) CircularProgressIndicator(color = p.pencil, strokeWidth = 2.5.dp, modifier = Modifier.size(28.dp))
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
                    InfoRow("Notebook", folder?.let { if (it.parentId == null) repo.folderLabel(it) else it.path } ?: "")
                    InfoRow("File", note.path)
                    InfoRow("Edited", relTime(note.updatedMs) + (note.updatedBy?.let { uid -> people[uid]?.displayName?.let { " by $it" } } ?: ""))
                    InfoRow("Created", if (note.createdMs > 0) java.text.DateFormat.getDateTimeInstance().format(java.util.Date(note.createdMs)) else "")
                    if (note.tags.isNotEmpty()) InfoRow("Tags", note.tags.joinToString("  ") { "#$it" })
                    InfoRow("Size", formatBytes(note.size))
                }
            },
            confirmButton = { TextButton(onClick = { info = false }) { Text("Done") } },
        )
    }
    if (moving && note != null) {
        FolderPicker(repo, "Move to", disabled = { it.id == note.folderId }, onDismiss = { moving = false }) { f ->
            repo.moveNote(id, f.id)
            moving = false
            scope.launch { snackbar.showSnackbar("Moved to ${repo.folderLabel(f)}") }
        }
    }
    if (deleting && note != null) {
        ConfirmDialog("Move “${note.title}” to the trash?", "You can get it back from the trash for ${repo.trashDays} days.", "Move to trash", danger = true, onDismiss = { deleting = false }) {
            deleting = false
            repo.trashNote(id)
            nav.pop()
        }
    }
}

/** The note's text as it is now on the phone. */
fun currentText(repo: Repo, id: String): String = repo.localTexts.value[id] ?: repo.db.docMeta(id)?.text ?: ""

/** "Edited 5 minutes ago by Sam", and the note's tags (each opens its list). */
@Composable
private fun MetaRow(note: io.github.au12.dogear.data.Note, people: Map<Long, io.github.au12.dogear.data.Person>, meId: Long?, onTag: (String) -> Unit) {
    val p = LocalPaper.current
    val by = note.updatedBy?.takeIf { it != meId }?.let { people[it]?.displayName }
    val edited = relTime(note.updatedMs)
    if (edited.isEmpty() && note.tags.isEmpty()) return
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 20.dp, end = 16.dp, top = 0.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (edited.isNotEmpty()) Text("Edited ${edited.lowercase()}" + (by?.let { " by $it" } ?: ""), style = MaterialTheme.typography.bodySmall, color = p.faint, maxLines = 1)
        for (t in note.tags.take(12)) {
            Spacer(Modifier.width(8.dp))
            Text(
                "#$t",
                style = MaterialTheme.typography.labelMedium,
                color = p.ink2,
                maxLines = 1,
                modifier = Modifier.clip(RoundedCornerShape(6.dp)).background(p.leaf).clickableRow { onTag(t) }.padding(horizontal = 7.dp, vertical = 3.dp),
            )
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
private fun Banner(status: String, writable: Boolean, local: Boolean, busy: String?) {
    val p = LocalPaper.current
    val (icon, text) = when {
        busy != null -> null to busy
        status == "gone" -> Icons.Outlined.Delete to "This note was moved to the trash or deleted. What's here is only on this phone."
        status == "denied" -> Icons.Outlined.Visibility to "You no longer have access to this note."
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

private fun openLink(context: Context, repo: Repo, nav: Nav, notePath: String, spaceId: Long, href: String, setBusy: (String?) -> Unit, say: (String) -> Unit) {
    val uri = Uri.parse(href)
    if (uri.scheme == null) {
        // A link to another note by its file path ("Recipes/Pancakes.md"), or to a file next to it.
        val rel = Uri.decode(href.substringBefore('#').substringBefore('?'))
        val dir = notePath.substringBeforeLast('/', "")
        val parts = (if (dir.isEmpty() || rel.startsWith("/")) emptyList() else dir.split('/')).toMutableList()
        for (seg in rel.split('/')) when (seg) {
            "", "." -> Unit
            ".." -> if (parts.isNotEmpty()) parts.removeAt(parts.size - 1)
            else -> parts += seg
        }
        val path = parts.joinToString("/")
        val target = repo.notes.value.values.firstOrNull { it.spaceId == spaceId && (it.path.equals(path, true) || it.path.equals("$path.md", true)) }
        when {
            target != null -> nav.push(Screen.Note(target.id))
            path.endsWith(".md", ignoreCase = true) -> say("That link points to a note that isn't here.")
            else -> openAttachment(context, repo, spaceId, path, setBusy, say)
        }
        return
    }
    // A file on this DogEar, linked by its server address.
    val server = repo.api.server
    val filePath = Regex("^/api/files/(\\d+)/(.+)$").find(uri.path ?: "")
    if (server != null && uri.host == server.host && filePath != null) {
        openAttachment(context, repo, filePath.groupValues[1].toLong(), Uri.decode(filePath.groupValues[2]), setBusy, say)
        return
    }
    // Like the web app: web pages and email only. Another app's links (tel:, intent:, a payment
    // app's) can be written into a shared note by someone else.
    if (uri.scheme?.lowercase() !in setOf("http", "https", "mailto")) {
        say("DogEar only opens web and email links.")
        return
    }
    try {
        context.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
    } catch (e: ActivityNotFoundException) {
        say("No app here can open that link.")
    }
}

/** A file from a note (a PDF, say): fetched with the session, then opened in the app that handles it. */
private fun openAttachment(context: Context, repo: Repo, spaceId: Long, path: String, setBusy: (String?) -> Unit, say: (String) -> Unit) {
    val name = path.substringAfterLast('/')
    setBusy("Opening $name…")
    repo.scope.launch {
        val file = try {
            val encoded = path.split('/').joinToString("/") { Uri.encode(it) }
            repo.api.file(spaceId, encoded).use { res ->
                if (!res.isSuccessful) throw java.io.IOException(if (res.code == 404) "missing" else "failed")
                val dir = File(context.cacheDir, "open").apply { mkdirs() }
                File(dir, name).also { f -> res.body.byteStream().use { input -> f.outputStream().use { input.copyTo(it) } } }
            }
        } catch (e: Exception) {
            withContext(Dispatchers.Main) {
                setBusy(null)
                say(if (e.message == "missing") "That file isn't there any more." else "Opening files needs a connection to your server.")
            }
            return@launch
        }
        withContext(Dispatchers.Main) {
            setBusy(null)
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
            val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
            try {
                context.startActivity(Intent.createChooser(Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), name))
            } catch (e: ActivityNotFoundException) {
                say("No app here can open $name.")
            }
        }
    }
}

/** A picked file's name, type and size. */
private fun describe(context: Context, uri: Uri): Triple<String, String, Long> {
    val cr = context.contentResolver
    var name = "file"
    var size = -1L
    cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
        if (c.moveToFirst()) {
            c.getString(0)?.let { name = it }
            if (!c.isNull(1)) size = c.getLong(1)
        }
    }
    val mime = cr.getType(uri) ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
    return Triple(name, mime, size)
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

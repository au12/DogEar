package io.github.au12.dogear.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.AdminPanelSettings
import androidx.compose.material.icons.outlined.Book
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.RestoreFromTrash
import androidx.compose.material.icons.outlined.Smartphone
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import io.github.au12.dogear.BuildConfig
import io.github.au12.dogear.data.FilesState
import io.github.au12.dogear.data.ApiException
import io.github.au12.dogear.data.Repo
import io.github.au12.dogear.data.SearchHit
import io.github.au12.dogear.data.SessionInfo
import io.github.au12.dogear.data.TrashItem
import io.github.au12.dogear.editor.EditorBridge
import io.github.au12.dogear.editor.EditorEvent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// ---------------------------------------------------------------- search

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SearchScreen(repo: Repo, nav: Nav, initial: String) {
    val p = LocalPaper.current
    var q by remember { mutableStateOf(initial) }
    var hits by remember { mutableStateOf<List<SearchHit>?>(null) }
    var offline by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    val folders by repo.folders.collectAsState()
    LaunchedEffect(Unit) { if (initial.isEmpty()) runCatching { focus.requestFocus() } }
    LaunchedEffect(q) {
        val query = q.trim()
        if (query.isEmpty()) {
            hits = null
            return@LaunchedEffect
        }
        delay(250)
        try {
            hits = repo.search(query)
            offline = false
        } catch (e: ApiException) {
            hits = repo.searchLocal(query)
            offline = e.offline
        }
    }
    Scaffold(
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = { nav.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } },
                title = {
                    BasicTextField(
                        value = q,
                        onValueChange = { q = it },
                        singleLine = true,
                        textStyle = MaterialTheme.typography.titleMedium.copy(color = p.ink),
                        cursorBrush = SolidColor(p.ink),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = {}),
                        modifier = Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = "Search notes" },
                        decorationBox = { inner ->
                            Box {
                                if (q.isEmpty()) Text("Search notes", style = MaterialTheme.typography.titleMedium, color = p.faint)
                                inner()
                            }
                        },
                    )
                },
                actions = { if (q.isNotEmpty()) IconButton(onClick = { q = "" }) { Icon(Icons.Outlined.Close, "Clear") } },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
            )
        },
    ) { pad ->
        LazyColumn(Modifier.padding(pad).fillMaxSize()) {
            if (offline) item { Text("Offline: searching what's on this phone.", style = MaterialTheme.typography.bodySmall, color = p.pencil, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) }
            val list = hits
            if (list != null && list.isEmpty()) item { EmptyState("Nothing found", "No note has “${q.trim()}” in it. Try fewer or different words.") }
            items(list ?: emptyList(), key = { it.id }) { h ->
                Column(Modifier.fillMaxWidth().clickableRow { nav.push(Screen.Note(h.id)) }.padding(horizontal = 20.dp, vertical = 13.dp)) {
                    Text(h.title, style = MaterialTheme.typography.titleMedium, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (h.snippet.isNotBlank()) Text(h.snippet.replace(Regex("[\\u0001\\u0002]|</?mark>"), "").replace(Regex("\\s+"), " "), style = MaterialTheme.typography.bodyMedium, color = p.pencil, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(listOfNotNull(relTime(h.updatedMs), folders[h.folderId]?.takeIf { it.parentId != null }?.name).joinToString("  ·  "), style = MaterialTheme.typography.bodySmall, color = p.faint)
                }
                HorizontalDivider(color = p.rule, modifier = Modifier.padding(start = 20.dp))
            }
        }
    }
}

// ---------------------------------------------------------------- trash

/** "Deleted by you", "Deleted by Sam", "Deleted outside DogEar". */
fun deletedBy(repo: Repo, t: TrashItem): String = when {
    t.origin == "external" -> "Deleted outside DogEar"
    t.trashedBy == repo.me.value?.id -> "Deleted by you"
    else -> t.trashedBy?.let { repo.people.value[it]?.displayName }?.let { "Deleted by $it" } ?: "Deleted"
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TrashScreen(repo: Repo, nav: Nav, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf<List<TrashItem>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var purging by remember { mutableStateOf<TrashItem?>(null) }
    var emptying by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    suspend fun load() {
        try {
            items = repo.trash()
            error = null
        } catch (e: ApiException) {
            error = if (e.offline) "The trash is on your server. Connect to the internet to see it." else e.message
        }
    }
    LaunchedEffect(Unit) { load() }
    val mine = items?.filter { it.spaceId == repo.me.value?.id } ?: emptyList()
    Scaffold(
        containerColor = p.paper,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = { nav.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } },
                title = { Text("Trash") },
                actions = {
                    if (mine.isNotEmpty()) Box {
                        IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, "More") }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(text = { Text("Empty trash", color = p.danger) }, onClick = { menu = false; emptying = true })
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
            )
        },
    ) { pad ->
        LazyColumn(Modifier.padding(pad).fillMaxSize()) {
            item { Text("Kept for ${repo.trashDays} days, then deleted from disk. Tap something to look at it.", style = MaterialTheme.typography.bodySmall, color = p.pencil, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) }
            error?.let { e -> item { EmptyState("Can't show the trash", e) } }
            val list = items
            if (list == null && error == null) item { Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.pencil) } }
            if (list != null && list.isEmpty()) item { EmptyState("Nothing in the trash", "Notes and notebooks you delete wait here for ${repo.trashDays} days.") }
            items(list ?: emptyList(), key = { it.id }) { t ->
                Row(Modifier.fillMaxWidth().clickableRow { nav.push(Screen.TrashPreview(t)) }.padding(start = 20.dp, end = 8.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(if (t.kind == "folder") Icons.Outlined.Book else Icons.Outlined.Description, null, tint = p.pencil)
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text(t.title, style = MaterialTheme.typography.titleSmall, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            listOfNotNull(
                                "${deletedBy(repo, t)} ${relTime(t.trashedMs).lowercase()}",
                                if (t.kind == "folder") "with ${t.itemCount} note${if (t.itemCount == 1) "" else "s"}" else null,
                            ).joinToString(", "),
                            style = MaterialTheme.typography.bodySmall,
                            color = p.faint,
                        )
                    }
                    TextButton(onClick = {
                        scope.launch {
                            try {
                                repo.restoreItem(t.id)
                                items = items?.filter { it.id != t.id }
                                snackbar.showSnackbar("Restored “${t.title}”.")
                            } catch (e: ApiException) {
                                snackbar.showSnackbar(e.message ?: "Couldn't restore it")
                            }
                        }
                    }) {
                        Icon(Icons.Outlined.RestoreFromTrash, null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Restore")
                    }
                    IconButton(onClick = { purging = t }) { Icon(Icons.Outlined.Close, "Delete “${t.title}” forever", tint = p.faint) }
                }
                HorizontalDivider(color = p.rule, modifier = Modifier.padding(start = 58.dp))
            }
        }
    }
    purging?.let { t ->
        ConfirmDialog(
            "Delete “${t.title}” for good?",
            if (t.kind == "folder") "This removes the notebook and the ${t.itemCount} note${if (t.itemCount == 1) "" else "s"} in it from disk. It can't be undone." else "This removes the file from disk. It can't be undone.",
            "Delete forever",
            danger = true,
            onDismiss = { purging = null },
        ) {
            purging = null
            scope.launch {
                try {
                    repo.purge(t.id)
                    items = items?.filter { it.id != t.id }
                } catch (e: ApiException) {
                    snackbar.showSnackbar(e.message ?: "Couldn't delete it")
                }
            }
        }
    }
    if (emptying) {
        ConfirmDialog("Empty the trash?", "${mine.size} item${if (mine.size == 1) "" else "s"} will be deleted from disk for good.", "Empty trash", danger = true, onDismiss = { emptying = false }) {
            emptying = false
            scope.launch {
                try {
                    repo.emptyTrash()
                    load()
                } catch (e: ApiException) {
                    snackbar.showSnackbar(e.message ?: "Couldn't empty the trash")
                }
            }
        }
    }
}

/** Something in the trash: the note as a page (or what a notebook held), to restore or delete. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TrashPreviewScreen(repo: Repo, nav: Nav, item: TrashItem, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val theme by repo.prefs.theme.collectAsState()
    val textSize by repo.prefs.textSize.collectAsState()
    var text by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var purging by remember { mutableStateOf(false) }
    val dark = when (theme) {
        "dark" -> true
        "light" -> false
        else -> p.dark
    }
    val bridge = remember(item.id) {
        if (item.kind != "note") null
        else EditorBridge(context, repo.api, repo.files, (if (dark) DarkPaper else LightPaper).paper.toArgb()) { e ->
            if (e is EditorEvent.OpenLink && Uri.parse(e.href).scheme in setOf("http", "https", "mailto")) {
                runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(e.href))) }
            }
        }
    }
    LaunchedEffect(item.id) {
        if (item.kind != "note") return@LaunchedEffect
        try {
            val t = repo.trashText(item.id)
            text = t
            bridge?.call("preview", buildJsonObject {
                put("text", t)
                put("spaceId", item.spaceId)
                put("notePath", item.originalPath)
                put("theme", if (dark) "dark" else "light")
                put("textSize", textSize)
                put("platform", "android")
            })
        } catch (e: ApiException) {
            error = if (e.offline) "Connect to the internet to look at it." else e.message
        }
    }
    androidx.compose.runtime.DisposableEffect(item.id) {
        onDispose { bridge?.destroy() }
    }
    val where = item.originalPath.substringBeforeLast('/', "").ifEmpty { "Unfiled" }
    Scaffold(
        containerColor = p.paper,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = { nav.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } },
                title = {
                    Column {
                        Text(item.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("Was in $where", style = MaterialTheme.typography.bodySmall, color = p.pencil, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
            )
        },
        bottomBar = {
            Row(
                Modifier.fillMaxWidth().background(p.leaf).navigationBarsPadding().padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedButton(onClick = { purging = true }, modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp)) { Text("Delete forever", color = p.danger) }
                Button(
                    onClick = {
                        scope.launch {
                            try {
                                val r = repo.restoreItem(item.id)
                                snackbar.showSnackbar("Restored “${item.title}”.")
                                nav.pop()
                                nav.pop()
                                if (r.kind == "note") nav.push(Screen.Note(r.id)) else nav.push(Screen.Notes(r.id))
                            } catch (e: ApiException) {
                                snackbar.showSnackbar(e.message ?: "Couldn't restore it")
                            }
                        }
                    },
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = p.ink, contentColor = p.paper),
                ) { Text("Restore", fontWeight = FontWeight.Bold) }
            }
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            Text(
                "${deletedBy(repo, item)} ${relTime(item.trashedMs).lowercase()}. Gone for good after ${java.text.DateFormat.getDateInstance().format(java.util.Date(item.expiresMs))}.",
                style = MaterialTheme.typography.bodySmall,
                color = p.pencil,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
            )
            HorizontalDivider(color = p.rule)
            when {
                item.kind != "note" -> EmptyState("A notebook", "It had ${item.itemCount} note${if (item.itemCount == 1) "" else "s"} in it. Restore it to see them again, with their sharing settings.")
                error != null -> EmptyState("Can't show it", error!!)
                else -> Box(Modifier.weight(1f).fillMaxWidth()) {
                    bridge?.let { b -> AndroidView(factory = { b.webView }, modifier = Modifier.fillMaxSize()) }
                    if (text == null) Box(Modifier.fillMaxSize().background(p.paper), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.pencil) }
                }
            }
        }
    }
    if (purging) {
        ConfirmDialog(
            "Delete “${item.title}” for good?",
            if (item.kind == "folder") "This removes the notebook and the ${item.itemCount} note${if (item.itemCount == 1) "" else "s"} in it from disk. It can't be undone." else "This removes the file from disk. It can't be undone.",
            "Delete forever",
            danger = true,
            onDismiss = { purging = false },
        ) {
            purging = false
            scope.launch {
                try {
                    repo.purge(item.id)
                    nav.pop()
                } catch (e: ApiException) {
                    snackbar.showSnackbar(e.message ?: "Couldn't delete it")
                }
            }
        }
    }
}

// ---------------------------------------------------------------- settings

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(repo: Repo, nav: Nav, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val me by repo.me.collectAsState()
    val theme by repo.prefs.theme.collectAsState()
    val size by repo.prefs.textSize.collectAsState()
    val align by repo.prefs.align.collectAsState()
    val width by repo.prefs.width.collectAsState()
    val kind by repo.prefs.editorKind.collectAsState()
    val noteMode by repo.prefs.noteMode.collectAsState()
    val keepAll by repo.prefs.keepAll.collectAsState()
    val sync by repo.sync.collectAsState()
    var signingOut by remember { mutableStateOf(false) }
    var storage by remember { mutableStateOf<Long?>(null) }
    val files by repo.filesState.collectAsState()
    var notesKept by remember { mutableStateOf<Pair<Int, Int>?>(null) }
    LaunchedEffect(sync.lastSyncedMs, sync.syncing, files.have / 25, files.running) {
        withContext(Dispatchers.IO) {
            storage = repo.storageUsed()
            notesKept = repo.notesKept()
        }
    }
    Scaffold(
        containerColor = p.paper,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = { nav.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } },
                title = { Text("Settings") },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
            )
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 32.dp)) {
            Row(Modifier.fillMaxWidth().padding(20.dp), verticalAlignment = Alignment.CenterVertically) {
                me?.let { PersonDot(it.displayName, it.color, 44.dp) }
                Spacer(Modifier.width(14.dp))
                Column {
                    Text(me?.displayName ?: "", style = MaterialTheme.typography.titleMedium, color = p.ink)
                    Text(listOfNotNull(me?.username, repo.prefs.server?.removePrefix("https://")?.removePrefix("http://")?.trimEnd('/')).joinToString("  ·  "), style = MaterialTheme.typography.bodySmall, color = p.pencil)
                }
            }
            HorizontalDivider(color = p.rule)
            NavRow(Icons.Outlined.Person, "Account", "Your name, colour and password") { nav.push(Screen.Account) }
            NavRow(Icons.Outlined.Lock, "Sign-in and security", if (me?.totpEnabled == true) "Two-step sign-in is on" else "Two-step sign-in is off") { nav.push(Screen.Security) }
            if (me?.role == "admin") NavRow(Icons.Outlined.AdminPanelSettings, "People and security", "Who can use this DogEar, and how they sign in") { nav.push(Screen.Admin) }
            HorizontalDivider(color = p.rule)

            SectionLabel("Appearance", Modifier.padding(top = 12.dp))
            Choice("Theme", listOf("system" to "Match phone", "light" to "Light", "dark" to "Dark"), theme) { repo.prefs.setTheme(it) }
            Choice("Text size in notes", listOf("small" to "Smaller", "normal" to "Medium", "large" to "Larger"), size) { repo.prefs.setTextSize(it) }
            Choice("Note position", listOf("left" to "Left", "center" to "Centered"), align) { repo.prefs.setAlign(it) }
            Choice("Line length", listOf("narrow" to "Comfortable", "wide" to "Wide"), width) { repo.prefs.setWidth(it) }
            Text("Position and line length matter on a wide screen (a tablet, or the phone sideways). These settings apply on this phone.", style = MaterialTheme.typography.bodySmall, color = p.pencil, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))

            SectionLabel("Writing", Modifier.padding(top = 12.dp))
            Choice("Write notes as", listOf("rich" to "Rich text", "markdown" to "Markdown"), kind) { repo.prefs.setEditorKind(it) }
            Choice("Open notes for", listOf("edit" to "Writing", "read" to "Reading"), noteMode) { repo.prefs.setNoteMode(it) }
            Text("Rich text shows formatting as you type; Markdown shows the text as it's saved in the file. Either way it's the same note.", style = MaterialTheme.typography.bodySmall, color = p.pencil, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))

            SectionLabel("Offline", Modifier.padding(top = 12.dp))
            Row(Modifier.fillMaxWidth().clickableRow { repo.prefs.setKeepAll(!keepAll); if (!keepAll) repo.syncSoon() }.padding(horizontal = 20.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Keep every note on this phone", style = MaterialTheme.typography.bodyLarge, color = p.ink)
                    Text("With their pictures and files, so any note opens and can be edited without a connection. Off: only what you've opened is kept.", style = MaterialTheme.typography.bodySmall, color = p.pencil)
                }
                Switch(checked = keepAll, onCheckedChange = { repo.prefs.setKeepAll(it); if (it) repo.syncSoon() }, colors = SwitchDefaults.colors(checkedTrackColor = p.ink, checkedThumbColor = p.paper))
            }
            Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                notesKept?.let { (have, total) ->
                    Text(if (have == total) "Notes: all $total on this phone." else "Notes: $have of $total on this phone.", style = MaterialTheme.typography.bodyMedium, color = p.pencil)
                }
                filesLine(files, keepAll)?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = if (files.full) p.danger else p.pencil) }
                Text(storage?.let { "${formatBytes(it)} kept on this phone." } ?: "", style = MaterialTheme.typography.bodyMedium, color = p.pencil)
                Text(
                    when {
                        !sync.reachable -> "Offline. " + if (sync.pending > 0) "${sync.pending} change${if (sync.pending == 1) "" else "s"} waiting to be sent." else "Nothing waiting to be sent."
                        sync.syncing -> "Syncing…"
                        sync.pending > 0 -> "${sync.pending} change${if (sync.pending == 1) "" else "s"} waiting to be sent."
                        sync.lastSyncedMs > 0 -> "Nothing waiting to be sent. Synced ${relTime(sync.lastSyncedMs).lowercase()}."
                        else -> ""
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = p.pencil,
                )
                OutlinedButton(onClick = { scope.launch { repo.syncOnce(); snackbar.showSnackbar(if (repo.sync.value.reachable) "Synced." else "Can't reach your server right now.") } }, shape = RoundedCornerShape(10.dp), modifier = Modifier.padding(top = 4.dp)) { Text("Sync now") }
            }

            SectionLabel("About", Modifier.padding(top = 20.dp))
            Text(
                "DogEar for Android ${BuildConfig.VERSION_NAME}" + if (repo.serverVersion.isNotBlank()) "\nServer ${repo.serverVersion}" else "",
                style = MaterialTheme.typography.bodyMedium,
                color = p.ink2,
                modifier = Modifier.padding(horizontal = 20.dp),
            )
            Text(
                "Every note is a Markdown file named after its title, in a folder per notebook on your server. Deleted notes stay in the trash for ${repo.trashDays} days, and a note's earlier versions are kept in its history.",
                style = MaterialTheme.typography.bodySmall,
                color = p.pencil,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
            )
            TextButton(onClick = { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/au12/DogEar"))) } }, modifier = Modifier.padding(horizontal = 8.dp)) {
                Text("Source and help on GitHub")
            }
            HorizontalDivider(color = p.rule, modifier = Modifier.padding(top = 8.dp))
            Row(Modifier.fillMaxWidth().clickableRow { signingOut = true }.padding(horizontal = 20.dp, vertical = 16.dp)) {
                Text("Sign out", style = MaterialTheme.typography.bodyLarge, color = p.danger)
            }
        }
    }
    if (signingOut) {
        val pending = sync.pending
        ConfirmDialog(
            "Sign out?",
            if (pending > 0) "$pending change${if (pending == 1) " hasn't" else "s haven't"} reached your server yet and will be lost. Sync first if you can." else "Your notes stay on your server. This phone forgets them until you sign in again.",
            "Sign out",
            danger = true,
            onDismiss = { signingOut = false },
        ) {
            signingOut = false
            scope.launch {
                repo.signOut()
                nav.home("all")
            }
        }
    }
}

/** Whether every picture and file is on the phone, in words. */
private fun filesLine(f: FilesState, keepAll: Boolean): String? = when {
    f.oldServer -> "Pictures and files: update your server to 1.5.2 or newer to keep them all here."
    !f.known -> null
    f.total == 0 -> "No pictures or files in your notes."
    f.missing == 0 -> "Pictures and files: all ${f.total} on this phone."
    f.running -> "Pictures and files: ${f.have} of ${f.total} on this phone, getting the rest…"
    f.full -> "Pictures and files: ${f.have} of ${f.total} on this phone. There isn't room for the rest."
    keepAll -> "Pictures and files: ${f.have} of ${f.total} on this phone. The rest come when your server can be reached."
    else -> "Pictures and files: ${f.have} of ${f.total} on this phone."
}

@Composable
private fun NavRow(icon: androidx.compose.ui.graphics.vector.ImageVector, title: String, sub: String, onClick: () -> Unit) {
    val p = LocalPaper.current
    Row(Modifier.fillMaxWidth().clickableRow(onClick).padding(horizontal = 20.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = p.pencil)
        Spacer(Modifier.width(18.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = p.ink)
            Text(sub, style = MaterialTheme.typography.bodySmall, color = p.pencil, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Chevron()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Choice(label: String, options: List<Pair<String, String>>, value: String, onPick: (String) -> Unit) {
    val p = LocalPaper.current
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, style = MaterialTheme.typography.bodyLarge, color = p.ink)
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            options.forEachIndexed { i, (key, text) ->
                SegmentedButton(
                    selected = value == key,
                    onClick = { onPick(key) },
                    shape = SegmentedButtonDefaults.itemShape(i, options.size),
                    colors = SegmentedButtonDefaults.colors(activeContainerColor = p.ink, activeContentColor = p.paper, inactiveContainerColor = p.paper, inactiveContentColor = p.ink, activeBorderColor = p.ink, inactiveBorderColor = p.rule),
                    icon = {},
                ) { Text(text, maxLines = 1) }
            }
        }
    }
}

@Composable
fun paperFieldColors() = LocalPaper.current.let { p ->
    OutlinedTextFieldDefaults.colors(
        focusedBorderColor = p.ink,
        unfocusedBorderColor = p.rule,
        focusedContainerColor = p.paper,
        unfocusedContainerColor = p.paper,
        cursorColor = p.ink,
        focusedLabelColor = p.ink,
    )
}

/** A filled button in ink, the main thing to do on a screen. */
@Composable
fun InkButton(label: String, enabled: Boolean = true, busy: Boolean = false, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val p = LocalPaper.current
    Button(
        onClick = onClick,
        enabled = enabled && !busy,
        modifier = modifier.height(48.dp),
        shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors(containerColor = p.ink, contentColor = p.paper, disabledContainerColor = p.rule, disabledContentColor = p.faint),
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(20.dp), color = p.paper, strokeWidth = 2.dp) else Text(label, fontWeight = FontWeight.Bold)
    }
}

// ---------------------------------------------------------------- your account

private val COLORS = listOf("#c2410c", "#6741d9", "#1864ab", "#c2255c", "#0b7285", "#a15c07", "#2b8a3e", "#862e9c")

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun AccountScreen(repo: Repo, nav: Nav, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    val me by repo.me.collectAsState()
    var name by remember { mutableStateOf(me?.displayName ?: "") }
    var current by remember { mutableStateOf("") }
    var next by remember { mutableStateOf("") }
    var again by remember { mutableStateOf("") }
    var pwError by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    fun errorText(e: ApiException) = if (e.offline) "Can't reach your server right now." else (e.message ?: "That didn't work")
    Scaffold(
        containerColor = p.paper,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = { nav.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } },
                title = { Text("Account") },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
            )
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                me?.let { PersonDot(it.displayName, it.color, 48.dp) }
                Spacer(Modifier.width(14.dp))
                Text("Signed in as ${me?.username}. Your notes live in the “${me?.username}” folder.", style = MaterialTheme.typography.bodyMedium, color = p.pencil)
            }
            OutlinedTextField(
                value = name,
                onValueChange = { name = it.take(60) },
                label = { Text("Name") },
                supportingText = { Text("Shown to people you share with, and next to your cursor.") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = paperFieldColors(),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = {
                    scope.launch {
                        try {
                            repo.setName(name)
                            snackbar.showSnackbar("Name saved.")
                        } catch (e: ApiException) {
                            snackbar.showSnackbar(errorText(e))
                        }
                    }
                }),
                trailingIcon = {
                    if (name.isNotBlank() && name != me?.displayName) TextButton(onClick = {
                        scope.launch {
                            try {
                                repo.setName(name)
                                snackbar.showSnackbar("Name saved.")
                            } catch (e: ApiException) {
                                snackbar.showSnackbar(errorText(e))
                            }
                        }
                    }) { Text("Save") }
                },
            )
            Text("Your colour", style = MaterialTheme.typography.labelLarge, color = p.ink)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                for (c in COLORS) {
                    val on = me?.color.equals(c, ignoreCase = true)
                    Box(
                        Modifier.size(40.dp).clip(CircleShape).background(parseColor(c))
                            .then(if (on) Modifier.border(3.dp, p.ink, CircleShape) else Modifier)
                            .clickableRow {
                                scope.launch {
                                    try {
                                        repo.setColor(c)
                                    } catch (e: ApiException) {
                                        snackbar.showSnackbar(errorText(e))
                                    }
                                }
                            }
                            .semantics { contentDescription = "Use colour $c" + if (on) " (chosen)" else "" },
                        contentAlignment = Alignment.Center,
                    ) { if (on) Icon(Icons.Outlined.Check, null, tint = Color.White, modifier = Modifier.size(20.dp)) }
                }
            }
            Text("Your cursor, your dog-ears and your initials use it.", style = MaterialTheme.typography.bodySmall, color = p.pencil)

            HorizontalDivider(color = p.rule, modifier = Modifier.padding(vertical = 6.dp))
            Text("Password", style = MaterialTheme.typography.titleMedium, color = p.ink)
            PasswordField("Current password", current) { current = it }
            PasswordField("New password", next, "At least 10 characters. Changing it signs you out everywhere else.") { next = it }
            PasswordField("New password again", again) { again = it }
            pwError?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
            InkButton("Change password", enabled = current.isNotEmpty() && next.isNotEmpty() && again.isNotEmpty(), busy = busy, modifier = Modifier.fillMaxWidth()) {
                pwError = null
                if (next != again) {
                    pwError = "The new passwords don't match"
                    return@InkButton
                }
                busy = true
                scope.launch {
                    try {
                        val n = repo.changePassword(current, next)
                        current = ""; next = ""; again = ""
                        snackbar.showSnackbar(if (n > 0) "Password changed. Signed out $n other session${if (n == 1) "" else "s"}." else "Password changed.")
                    } catch (e: ApiException) {
                        pwError = errorText(e)
                    } finally {
                        busy = false
                    }
                }
            }
        }
    }
}

@Composable
fun PasswordField(label: String, value: String, hint: String? = null, onChange: (String) -> Unit) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        label = { Text(label) },
        supportingText = hint?.let { { Text(it) } },
        singleLine = true,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Next),
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = paperFieldColors(),
    )
}

// ---------------------------------------------------------------- sign-in and security

fun deviceName(ua: String?): String {
    if (ua.isNullOrBlank()) return "Unknown device"
    Regex("DogEar-Android/[\\d.]+").find(ua)?.let { return "DogEar app on Android" }
    if (ua.contains("DogEar-iOS")) return "DogEar app on iPhone or iPad"
    if (ua.contains("DogEar-macOS")) return "DogEar app on a Mac"
    val browser = when {
        ua.contains("Edg/") -> "Edge"
        ua.contains("Firefox/") -> "Firefox"
        ua.contains("Chrome/") -> "Chrome"
        ua.contains("Safari/") -> "Safari"
        else -> "Browser"
    }
    val os = when {
        ua.contains("iPhone") -> "iPhone"
        ua.contains("iPad") -> "iPad"
        ua.contains("Android") -> "Android"
        ua.contains("Mac OS X") -> "Mac"
        ua.contains("Windows") -> "Windows"
        ua.contains("Linux") -> "Linux"
        else -> ""
    }
    return if (os.isNotEmpty()) "$browser on $os" else browser
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SecurityScreen(repo: Repo, nav: Nav, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    val me by repo.me.collectAsState()
    var sessions by remember { mutableStateOf<List<SessionInfo>?>(null) }
    var settingUp by remember { mutableStateOf(false) }
    var turningOff by remember { mutableStateOf(false) }
    var askingCodes by remember { mutableStateOf(false) }
    var codes by remember { mutableStateOf<List<String>?>(null) }
    var endingOthers by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    suspend fun load() {
        try {
            sessions = repo.sessions()
            error = null
        } catch (e: ApiException) {
            error = if (e.offline) "Connect to the internet to see where you're signed in." else e.message
        }
    }
    LaunchedEffect(Unit) {
        runCatching { repo.refreshMe() }
        load()
    }
    Scaffold(
        containerColor = p.paper,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = { nav.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } },
                title = { Text("Sign-in and security") },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
            )
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 32.dp)) {
            SectionLabel("Two-step sign-in", Modifier.padding(top = 8.dp))
            Column(Modifier.padding(horizontal = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                val u = me
                when {
                    u == null -> Unit
                    u.totpEnabled -> {
                        Text("On. Signing in asks for a code from your authenticator app. You have ${u.recoveryCodesLeft} unused recovery code${if (u.recoveryCodesLeft == 1) "" else "s"}.", style = MaterialTheme.typography.bodyMedium, color = p.ink2)
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            OutlinedButton(onClick = { askingCodes = true }, shape = RoundedCornerShape(10.dp)) { Text("New recovery codes") }
                            OutlinedButton(onClick = { turningOff = true }, shape = RoundedCornerShape(10.dp)) { Text("Turn off", color = p.danger) }
                        }
                    }
                    settingUp -> TotpSetup(repo, onCancel = { settingUp = false }) {
                        settingUp = false
                        scope.launch { snackbar.showSnackbar("Two-step sign-in is on.") }
                    }
                    else -> {
                        Text("Off. Turn it on so a stolen password isn't enough to get into your notes from the internet.", style = MaterialTheme.typography.bodyMedium, color = p.ink2)
                        InkButton("Turn on two-step sign-in") { settingUp = true }
                    }
                }
            }
            HorizontalDivider(color = p.rule, modifier = Modifier.padding(top = 20.dp))
            SectionLabel("Where you're signed in", Modifier.padding(top = 8.dp))
            error?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = p.pencil, modifier = Modifier.padding(horizontal = 20.dp)) }
            if (sessions == null && error == null) Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.pencil) }
            for (s in sessions ?: emptyList()) {
                Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(if (Regex("iPhone|Android|iPad").containsMatchIn(s.userAgent ?: "")) Icons.Outlined.Smartphone else Icons.Outlined.Computer, null, tint = p.pencil)
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text(deviceName(s.userAgent) + if (s.current) "  ·  This phone" else "", style = MaterialTheme.typography.titleSmall, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("${s.ip ?: "unknown address"}, active ${relTime(s.lastSeenMs).lowercase()}", style = MaterialTheme.typography.bodySmall, color = p.pencil)
                    }
                    if (!s.current) TextButton(onClick = {
                        scope.launch {
                            try {
                                repo.endSession(s.id)
                                load()
                                snackbar.showSnackbar("Signed out that device.")
                            } catch (e: ApiException) {
                                snackbar.showSnackbar(e.message ?: "Couldn't sign it out")
                            }
                        }
                    }) { Text("Sign out") }
                }
                HorizontalDivider(color = p.rule, modifier = Modifier.padding(start = 58.dp))
            }
            if ((sessions?.size ?: 0) > 1) {
                OutlinedButton(onClick = { endingOthers = true }, shape = RoundedCornerShape(10.dp), modifier = Modifier.padding(horizontal = 20.dp, vertical = 14.dp)) { Text("Sign out everywhere else") }
            }
        }
    }
    if (endingOthers) {
        ConfirmDialog("Sign out everywhere else?", "Every other browser and device signed in as you is signed out. This phone stays signed in.", "Sign out others", onDismiss = { endingOthers = false }) {
            endingOthers = false
            scope.launch {
                try {
                    repo.endOtherSessions()
                    load()
                    snackbar.showSnackbar("Signed out everywhere else.")
                } catch (e: ApiException) {
                    snackbar.showSnackbar(e.message ?: "That didn't work")
                }
            }
        }
    }
    if (turningOff) TurnOffTotpDialog(repo, onDismiss = { turningOff = false }) {
        turningOff = false
        scope.launch { snackbar.showSnackbar("Two-step sign-in is off.") }
    }
    if (askingCodes || codes != null) {
        val shown = codes
        if (shown != null) RecoveryCodesDialog(shown, "Your old codes no longer work. Save these somewhere safe.") { codes = null; askingCodes = false }
        else PasswordPrompt("New recovery codes", "Making new codes retires the old ones.", "Make new codes", onDismiss = { askingCodes = false }) { pw ->
            try {
                codes = repo.newRecoveryCodes(pw)
                null
            } catch (e: ApiException) {
                if (e.offline) "Can't reach your server right now." else e.message
            }
        }
    }
}

@Composable
private fun TurnOffTotpDialog(repo: Repo, onDismiss: () -> Unit, onDone: () -> Unit) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    var password by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Turn off two-step sign-in") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                PasswordField("Password", password) { password = it }
                OutlinedTextField(
                    value = code,
                    onValueChange = { code = it.take(40) },
                    label = { Text("Code from your app, or a recovery code") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    colors = paperFieldColors(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Done),
                )
                error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
            }
        },
        confirmButton = {
            TextButton(enabled = password.isNotEmpty() && code.isNotBlank() && !busy, onClick = {
                busy = true
                error = null
                scope.launch {
                    try {
                        repo.totpDisable(password, code)
                        onDone()
                    } catch (e: ApiException) {
                        error = if (e.offline) "Can't reach your server right now." else e.message
                    } finally {
                        busy = false
                    }
                }
            }) { Text("Turn off", color = p.danger) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

/** Asks for your password before something sensitive; [submit] returns an error, or null when done. */
@Composable
fun PasswordPrompt(title: String, body: String, confirm: String, onDismiss: () -> Unit, submit: suspend (String) -> String?) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    var password by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(body, style = MaterialTheme.typography.bodyMedium)
                PasswordField("Password", password) { password = it }
                error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
            }
        },
        confirmButton = {
            TextButton(enabled = password.isNotEmpty() && !busy, onClick = {
                busy = true
                scope.launch {
                    error = submit(password)
                    busy = false
                }
            }) { Text(confirm) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

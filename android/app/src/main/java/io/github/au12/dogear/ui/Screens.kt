package io.github.au12.dogear.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Book
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.RestoreFromTrash
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.au12.dogear.BuildConfig
import io.github.au12.dogear.data.ApiException
import io.github.au12.dogear.data.Repo
import io.github.au12.dogear.data.SearchHit
import io.github.au12.dogear.data.TrashItem
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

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
                        modifier = Modifier.fillMaxWidth().focusRequester(focus),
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
                    if (h.snippet.isNotBlank()) Text(h.snippet.replace(Regex("</?mark>"), "").replace(Regex("\\s+"), " "), style = MaterialTheme.typography.bodyMedium, color = p.pencil, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(listOfNotNull(relTime(h.updatedMs), folders[h.folderId]?.takeIf { it.parentId != null }?.name).joinToString("  ·  "), style = MaterialTheme.typography.bodySmall, color = p.faint)
                }
                HorizontalDivider(color = p.rule, modifier = Modifier.padding(start = 20.dp))
            }
        }
    }
}

// ---------------------------------------------------------------- trash

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TrashScreen(repo: Repo, nav: Nav, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf<List<TrashItem>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var purging by remember { mutableStateOf<TrashItem?>(null) }
    suspend fun load() {
        try {
            items = repo.trash()
            error = null
        } catch (e: ApiException) {
            error = if (e.offline) "The trash is on your server. Connect to the internet to see it." else e.message
        }
    }
    LaunchedEffect(Unit) { load() }
    Scaffold(
        containerColor = p.paper,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = { nav.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } },
                title = { Text("Trash") },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
            )
        },
    ) { pad ->
        LazyColumn(Modifier.padding(pad).fillMaxSize()) {
            item { Text("Deleted notes and notebooks stay here for ${repo.trashDays} days.", style = MaterialTheme.typography.bodySmall, color = p.pencil, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) }
            error?.let { e -> item { EmptyState("Can't show the trash", e) } }
            val list = items
            if (list == null && error == null) item { Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.pencil) } }
            if (list != null && list.isEmpty()) item { EmptyState("The trash is empty", "Deleted notes show up here.") }
            items(list ?: emptyList(), key = { it.id }) { t ->
                Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(if (t.kind == "folder") Icons.Outlined.Book else Icons.Outlined.Description, null, tint = p.pencil)
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text(t.title, style = MaterialTheme.typography.titleSmall, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            listOfNotNull("Deleted ${relTime(t.trashedMs).lowercase()}", if (t.kind == "folder" && t.itemCount > 1) "${t.itemCount} items" else null).joinToString("  ·  "),
                            style = MaterialTheme.typography.bodySmall,
                            color = p.faint,
                        )
                    }
                    TextButton(onClick = {
                        scope.launch {
                            try {
                                repo.restore(t.id)
                                items = items?.filter { it.id != t.id }
                                snackbar.showSnackbar("“${t.title}” is back")
                            } catch (e: ApiException) {
                                snackbar.showSnackbar(e.message ?: "Couldn't restore it")
                            }
                        }
                    }) {
                        Icon(Icons.Outlined.RestoreFromTrash, null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Restore")
                    }
                    IconButton(onClick = { purging = t }) { Icon(Icons.Outlined.Close, "Delete forever", tint = p.faint) }
                }
                HorizontalDivider(color = p.rule, modifier = Modifier.padding(start = 58.dp))
            }
        }
    }
    purging?.let { t ->
        ConfirmDialog("Delete “${t.title}” forever?", "This can't be undone.", "Delete forever", danger = true, onDismiss = { purging = null }) {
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
}

// ---------------------------------------------------------------- settings

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(repo: Repo, nav: Nav) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    val me by repo.me.collectAsState()
    val theme by repo.prefs.theme.collectAsState()
    val size by repo.prefs.textSize.collectAsState()
    val align by repo.prefs.align.collectAsState()
    val keepAll by repo.prefs.keepAll.collectAsState()
    val sync by repo.sync.collectAsState()
    var signingOut by remember { mutableStateOf(false) }
    Scaffold(
        containerColor = p.paper,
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
            SectionLabel("Look", Modifier.padding(top = 12.dp))
            Choice("Theme", listOf("system" to "System", "light" to "Light", "dark" to "Dark"), theme) { repo.prefs.setTheme(it) }
            Choice("Text size in notes", listOf("small" to "Small", "normal" to "Normal", "large" to "Large"), size) { repo.prefs.setTextSize(it) }
            Choice("Note position on wide screens", listOf("left" to "Left", "center" to "Centered"), align) { repo.prefs.setAlign(it) }
            SectionLabel("Offline", Modifier.padding(top = 12.dp))
            Row(Modifier.fillMaxWidth().clickableRow { repo.prefs.setKeepAll(!keepAll) }.padding(horizontal = 20.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Keep all notes on this phone", style = MaterialTheme.typography.bodyLarge, color = p.ink)
                    Text("So every note opens offline. Off: only notes you've opened.", style = MaterialTheme.typography.bodySmall, color = p.pencil)
                }
                Switch(checked = keepAll, onCheckedChange = { repo.prefs.setKeepAll(it); if (it) repo.syncSoon() }, colors = SwitchDefaults.colors(checkedTrackColor = p.ink, checkedThumbColor = p.paper))
            }
            Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    when {
                        !sync.reachable -> "Offline" + if (sync.pending > 0) ". ${sync.pending} change${if (sync.pending == 1) "" else "s"} waiting." else "."
                        sync.syncing -> "Syncing…"
                        sync.pending > 0 -> "${sync.pending} change${if (sync.pending == 1) "" else "s"} waiting."
                        sync.lastSyncedMs > 0 -> "Synced ${relTime(sync.lastSyncedMs).lowercase()}."
                        else -> ""
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = p.pencil,
                    modifier = Modifier.weight(1f),
                )
                OutlinedButton(onClick = { scope.launch { repo.syncOnce() } }, shape = RoundedCornerShape(10.dp)) { Text("Sync now") }
            }
            SectionLabel("Account", Modifier.padding(top = 12.dp))
            Row(Modifier.fillMaxWidth().clickableRow { signingOut = true }.padding(horizontal = 20.dp, vertical = 14.dp)) {
                Text("Sign out", style = MaterialTheme.typography.bodyLarge, color = p.danger)
            }
            Text(
                "Two-step sign-in, sessions, sharing and people are in Settings on the web.",
                style = MaterialTheme.typography.bodySmall,
                color = p.pencil,
                modifier = Modifier.padding(horizontal = 20.dp),
            )
            SectionLabel("About", Modifier.padding(top = 20.dp))
            Text(
                "DogEar for Android ${BuildConfig.VERSION_NAME}" + if (repo.serverVersion.isNotBlank()) "\nServer ${repo.serverVersion}" else "",
                style = MaterialTheme.typography.bodyMedium,
                color = p.pencil,
                modifier = Modifier.padding(horizontal = 20.dp),
            )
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Choice(label: String, options: List<Pair<String, String>>, value: String, onPick: (String) -> Unit) {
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
                ) { Text(text) }
            }
        }
    }
}

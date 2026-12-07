package io.github.au12.dogear.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.ArrowDropDown
import androidx.compose.material.icons.outlined.Restore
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
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.au12.dogear.data.ApiException
import io.github.au12.dogear.data.Person
import io.github.au12.dogear.data.Repo
import io.github.au12.dogear.data.ShareEntry
import io.github.au12.dogear.data.Version
import kotlinx.coroutines.launch

// ---------------------------------------------------------------- version history

private val REASONS = mapOf("external" to "before an edit outside DogEar", "before-restore" to "before a restore")

/** Who made a version, and why it was kept. */
fun versionLine(v: Version, people: Map<Long, Person>, meId: Long?): String {
    val who = when {
        v.authors.isEmpty() -> "from outside DogEar"
        v.authors.first() == meId -> "by you"
        else -> people[v.authors.first()]?.displayName?.let { "by $it" } ?: "by someone"
    }
    return who + (REASONS[v.reason]?.let { ", $it" } ?: "")
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HistoryScreen(repo: Repo, nav: Nav, noteId: String) {
    val p = LocalPaper.current
    val notes by repo.notes.collectAsState()
    val people by repo.people.collectAsState()
    val me by repo.me.collectAsState()
    var versions by remember { mutableStateOf<List<Version>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(noteId) {
        try {
            versions = repo.history(noteId)
        } catch (e: ApiException) {
            error = if (e.offline) "A note's history is on your server. Connect to the internet to see it." else e.message
        }
    }
    Scaffold(
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = { nav.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } },
                title = {
                    Column {
                        Text("Version history")
                        notes[noteId]?.let { Text(it.title, style = MaterialTheme.typography.bodySmall, color = p.pencil, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
            )
        },
    ) { pad ->
        LazyColumn(Modifier.padding(pad).fillMaxSize()) {
            error?.let { e -> item { EmptyState("Can't show the history", e) } }
            val list = versions
            if (list == null && error == null) item { Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.pencil) } }
            if (list != null && list.isEmpty()) {
                item { EmptyState("No earlier versions yet", "DogEar keeps one every ten minutes or so while a note is being edited, plus one before anything outside DogEar changes the file.") }
            }
            items(list ?: emptyList(), key = { it.id }) { v ->
                Column(Modifier.fillMaxWidth().clickableRow { nav.push(Screen.VersionView(noteId, v)) }.padding(horizontal = 20.dp, vertical = 13.dp)) {
                    Text(relTime(v.createdMs), style = MaterialTheme.typography.titleSmall, color = p.ink)
                    Text("${fullTime(v.createdMs)}, ${versionLine(v, people, me?.id)}", style = MaterialTheme.typography.bodySmall, color = p.pencil, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                HorizontalDivider(color = p.rule, modifier = Modifier.padding(start = 20.dp))
            }
        }
    }
}

/** Line diff (longest common subsequence), good enough for notes. */
fun lineDiff(a: String, b: String): List<Pair<Char, String>> {
    val x = a.split('\n')
    val y = b.split('\n')
    if (x.size.toLong() * y.size > 4_000_000) return y.map { ' ' to it }
    val n = x.size
    val m = y.size
    val dp = Array(n + 1) { IntArray(m + 1) }
    for (i in n - 1 downTo 0) for (j in m - 1 downTo 0) dp[i][j] = if (x[i] == y[j]) dp[i + 1][j + 1] + 1 else maxOf(dp[i + 1][j], dp[i][j + 1])
    val out = ArrayList<Pair<Char, String>>()
    var i = 0
    var j = 0
    while (i < n && j < m) {
        when {
            x[i] == y[j] -> { out += ' ' to x[i]; i++; j++ }
            dp[i + 1][j] >= dp[i][j + 1] -> out += '-' to x[i++]
            else -> out += '+' to y[j++]
        }
    }
    while (i < n) out += '-' to x[i++]
    while (j < m) out += '+' to y[j++]
    return out
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VersionScreen(repo: Repo, nav: Nav, noteId: String, version: Version, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    val notes by repo.notes.collectAsState()
    val people by repo.people.collectAsState()
    val me by repo.me.collectAsState()
    val note = notes[noteId]
    var text by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var changes by remember { mutableStateOf(true) }
    var confirm by remember { mutableStateOf(false) }
    var restoring by remember { mutableStateOf(false) }
    LaunchedEffect(version.id) {
        try {
            text = repo.versionText(version.id)
        } catch (e: ApiException) {
            error = if (e.offline) "Connect to the internet to see this version." else e.message
        }
    }
    val now = remember(noteId) { currentText(repo, noteId) }
    val diff = remember(text, now) { text?.let { t -> withLimit { lineDiff(now, t) } } }
    Scaffold(
        containerColor = p.paper,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = { nav.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } },
                title = {
                    Column {
                        Text(relTime(version.createdMs), maxLines = 1)
                        Text(versionLine(version, people, me?.id), style = MaterialTheme.typography.bodySmall, color = p.pencil, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
            )
        },
        bottomBar = {
            if (note?.writable == true && text != null) {
                Column(Modifier.fillMaxWidth().background(p.leaf).navigationBarsPadding().padding(horizontal = 20.dp, vertical = 12.dp)) {
                    Button(
                        onClick = { confirm = true },
                        enabled = !restoring,
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = p.ink, contentColor = p.paper),
                    ) {
                        Icon(Icons.Outlined.Restore, null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("Restore this version", fontWeight = FontWeight.Bold)
                    }
                }
            }
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            Row(Modifier.fillMaxWidth().clickableRow { changes = !changes }.padding(horizontal = 20.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Show what's different from now", style = MaterialTheme.typography.bodyMedium, color = p.ink, modifier = Modifier.weight(1f))
                Switch(checked = changes, onCheckedChange = { changes = it }, colors = SwitchDefaults.colors(checkedTrackColor = p.ink, checkedThumbColor = p.paper))
            }
            HorizontalDivider(color = p.rule)
            when {
                error != null -> EmptyState("Can't show this version", error!!)
                text == null -> Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.pencil) }
                else -> {
                    val add = if (p.dark) Color(0xFF1F3B2A) else Color(0xFFE3F4E8)
                    val del = if (p.dark) Color(0xFF45222A) else Color(0xFFFBE4E6)
                    val lines = if (changes && diff != null) diff else text!!.split('\n').map { ' ' to it }
                    LazyColumn(Modifier.fillMaxSize().horizontalScroll(rememberScrollState()).widthIn(min = 360.dp), contentPadding = androidx.compose.foundation.layout.PaddingValues(vertical = 10.dp)) {
                        items(lines.size) { i ->
                            val (op, line) = lines[i]
                            Text(
                                (if (op == ' ') "  " else "$op ") + line.ifEmpty { " " },
                                fontFamily = FontFamily.Monospace,
                                fontSize = 13.sp,
                                lineHeight = 19.sp,
                                color = if (op == '-') p.pencil else p.ink,
                                softWrap = false,
                                modifier = Modifier.background(when (op) { '+' -> add; '-' -> del; else -> Color.Transparent }).padding(horizontal = 14.dp),
                            )
                        }
                    }
                }
            }
        }
    }
    if (confirm) {
        ConfirmDialog("Restore this version?", "The note goes back to how it was ${relTime(version.createdMs).lowercase()}. What it says now is kept in the history too.", "Restore", onDismiss = { confirm = false }) {
            confirm = false
            restoring = true
            scope.launch {
                try {
                    repo.restoreVersion(version.id)
                    repo.syncSoon(300)
                    snackbar.showSnackbar("Restored. The version you replaced is kept in the history too.")
                    // Back to the note.
                    if (nav.stack.getOrNull(nav.stack.size - 2) is Screen.History) nav.pop()
                    nav.pop()
                } catch (e: ApiException) {
                    snackbar.showSnackbar(if (e.offline) "Restoring needs a connection to your server." else (e.message ?: "Couldn't restore that version"))
                } finally {
                    restoring = false
                }
            }
        }
    }
}

/** Long notes: the diff is skipped past a size where it would be slow. */
private inline fun <T> withLimit(block: () -> T): T? = runCatching { block() }.getOrNull()

// ---------------------------------------------------------------- sharing a notebook

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShareScreen(repo: Repo, nav: Nav, folderId: String, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    val folders by repo.folders.collectAsState()
    val me by repo.me.collectAsState()
    val folder = folders[folderId]
    var shares by remember { mutableStateOf<List<ShareEntry>?>(null) }
    var directory by remember { mutableStateOf<List<Person>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(folderId) {
        try {
            shares = repo.shares(folderId)
        } catch (e: ApiException) {
            error = if (e.offline) "Sharing needs a connection to your server." else e.message
        }
        directory = runCatching { repo.directory() }.getOrElse { repo.people.value.values.toList() }
    }
    val inherited = remember(folderId, folders) { repo.inheritedShares(folderId) }
    Scaffold(
        containerColor = p.paper,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = { nav.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } },
                title = { Text("Share “${folder?.let { repo.folderLabel(it) } ?: ""}”", maxLines = 1, overflow = TextOverflow.Ellipsis) },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
            )
        },
    ) { pad ->
        LazyColumn(Modifier.padding(pad).fillMaxSize()) {
            item {
                Text(
                    "Everything in this notebook is shared, including the notebooks inside it. People who can edit see each other's changes as they type.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = p.pencil,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp),
                )
            }
            error?.let { e -> item { EmptyState("Can't change sharing", e) } }
            val list = shares
            if (list == null && error == null) item { Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.pencil) } }
            val others = directory.filter { it.id != me?.id }
            if (list != null && others.isEmpty()) {
                item { EmptyState("Nobody else here yet", "There's nobody else on this DogEar. An admin can invite people under People and security.") }
            }
            if (list != null) items(others, key = { it.id }) { person ->
                val current = list.firstOrNull { it.userId == person.id }?.permission ?: "none"
                val via = inherited[person.id]
                var open by remember { mutableStateOf(false) }
                Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    PersonDot(person.displayName, person.color, 38.dp)
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text(person.displayName, style = MaterialTheme.typography.titleSmall, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            via?.let { "Already has access through ${repo.folderLabel(it.first)}" } ?: "@${person.username}",
                            style = MaterialTheme.typography.bodySmall,
                            color = p.pencil,
                            maxLines = 2,
                        )
                    }
                    Box {
                        OutlinedButton(onClick = { open = true }, shape = RoundedCornerShape(10.dp), contentPadding = androidx.compose.foundation.layout.PaddingValues(start = 12.dp, end = 6.dp)) {
                            Text(PERMISSIONS.first { it.first == current }.second, color = p.ink)
                            Icon(Icons.Outlined.ArrowDropDown, "Access for ${person.displayName}", tint = p.pencil)
                        }
                        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                            for ((key, label) in PERMISSIONS) {
                                DropdownMenuItem(text = { Text(label, fontWeight = if (key == current) FontWeight.Bold else FontWeight.Normal) }, onClick = {
                                    open = false
                                    if (key == current) return@DropdownMenuItem
                                    scope.launch {
                                        try {
                                            shares = repo.setShare(folderId, person.id, key)
                                        } catch (e: ApiException) {
                                            snackbar.showSnackbar(if (e.offline) "Sharing needs a connection to your server." else (e.message ?: "Couldn't change sharing"))
                                        }
                                    }
                                })
                            }
                        }
                    }
                }
                HorizontalDivider(color = p.rule, modifier = Modifier.padding(start = 72.dp))
            }
        }
    }
}

private val PERMISSIONS = listOf("none" to "No access", "read" to "Can read", "write" to "Can edit")

package io.github.au12.dogear.ui

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.PersonRemove
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.au12.dogear.data.AdminUser
import io.github.au12.dogear.data.ApiException
import io.github.au12.dogear.data.AuditRow
import io.github.au12.dogear.data.Repo
import kotlinx.coroutines.launch

private fun adminError(e: ApiException) = if (e.offline) "Can't reach your server right now." else (e.message ?: "That didn't work")

/** People and security: who can use this DogEar, and how they sign in (admins only). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AdminScreen(repo: Repo, nav: Nav, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    var tab by remember { mutableIntStateOf(0) }
    val me by repo.me.collectAsState()
    Scaffold(
        containerColor = p.paper,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            Column {
                TopAppBar(
                    navigationIcon = { IconButton(onClick = { nav.pop() }) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } },
                    title = { Text("People and security") },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
                )
                PrimaryScrollableTabRow(selectedTabIndex = tab, containerColor = p.paper, contentColor = p.ink, edgePadding = 12.dp) {
                    listOf("People", "Security", "Activity", "Maintenance").forEachIndexed { i, label ->
                        Tab(selected = tab == i, onClick = { tab = i }, text = { Text(label, maxLines = 1, softWrap = false) })
                    }
                }
            }
        },
    ) { pad ->
        Box(Modifier.padding(pad).fillMaxSize()) {
            if (me?.role != "admin") EmptyState("Admins only", "Ask whoever runs this DogEar.")
            else when (tab) {
                0 -> PeopleTab(repo, snackbar)
                1 -> SecurityTab(repo, snackbar)
                2 -> ActivityTab(repo)
                else -> MaintenanceTab(repo, snackbar)
            }
        }
    }
}

private data class MadeLink(val title: String, val link: String, val note: String)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PeopleTab(repo: Repo, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    val me by repo.me.collectAsState()
    var users by remember { mutableStateOf<List<AdminUser>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var adding by remember { mutableStateOf(false) }
    var sheetFor by remember { mutableStateOf<AdminUser?>(null) }
    var link by remember { mutableStateOf<MadeLink?>(null) }
    var confirm by remember { mutableStateOf<Pair<AdminUser, String>?>(null) }
    suspend fun load() {
        try {
            users = repo.adminUsers()
            error = null
        } catch (e: ApiException) {
            error = adminError(e)
        }
    }
    LaunchedEffect(Unit) { load() }
    fun act(u: AdminUser, what: String) {
        scope.launch {
            try {
                when (what) {
                    "link" -> {
                        val r = repo.userLink(u.id)
                        link = if (r.kind == "invite") MadeLink("Invite ${u.displayName}", r.link, "A fresh invite link. Older links stop working.")
                        else MadeLink("Password reset for ${u.displayName}", r.link, "This link lets ${u.displayName} choose a new password. It works once, for 2 days. Their current password keeps working until they use it.")
                    }
                    "2fa" -> {
                        repo.resetUser2fa(u.id)
                        snackbar.showSnackbar("Two-step sign-in is off for ${u.displayName}.")
                    }
                    "admin", "user" -> repo.setUserRole(u.id, what == "admin")
                    "disable", "enable" -> repo.setUserDisabled(u.id, what == "disable")
                    "remove" -> repo.removeUser(u.id)
                }
                load()
            } catch (e: ApiException) {
                snackbar.showSnackbar(adminError(e))
            }
        }
    }
    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = 96.dp)) {
            item { Text("Everyone here has their own notes. They see each other's only through notebooks they share.", style = MaterialTheme.typography.bodySmall, color = p.pencil, modifier = Modifier.padding(horizontal = 20.dp, vertical = 12.dp)) }
            error?.let { item { EmptyState("Can't show people", it) } }
            if (users == null && error == null) item { Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.pencil) } }
            items(users ?: emptyList(), key = { it.id }) { u ->
                Row(Modifier.fillMaxWidth().clickableRow { sheetFor = u }.padding(horizontal = 20.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    PersonDot(u.displayName, u.color, 38.dp)
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(u.displayName, style = MaterialTheme.typography.titleSmall, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                            if (u.role == "admin") Badge("Admin")
                            if (u.disabled) Badge("Can't sign in", warn = true)
                        }
                        val status = when {
                            !u.hasPassword -> if (u.pending != null) "invited, not joined yet" else "invite expired"
                            u.lastSeenMs != null -> "active ${relTime(u.lastSeenMs).lowercase()}"
                            else -> "not signed in lately"
                        }
                        Text(
                            "${u.username}, ${u.notes} note${if (u.notes == 1) "" else "s"}, $status" + if (u.hasPassword) (if (u.totpEnabled) ", two-step on" else ", two-step off") else "",
                            style = MaterialTheme.typography.bodySmall,
                            color = p.pencil,
                            maxLines = 2,
                        )
                    }
                }
                HorizontalDivider(color = p.rule, modifier = Modifier.padding(start = 72.dp))
            }
        }
        ExtendedFloatingActionButton(
            onClick = { adding = true },
            containerColor = p.ink,
            contentColor = p.paper,
            icon = { Icon(Icons.Outlined.PersonAdd, null) },
            text = { Text("Add person") },
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier.align(Alignment.BottomEnd).padding(20.dp).navigationBarsPadding(),
        )
    }

    sheetFor?.let { u ->
        val self = u.id == me?.id
        ModalBottomSheet(onDismissRequest = { sheetFor = null }, containerColor = p.paper) {
            Text(u.displayName, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 24.dp, vertical = 4.dp))
            Spacer(Modifier.height(8.dp))
            SheetAction(Icons.Outlined.Link, if (u.hasPassword) "Make a password reset link" else "Make a new invite link") { sheetFor = null; act(u, "link") }
            if (u.totpEnabled) SheetAction(Icons.Outlined.Key, "Turn off two-step sign-in") { sheetFor = null; confirm = u to "2fa" }
            if (!self) {
                SheetAction(Icons.Outlined.Shield, if (u.role == "admin") "Make a regular member" else "Make an admin") { sheetFor = null; act(u, if (u.role == "admin") "user" else "admin") }
                SheetAction(Icons.Outlined.Block, if (u.disabled) "Let them sign in again" else "Stop them signing in") { sheetFor = null; act(u, if (u.disabled) "enable" else "disable") }
                SheetAction(Icons.Outlined.PersonRemove, "Remove", danger = true) { sheetFor = null; confirm = u to "remove" }
            }
            Spacer(Modifier.height(24.dp).navigationBarsPadding())
        }
    }
    confirm?.let { (u, what) ->
        if (what == "2fa") ConfirmDialog("Turn off two-step sign-in for ${u.displayName}?", "Do this if they lost their phone and their recovery codes. They are signed out everywhere.", "Turn off", danger = true, onDismiss = { confirm = null }) {
            confirm = null
            act(u, "2fa")
        } else ConfirmDialog("Remove ${u.displayName}?", "They can't sign in any more and their shares end. Their files stay in the “${u.username}” folder; nothing is deleted from disk.", "Remove", danger = true, onDismiss = { confirm = null }) {
            confirm = null
            act(u, "remove")
        }
    }
    if (adding) AddPersonDialog(repo, onDismiss = { adding = false }) { added ->
        adding = false
        link = MadeLink(
            "Invite ${added.user.displayName}",
            added.link,
            "Send this link to ${added.user.displayName}. It lets them choose a password and works once, for 7 days." + if (added.adoptedFolder) " The existing “${added.user.username}” folder in your notes folder became their notes." else "",
        )
        scope.launch { load() }
    }
    link?.let { l -> LinkDialog(l) { link = null } }
}

@Composable
private fun Badge(text: String, warn: Boolean = false) {
    val p = LocalPaper.current
    Text(
        text,
        style = MaterialTheme.typography.labelSmall,
        color = if (warn) p.danger else p.ink2,
        modifier = Modifier.padding(start = 8.dp).clip(RoundedCornerShape(6.dp)).background(p.leaf).padding(horizontal = 6.dp, vertical = 2.dp),
        maxLines = 1,
    )
}

@Composable
private fun AddPersonDialog(repo: Repo, onDismiss: () -> Unit, onAdded: (io.github.au12.dogear.data.AddedUser) -> Unit) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var admin by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Add a person") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it.take(60) },
                    label = { Text("Name") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    colors = paperFieldColors(),
                )
                OutlinedTextField(
                    value = username,
                    onValueChange = { username = it.lowercase().filter { c -> c.isLetterOrDigit() || c == '-' || c == '_' }.take(32) },
                    label = { Text("Username") },
                    supportingText = { Text("Their notes go in a folder with this name. If that folder already exists in your notes folder, it becomes theirs.") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, autoCorrectEnabled = false),
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    colors = paperFieldColors(),
                )
                Row(Modifier.fillMaxWidth().clickableRow { admin = !admin }.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Admin (can add and manage people)", style = MaterialTheme.typography.bodyMedium, color = p.ink, modifier = Modifier.weight(1f))
                    Switch(checked = admin, onCheckedChange = { admin = it }, colors = SwitchDefaults.colors(checkedTrackColor = p.ink, checkedThumbColor = p.paper))
                }
                error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
            }
        },
        confirmButton = {
            TextButton(enabled = name.isNotBlank() && username.length >= 2 && !busy, onClick = {
                busy = true
                error = null
                scope.launch {
                    try {
                        onAdded(repo.addUser(name, username, admin))
                    } catch (e: ApiException) {
                        error = adminError(e)
                    } finally {
                        busy = false
                    }
                }
            }) { Text("Add and make invite link") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun LinkDialog(l: MadeLink, onDone: () -> Unit) {
    val p = LocalPaper.current
    val context = LocalContext.current
    AlertDialog(
        onDismissRequest = onDone,
        title = { Text(l.title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(l.note, style = MaterialTheme.typography.bodyMedium)
                SelectionContainer {
                    Text(l.link, fontFamily = FontFamily.Monospace, fontSize = 13.sp, color = p.ink, modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(p.leaf).padding(12.dp))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedButton(onClick = { copyText(context, "DogEar link", l.link) }, shape = RoundedCornerShape(10.dp)) { Text("Copy") }
                    OutlinedButton(onClick = {
                        context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, l.link), l.title))
                    }, shape = RoundedCornerShape(10.dp)) { Text("Send…") }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDone) { Text("Done") } },
    )
}

@Composable
private fun SecurityTab(repo: Repo, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    val me by repo.me.collectAsState()
    var require by remember { mutableStateOf<Boolean?>(null) }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        try {
            require = repo.adminSettings().require2fa
        } catch (e: ApiException) {
            snackbar.showSnackbar(adminError(e))
        }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Require two-step sign-in for everyone", style = MaterialTheme.typography.bodyLarge, color = p.ink)
                Text("People without it are walked through setting it up the next time they sign in." + if (me?.totpEnabled != true) " Turn it on for yourself first, in Settings." else "", style = MaterialTheme.typography.bodySmall, color = p.pencil)
            }
            Switch(
                checked = require == true,
                enabled = require != null && !busy,
                onCheckedChange = { on ->
                    busy = true
                    scope.launch {
                        try {
                            require = repo.setRequire2fa(on).require2fa
                            snackbar.showSnackbar(if (require == true) "Everyone will be asked to set up two-step sign-in." else "Two-step sign-in is optional again.")
                        } catch (e: ApiException) {
                            snackbar.showSnackbar(adminError(e))
                        } finally {
                            busy = false
                        }
                    }
                },
                colors = SwitchDefaults.colors(checkedTrackColor = p.ink, checkedThumbColor = p.paper),
            )
        }
        HorizontalDivider(color = p.rule)
        Text("Already in place", style = MaterialTheme.typography.titleSmall, color = p.ink)
        Text("Passwords are hashed with argon2id. Sign-ins are rate limited per address and per account, and every failure is logged in a line fail2ban or CrowdSec can match:", style = MaterialTheme.typography.bodyMedium, color = p.ink2)
        Text("dogear-security: authentication failure for \"name\" from 203.0.113.7", fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = p.ink, modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(p.leaf).padding(10.dp))
        Text("Requests from other sites are refused, the web app allows no third-party scripts, and live editing only accepts connections from your server's own address. Set DOGEAR_BASE_URL to the address you use through your reverse proxy.", style = MaterialTheme.typography.bodyMedium, color = p.ink2)
    }
}

private val EVENTS = mapOf(
    "login" to "Signed in",
    "login.failed" to "Failed sign-in",
    "setup" to "Set up DogEar",
    "invite.accepted" to "Joined",
    "password.reset" to "Reset password",
    "password.changed" to "Changed password",
    "2fa.enabled" to "Turned on two-step sign-in",
    "2fa.disabled" to "Turned off two-step sign-in",
    "2fa.recovery-codes" to "Made new recovery codes",
    "2fa.reset-by-admin" to "Turned off two-step sign-in for",
    "user.created" to "Added",
    "user.removed" to "Removed",
    "user.disabled" to "Stopped sign-ins for",
    "user.enabled" to "Allowed sign-ins for",
    "user.invite-link" to "Made an invite link for",
    "user.reset-link" to "Made a reset link for",
    "share.set" to "Shared a notebook",
    "share.removed" to "Stopped sharing a notebook",
    "sessions.revoked" to "Signed out other devices",
    "settings.require2fa.on" to "Required two-step sign-in",
    "settings.require2fa.off" to "Made two-step sign-in optional",
    "import.joplin" to "Converted Joplin data",
    "rescan" to "Rescanned the notes folder",
)

@Composable
private fun ActivityTab(repo: Repo) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    var rows by remember { mutableStateOf<List<AuditRow>?>(null) }
    var more by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        try {
            val r = repo.audit()
            rows = r
            more = r.size == 100
        } catch (e: ApiException) {
            error = adminError(e)
        }
    }
    LazyColumn(Modifier.fillMaxSize()) {
        error?.let { item { EmptyState("Can't show activity", it) } }
        if (rows == null && error == null) item { Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.pencil) } }
        items(rows ?: emptyList(), key = { it.id }) { r ->
            Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp)) {
                val what = (EVENTS[r.event] ?: r.event) + if (!r.detail.isNullOrBlank() && r.event != "login" && r.event != "login.failed") " ${r.detail}" else ""
                Text(listOfNotNull(r.username, what).joinToString(": "), style = MaterialTheme.typography.bodyMedium, color = if (r.event == "login.failed") p.danger else p.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(listOfNotNull(fullTime(r.tsMs), r.ip).joinToString("  ·  "), style = MaterialTheme.typography.bodySmall, color = p.faint)
            }
            HorizontalDivider(color = p.rule, modifier = Modifier.padding(start = 20.dp))
        }
        if (more) item {
            TextButton(onClick = {
                scope.launch {
                    val last = rows?.lastOrNull()?.id ?: return@launch
                    val r = runCatching { repo.audit(last) }.getOrNull() ?: return@launch
                    rows = (rows ?: emptyList()) + r
                    more = r.size == 100
                }
            }, modifier = Modifier.padding(12.dp)) { Text("Older") }
        }
    }
}

@Composable
private fun MaintenanceTab(repo: Repo, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Rescan the notes folder", style = MaterialTheme.typography.titleSmall, color = p.ink)
        Text("DogEar watches the folder for changes and checks it again every few minutes. If you copied in a lot of files and want them now, rescan.", style = MaterialTheme.typography.bodyMedium, color = p.ink2)
        InkButton(if (busy) "Scanning…" else "Rescan now", busy = busy) {
            busy = true
            scope.launch {
                try {
                    val t = repo.rescan()
                    repo.syncSoon(200)
                    snackbar.showSnackbar("Rescanned: ${t.added} new, ${t.changed} changed, ${t.removed} gone.")
                } catch (e: ApiException) {
                    snackbar.showSnackbar(adminError(e))
                } finally {
                    busy = false
                }
            }
        }
    }
}

package io.github.au12.dogear.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.automirrored.outlined.Notes
import androidx.compose.material.icons.automirrored.outlined.Sort
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AdminPanelSettings
import androidx.compose.material.icons.outlined.Book
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material.icons.outlined.Bookmarks
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.CloudSync
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.CreateNewFolder
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.DriveFileRenameOutline
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.People
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Tag
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.NavigationDrawerItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.au12.dogear.data.Folder
import io.github.au12.dogear.data.Note
import io.github.au12.dogear.data.Repo
import io.github.au12.dogear.editor.EditorPool
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The views of notes that aren't a notebook. */
fun isTagView(view: String) = view.startsWith("tag:")

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun NotesScreen(repo: Repo, nav: Nav, view: String, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val drawer = rememberDrawerState(DrawerValue.Closed)
    // Back closes the drawer (without this it went past it and left the app).
    BackHandler(enabled = drawer.isOpen) { scope.launch { drawer.close() } }
    // An editor page loaded and waiting, so the first note opened opens at once.
    val paperArgb = p.paper.toArgb()
    LaunchedEffect(Unit) {
        delay(800)
        EditorPool.prepareWhenIdle(context, repo.api, paperArgb)
    }
    val folders by repo.folders.collectAsState()
    val notes by repo.notes.collectAsState()
    val me by repo.me.collectAsState()
    val sync by repo.sync.collectAsState()
    val sort by repo.prefs.sort.collectAsState()
    val sharesOut by repo.sharesOut.collectAsState()
    var refreshing by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var sortMenu by remember { mutableStateOf(false) }
    var sheetFor by remember { mutableStateOf<Note?>(null) }
    var renaming by remember { mutableStateOf<Note?>(null) }
    var moving by remember { mutableStateOf<Note?>(null) }
    var deleting by remember { mutableStateOf<Note?>(null) }
    var newFolder by remember { mutableStateOf<String?>(null) }
    var renamingFolder by remember { mutableStateOf<Folder?>(null) }
    var movingFolder by remember { mutableStateOf<Folder?>(null) }
    var deletingFolder by remember { mutableStateOf<Folder?>(null) }

    val dogears = remember(me) { repo.dogears() }
    val tag = if (isTagView(view)) view.removePrefix("tag:") else null
    val folder = folders[view]
    val isRoot = folder != null && folder.parentId == null
    val title = when {
        view == "all" -> "All notes"
        view == "dogears" -> "Dog-ears"
        tag != null -> "#$tag"
        folder != null -> repo.folderLabel(folder)
        else -> "Notes"
    }
    val list = remember(notes, view, sort, dogears) {
        val base = when {
            view == "all" -> notes.values.toList()
            view == "dogears" -> dogears.mapNotNull { notes[it] }
            tag != null -> notes.values.filter { tag in it.tags }
            else -> notes.values.filter { it.folderId == view }
        }
        if (view == "dogears") base
        else when (sort) {
            "title" -> base.sortedBy { it.title.lowercase() }
            "created" -> base.sortedByDescending { it.createdMs }
            else -> base.sortedByDescending { it.updatedMs }
        }
    }
    val subFolders = if (folder != null) repo.children(folder.id) else emptyList()
    val writable = when {
        view == "all" || view == "dogears" || tag != null -> true
        else -> repo.canWrite(view)
    }
    val subtitle = remember(folder, sharesOut, me) {
        when {
            folder == null -> null
            folder.spaceId != me?.id -> repo.ownerName(folder.spaceId)?.let { "Shared by $it" + if (folder.access == "read") ", to read" else "" }
            else -> repo.sharedWith(folder).takeIf { it.isNotEmpty() }?.let { names -> "Shared with " + names.joinToString(", ") }
        }
    }

    ModalNavigationDrawer(
        drawerState = drawer,
        drawerContent = {
            Drawer(repo, view, dogears.count { it in notes }, onPick = {
                scope.launch { drawer.close() }
                if (!isTagView(it)) repo.prefs.lastFolder = it
                nav.home(it)
            }, onNewFolder = { newFolder = repo.myRoot()?.id }, onScreen = { s ->
                scope.launch { drawer.close() }
                nav.push(s)
            })
        },
    ) {
        val scroll = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
        Scaffold(
            modifier = Modifier.nestedScroll(scroll.nestedScrollConnection),
            containerColor = p.paper,
            snackbarHost = { SnackbarHost(snackbar) },
            topBar = {
                androidx.compose.material3.LargeTopAppBar(
                    title = {
                        Column {
                            Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            subtitle?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.pencil, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                        }
                    },
                    navigationIcon = { IconButton(onClick = { scope.launch { drawer.open() } }) { Icon(Icons.Outlined.Menu, "Notebooks") } },
                    actions = {
                        SyncBadge(sync.reachable, sync.pending, sync.syncing)
                        IconButton(onClick = { nav.push(Screen.Search()) }) { Icon(Icons.Outlined.Search, "Search") }
                        Box {
                            IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, "More") }
                            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                if (view != "dogears") DropdownMenuItem(text = { Text("Sort") }, leadingIcon = { Icon(Icons.AutoMirrored.Outlined.Sort, null) }, onClick = { menu = false; sortMenu = true })
                                if (folder != null && writable) DropdownMenuItem(text = { Text(if (isRoot) "New notebook" else "New notebook inside") }, leadingIcon = { Icon(Icons.Outlined.CreateNewFolder, null) }, onClick = { menu = false; newFolder = folder.id })
                                if (folder != null && !isRoot && writable) {
                                    DropdownMenuItem(text = { Text("Rename notebook") }, leadingIcon = { Icon(Icons.Outlined.DriveFileRenameOutline, null) }, onClick = { menu = false; renamingFolder = folder })
                                }
                                if (folder != null && folder.access == "owner") {
                                    DropdownMenuItem(text = { Text("Share…") }, leadingIcon = { Icon(Icons.Outlined.PersonAdd, null) }, onClick = { menu = false; nav.push(Screen.Share(folder.id)) })
                                }
                                if (folder != null && !isRoot && writable) {
                                    DropdownMenuItem(text = { Text("Move to…") }, leadingIcon = { Icon(Icons.AutoMirrored.Outlined.DriveFileMove, null) }, onClick = { menu = false; movingFolder = folder })
                                    DropdownMenuItem(text = { Text("Move to trash", color = p.danger) }, leadingIcon = { Icon(Icons.Outlined.Delete, null, tint = p.danger) }, onClick = { menu = false; deletingFolder = folder })
                                }
                                DropdownMenuItem(text = { Text("Settings") }, leadingIcon = { Icon(Icons.Outlined.Settings, null) }, onClick = { menu = false; nav.push(Screen.Settings) })
                            }
                            DropdownMenu(expanded = sortMenu, onDismissRequest = { sortMenu = false }) {
                                for ((key, label) in listOf("updated" to "Last edited", "created" to "Date created", "title" to "Title")) {
                                    DropdownMenuItem(text = { Text(label, fontWeight = if (sort == key) FontWeight.Bold else FontWeight.Normal) }, onClick = { repo.prefs.setSort(key); sortMenu = false })
                                }
                            }
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper, scrolledContainerColor = p.paper),
                    scrollBehavior = scroll,
                )
            },
            floatingActionButton = {
                if (writable) {
                    ExtendedFloatingActionButton(
                        onClick = {
                            val target = if (folder == null) repo.prefs.lastFolder?.takeIf { repo.canWrite(it) } ?: repo.myRoot()?.id else view
                            runCatching { repo.createNote(target) }.onSuccess { nav.push(Screen.Note(it, focus = true)) }
                        },
                        containerColor = p.fold,
                        contentColor = androidx.compose.ui.graphics.Color.White,
                        // Material hides the button's text from screen readers (it animates); the icon names it.
                        icon = { Icon(Icons.Outlined.EditNote, "New note") },
                        text = { Text("New note", fontWeight = FontWeight.Bold) },
                        shape = RoundedCornerShape(16.dp),
                    )
                }
            },
        ) { pad ->
            PullToRefreshBox(
                isRefreshing = refreshing,
                onRefresh = {
                    refreshing = true
                    scope.launch {
                        repo.syncOnce()
                        refreshing = false
                    }
                },
                modifier = Modifier.padding(pad).fillMaxSize(),
            ) {
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 112.dp)) {
                    if (subFolders.isNotEmpty()) {
                        item(key = "folders") {
                            LazyRow(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(subFolders, key = { it.id }) { f ->
                                    Row(
                                        Modifier.clip(RoundedCornerShape(10.dp)).background(p.leaf).clickableRow { nav.push(Screen.Notes(f.id)) }.padding(horizontal = 12.dp, vertical = 9.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Icon(Icons.Outlined.Book, null, tint = p.pencil, modifier = Modifier.size(18.dp))
                                        Spacer(Modifier.width(8.dp))
                                        Text(f.name, style = MaterialTheme.typography.labelLarge, color = p.ink, maxLines = 1)
                                    }
                                }
                            }
                        }
                    }
                    if (list.isEmpty()) {
                        item(key = "empty") {
                            when {
                                view == "dogears" -> EmptyState("No dog-ears yet", "Fold the corner of a note you want to find again: tap the bookmark at the top of the note.")
                                view == "all" -> EmptyState("No notes yet", "Tap New note to write your first one. Everything you write is saved on this phone and synced to your server.")
                                tag != null -> EmptyState("No notes have this tag", "Tags are words with a # in front, like #$tag, anywhere in a note.")
                                else -> EmptyState("Nothing in here yet", if (writable) "Tap New note to add one to this notebook." else "This notebook is shared with you to read; there's nothing in it yet.")
                            }
                        }
                    }
                    items(list, key = { it.id }) { n ->
                        NoteRow(
                            n,
                            folderName = if (folder == null) folders[n.folderId]?.let { if (it.parentId == null) null else it.name } else null,
                            dogeared = n.id in dogears,
                            onOpen = { nav.push(Screen.Note(n.id)) },
                            onMenu = { sheetFor = n },
                        )
                    }
                }
            }
        }
    }

    sheetFor?.let { n ->
        ModalBottomSheet(onDismissRequest = { sheetFor = null }, containerColor = p.paper) {
            Text(n.title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 24.dp, vertical = 4.dp), maxLines = 2, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(8.dp))
            val on = n.id in dogears
            SheetAction(if (on) Icons.Outlined.Bookmarks else Icons.Outlined.BookmarkBorder, if (on) "Unfold the corner (remove dog-ear)" else "Dog-ear this note") {
                repo.setDogear(n.id, !on)
                sheetFor = null
            }
            if (n.writable) {
                SheetAction(Icons.Outlined.DriveFileRenameOutline, "Rename") { renaming = n; sheetFor = null }
                SheetAction(Icons.AutoMirrored.Outlined.DriveFileMove, "Move to another notebook") { moving = n; sheetFor = null }
            }
            if (!n.local) SheetAction(Icons.Outlined.History, "Version history") { sheetFor = null; nav.push(Screen.History(n.id)) }
            SheetAction(Icons.Outlined.ContentCopy, "Copy link") {
                sheetFor = null
                copyText(context, "DogEar note", repo.noteLink(n.id))
                scope.launch { snackbar.showSnackbar("Link copied. It works for anyone who can see this note.") }
            }
            if (n.writable) SheetAction(Icons.Outlined.Delete, "Move to trash", danger = true) { deleting = n; sheetFor = null }
            Spacer(Modifier.height(24.dp).navigationBarsPadding())
        }
    }
    renaming?.let { n -> NameDialog("Rename note", n.title, "Rename", { renaming = null }) { repo.renameNote(n.id, it); renaming = null } }
    moving?.let { n ->
        FolderPicker(repo, "Move to", disabled = { it.id == n.folderId }, onDismiss = { moving = null }) { f ->
            repo.moveNote(n.id, f.id)
            moving = null
            scope.launch { snackbar.showSnackbar("Moved to ${repo.folderLabel(f)}") }
        }
    }
    deleting?.let { n ->
        ConfirmDialog("Move “${n.title}” to the trash?", "You can get it back from the trash for ${repo.trashDays} days.", "Move to trash", danger = true, onDismiss = { deleting = null }) {
            repo.trashNote(n.id)
            deleting = null
            scope.launch { snackbar.showSnackbar("Moved to the trash") }
        }
    }
    newFolder?.let { parent ->
        NameDialog("New notebook", "", "Create", { newFolder = null }) { name ->
            val id = repo.createFolder(parent, name)
            newFolder = null
            if (id != null) nav.push(Screen.Notes(id))
        }
    }
    renamingFolder?.let { f -> NameDialog("Rename notebook", f.name, "Rename", { renamingFolder = null }) { repo.renameFolder(f.id, it); renamingFolder = null } }
    movingFolder?.let { f ->
        FolderPicker(
            repo,
            "Move “${f.name}” to",
            disabled = { t -> t.spaceId != f.spaceId || t.id == f.parentId || t.id == f.id || t.path.startsWith("${f.path}/") },
            onDismiss = { movingFolder = null },
        ) { t ->
            repo.moveFolder(f.id, t.id)
            movingFolder = null
            scope.launch { snackbar.showSnackbar("Moved to ${repo.folderLabel(t)}") }
        }
    }
    deletingFolder?.let { f ->
        val count = notes.values.count { n -> n.folderId == f.id || folders[n.folderId]?.let { it.spaceId == f.spaceId && it.path.startsWith("${f.path}/") } == true }
        ConfirmDialog(
            "Move “${f.name}” to the trash?",
            "The notebook" + (if (count > 0) " and the $count note${if (count == 1) "" else "s"} in it" else "") + " can be restored from the trash for ${repo.trashDays} days.",
            "Move to trash",
            danger = true,
            onDismiss = { deletingFolder = null },
        ) {
            repo.trashFolder(f.id)
            deletingFolder = null
            nav.home("all")
        }
    }
}

@Composable
fun SheetAction(icon: ImageVector, label: String, danger: Boolean = false, onClick: () -> Unit) {
    val p = LocalPaper.current
    Row(Modifier.fillMaxWidth().clickableRow(onClick).padding(horizontal = 24.dp, vertical = 15.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = if (danger) p.danger else p.pencil)
        Spacer(Modifier.width(18.dp))
        Text(label, style = MaterialTheme.typography.bodyLarge, color = if (danger) p.danger else p.ink)
    }
}

@Composable
fun SyncBadge(reachable: Boolean, pending: Int, syncing: Boolean) {
    val p = LocalPaper.current
    if (!reachable) {
        Row(Modifier.padding(end = 4.dp).clip(RoundedCornerShape(99.dp)).background(p.leaf).padding(horizontal = 10.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.CloudOff, null, tint = p.pencil, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(6.dp))
            Text(if (pending > 0) "Offline · $pending" else "Offline", style = MaterialTheme.typography.labelSmall, color = p.pencil)
        }
    } else if (pending > 0 || syncing) {
        Icon(Icons.Outlined.CloudSync, "Syncing", tint = p.faint, modifier = Modifier.padding(end = 4.dp).size(20.dp))
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun NoteRow(n: Note, folderName: String?, dogeared: Boolean, onOpen: () -> Unit, onMenu: () -> Unit) {
    val p = LocalPaper.current
    Box(Modifier.fillMaxWidth().combinedClickable(onClick = onOpen, onLongClick = onMenu, onLongClickLabel = "Note options")) {
        Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 28.dp, top = 14.dp, bottom = 14.dp)) {
            Text(n.title, style = MaterialTheme.typography.titleMedium, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (n.excerpt.isNotBlank()) {
                Spacer(Modifier.height(3.dp))
                Text(n.excerpt, style = MaterialTheme.typography.bodyMedium, color = p.pencil, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Spacer(Modifier.height(6.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                val bits = listOfNotNull(relTime(n.updatedMs).takeIf { it.isNotEmpty() }, folderName, if (n.local) "Not synced yet" else null, if (!n.writable) "View only" else null)
                Text(bits.joinToString("  ·  "), style = MaterialTheme.typography.bodySmall, color = p.faint, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                for (t in n.tags.take(3)) {
                    Spacer(Modifier.width(8.dp))
                    Text("#$t", style = MaterialTheme.typography.labelSmall, color = p.fold, maxLines = 1)
                }
            }
        }
        if (dogeared) DogEarMark(18.dp, modifier = Modifier.align(Alignment.TopEnd))
        HorizontalDivider(Modifier.align(Alignment.BottomStart).padding(start = 20.dp), color = p.rule)
    }
}

@Composable
private fun Drawer(repo: Repo, view: String, dogearCount: Int, onPick: (String) -> Unit, onNewFolder: () -> Unit, onScreen: (Screen) -> Unit) {
    val p = LocalPaper.current
    val me by repo.me.collectAsState()
    val folders by repo.folders.collectAsState()
    val notes by repo.notes.collectAsState()
    val sharesIn by repo.sharesIn.collectAsState()
    val people by repo.people.collectAsState()
    val sync by repo.sync.collectAsState()
    val open = remember { mutableStateMapOf<String, Boolean>() }
    var allTags by remember { mutableStateOf(false) }
    val counts = remember(notes) { notes.values.groupingBy { it.folderId }.eachCount() }
    val tags = remember(notes) { repo.tagCounts() }
    val root = repo.myRoot()
    val shared = remember(folders, sharesIn, me) { repo.sharedRoots() }
    ModalDrawerSheet(drawerContainerColor = p.leaf, modifier = Modifier.width(320.dp)) {
        LazyColumn(Modifier.weight(1f).statusBarsPadding()) {
            item {
                Row(Modifier.padding(start = 24.dp, end = 16.dp, top = 20.dp, bottom = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    PageMark(28.dp)
                    Spacer(Modifier.width(12.dp))
                    Column {
                        Text("DogEar", style = MaterialTheme.typography.titleLarge, color = p.ink)
                        me?.let { Text(it.displayName, style = MaterialTheme.typography.bodySmall, color = p.pencil) }
                    }
                }
            }
            item { DrawerRow(Icons.AutoMirrored.Outlined.Notes, "All notes", notes.size.toString(), view == "all") { onPick("all") } }
            item { DrawerRow(Icons.Outlined.Bookmarks, "Dog-ears", if (dogearCount > 0) dogearCount.toString() else "", view == "dogears") { onPick("dogears") } }
            if (root != null && (counts[root.id] ?: 0) > 0) {
                item { DrawerRow(Icons.Outlined.Inbox, "Unfiled", (counts[root.id] ?: 0).toString(), view == root.id) { onPick(root.id) } }
            }
            item { DrawerSection("Notebooks") { IconButton(onClick = onNewFolder) { Icon(Icons.Outlined.Add, "New notebook", tint = p.pencil) } } }

            fun rows(list: List<Folder>, depth: Int): List<Pair<Folder, Int>> = list.flatMap { f ->
                listOf(f to depth) + if (open[f.id] == true) rows(repo.children(f.id), depth + 1) else emptyList()
            }
            val mine = if (root != null) rows(repo.children(root.id), 0) else emptyList()
            if (root != null && mine.isEmpty()) {
                item { DrawerRow(Icons.Outlined.CreateNewFolder, "Make your first notebook", "", false, onClick = onNewFolder) }
            }
            items(mine, key = { it.first.id }) { (f, depth) ->
                FolderDrawerRow(repo, f, depth, view, counts, open, folders) { onPick(f.id) }
            }
            if (shared.isNotEmpty()) {
                item { DrawerSection("Shared with you") }
                for ((ownerId, roots) in shared) {
                    val owner = people[ownerId]
                    if (owner != null) {
                        item(key = "owner-$ownerId") {
                            Row(Modifier.padding(start = 28.dp, end = 12.dp, top = 6.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                                PersonDot(owner.displayName, owner.color, 20.dp)
                                Spacer(Modifier.width(10.dp))
                                Text(owner.displayName, style = MaterialTheme.typography.bodySmall, color = p.pencil, maxLines = 1)
                            }
                        }
                    }
                    items(rows(roots, 0), key = { it.first.id }) { (f, depth) ->
                        FolderDrawerRow(repo, f, depth, view, counts, open, folders) { onPick(f.id) }
                    }
                }
            }
            if (tags.isNotEmpty()) {
                item { DrawerSection("Tags") }
                items((if (allTags) tags else tags.take(8)), key = { "tag-" + it.first }) { (t, c) ->
                    DrawerRow(Icons.Outlined.Tag, t, c.toString(), view == "tag:$t") { onPick("tag:$t") }
                }
                if (tags.size > 8) item { DrawerRow(Icons.Outlined.Tag, if (allTags) "Fewer tags" else "All ${tags.size} tags", "", false, quiet = true) { allTags = !allTags } }
            }
            item { Spacer(Modifier.height(12.dp)) }
            item { HorizontalDivider(color = p.rule, modifier = Modifier.padding(horizontal = 24.dp)) }
            item { DrawerRow(Icons.Outlined.Delete, "Trash", "", false) { onScreen(Screen.Trash) } }
            item { DrawerRow(Icons.Outlined.Settings, "Settings", "", false) { onScreen(Screen.Settings) } }
            if (me?.role == "admin") item { DrawerRow(Icons.Outlined.AdminPanelSettings, "People and security", "", false) { onScreen(Screen.Admin) } }
            item { Spacer(Modifier.height(8.dp)) }
        }
        Row(Modifier.fillMaxWidth().background(p.leaf).navigationBarsPadding().padding(horizontal = 28.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                when {
                    !sync.reachable -> if (sync.pending > 0) "Offline. ${sync.pending} change${if (sync.pending == 1) "" else "s"} saved on this phone." else "Offline. Your notes are on this phone."
                    sync.pending > 0 -> "Sending ${sync.pending} change${if (sync.pending == 1) "" else "s"}…"
                    sync.lastSyncedMs > 0 -> "Synced ${relTime(sync.lastSyncedMs).lowercase()}"
                    else -> "Syncing…"
                },
                style = MaterialTheme.typography.bodySmall,
                color = p.pencil,
            )
        }
    }
}

@Composable
private fun DrawerSection(label: String, action: (@Composable () -> Unit)? = null) {
    val p = LocalPaper.current
    Row(Modifier.fillMaxWidth().padding(start = 28.dp, end = 12.dp, top = 18.dp, bottom = 4.dp).height(36.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = p.pencil, modifier = Modifier.weight(1f))
        action?.invoke()
    }
}

@Composable
private fun FolderDrawerRow(
    repo: Repo,
    f: Folder,
    depth: Int,
    view: String,
    counts: Map<String, Int>,
    open: MutableMap<String, Boolean>,
    folders: Map<String, Folder>,
    onClick: () -> Unit,
) {
    val kids = folders.values.any { it.parentId == f.id }
    val shared = f.spaceId != repo.me.value?.id
    DrawerRow(
        if (shared) Icons.Outlined.People else Icons.Outlined.Book,
        repo.folderLabel(f),
        (counts[f.id] ?: 0).takeIf { it > 0 }?.toString() ?: "",
        view == f.id,
        indent = depth,
        expand = if (kids) (open[f.id] == true) else null,
        onExpand = { open[f.id] = !(open[f.id] ?: false) },
        onClick = onClick,
    )
}

@Composable
private fun DrawerRow(
    icon: ImageVector,
    label: String,
    badge: String,
    selected: Boolean,
    indent: Int = 0,
    expand: Boolean? = null,
    onExpand: () -> Unit = {},
    sub: String? = null,
    quiet: Boolean = false,
    onClick: () -> Unit,
) {
    val p = LocalPaper.current
    NavigationDrawerItem(
        icon = { Icon(icon, null, modifier = Modifier.size(22.dp)) },
        label = {
            Column {
                Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal, color = if (quiet) p.pencil else androidx.compose.ui.graphics.Color.Unspecified)
                sub?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.faint, maxLines = 1) }
            }
        },
        badge = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (badge.isNotEmpty()) Text(badge, style = MaterialTheme.typography.labelSmall, color = p.faint)
                if (expand != null) {
                    IconButton(onClick = onExpand, modifier = Modifier.size(36.dp)) { Icon(if (expand) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, if (expand) "Collapse $label" else "Expand $label", tint = p.pencil) }
                }
            }
        },
        selected = selected,
        onClick = onClick,
        shape = RoundedCornerShape(12.dp),
        colors = NavigationDrawerItemDefaults.colors(
            selectedContainerColor = p.board,
            unselectedContainerColor = androidx.compose.ui.graphics.Color.Transparent,
            selectedIconColor = p.ink,
            unselectedIconColor = p.pencil,
            selectedTextColor = p.ink,
            unselectedTextColor = p.ink2,
        ),
        modifier = Modifier.padding(start = (12 + indent * 18).dp, end = 12.dp).height(if (sub != null) 58.dp else 50.dp),
    )
}

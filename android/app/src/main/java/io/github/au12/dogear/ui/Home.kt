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
import androidx.compose.material.icons.outlined.Book
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material.icons.outlined.Bookmarks
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.CloudSync
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.DriveFileRenameOutline
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.People
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Settings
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
import androidx.compose.material3.DrawerValue
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.au12.dogear.data.Folder
import io.github.au12.dogear.data.Note
import io.github.au12.dogear.data.Repo
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun NotesScreen(repo: Repo, nav: Nav, view: String, snackbar: SnackbarHostState) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    val drawer = rememberDrawerState(DrawerValue.Closed)
    // Back closes the drawer (without this it went past it and left the app).
    BackHandler(enabled = drawer.isOpen) { scope.launch { drawer.close() } }
    val folders by repo.folders.collectAsState()
    val notes by repo.notes.collectAsState()
    val me by repo.me.collectAsState()
    val sync by repo.sync.collectAsState()
    val sort by repo.prefs.sort.collectAsState()
    var refreshing by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var sortMenu by remember { mutableStateOf(false) }
    var sheetFor by remember { mutableStateOf<Note?>(null) }
    var renaming by remember { mutableStateOf<Note?>(null) }
    var moving by remember { mutableStateOf<Note?>(null) }
    var deleting by remember { mutableStateOf<Note?>(null) }
    var newFolder by remember { mutableStateOf<String?>(null) }
    var renamingFolder by remember { mutableStateOf<Folder?>(null) }
    var deletingFolder by remember { mutableStateOf<Folder?>(null) }

    val dogears = remember(me) { repo.dogears() }
    val folder = folders[view]
    val title = when (view) {
        "all" -> "All notes"
        "dogears" -> "Dog-ears"
        else -> folder?.let { if (it.parentId == null) "Top level" else it.name } ?: "Notes"
    }
    val list = remember(notes, view, sort, dogears) {
        val base = when (view) {
            "all" -> notes.values.toList()
            "dogears" -> dogears.mapNotNull { notes[it] }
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
    val writable = when (view) {
        "all", "dogears" -> true
        else -> repo.canWrite(view)
    }

    ModalNavigationDrawer(
        drawerState = drawer,
        drawerContent = {
            Drawer(repo, view, dogears.size, onPick = {
                scope.launch { drawer.close() }
                repo.prefs.lastFolder = it
                nav.home(it)
            }, onNewFolder = { newFolder = repo.myRoot()?.id }, onTrash = {
                scope.launch { drawer.close() }
                nav.push(Screen.Trash)
            }, onSettings = {
                scope.launch { drawer.close() }
                nav.push(Screen.Settings)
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
                            folder?.let { f -> repo.ownerName(f.spaceId)?.let { Text("Shared by $it", style = MaterialTheme.typography.bodySmall, color = p.pencil) } }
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
                                if (folder != null && writable) DropdownMenuItem(text = { Text("New notebook in here") }, leadingIcon = { Icon(Icons.Outlined.Add, null) }, onClick = { menu = false; newFolder = folder.id })
                                if (folder != null && folder.parentId != null && folder.access == "owner") {
                                    DropdownMenuItem(text = { Text("Rename notebook") }, leadingIcon = { Icon(Icons.Outlined.DriveFileRenameOutline, null) }, onClick = { menu = false; renamingFolder = folder })
                                    DropdownMenuItem(text = { Text("Delete notebook") }, leadingIcon = { Icon(Icons.Outlined.Delete, null) }, onClick = { menu = false; deletingFolder = folder })
                                }
                                DropdownMenuItem(text = { Text("Settings") }, leadingIcon = { Icon(Icons.Outlined.Settings, null) }, onClick = { menu = false; nav.push(Screen.Settings) })
                            }
                            DropdownMenu(expanded = sortMenu, onDismissRequest = { sortMenu = false }) {
                                for ((key, label) in listOf("updated" to "Last changed", "created" to "Newest first", "title" to "Title")) {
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
                            val target = if (view == "all" || view == "dogears") repo.prefs.lastFolder?.takeIf { repo.canWrite(it) } ?: repo.myRoot()?.id else view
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
                            when (view) {
                                "dogears" -> EmptyState("No dog-ears yet", "Fold the corner of a note you want to find again: tap the bookmark at the top of the note.")
                                "all" -> EmptyState("No notes yet", "Tap New note to write your first one. Everything you write is saved on this phone and synced to your server.")
                                else -> EmptyState("Nothing in here yet", if (writable) "Tap New note to add one to this notebook." else "This notebook is shared with you to read; there's nothing in it yet.")
                            }
                        }
                    }
                    items(list, key = { it.id }) { n ->
                        NoteRow(
                            n,
                            folderName = if (view == "all" || view == "dogears") folders[n.folderId]?.let { if (it.parentId == null) null else it.name } else null,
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
                SheetAction(Icons.Outlined.Delete, "Delete", danger = true) { deleting = n; sheetFor = null }
            }
            Spacer(Modifier.height(24.dp).navigationBarsPadding())
        }
    }
    renaming?.let { n -> NameDialog("Rename note", n.title, "Rename", { renaming = null }) { repo.renameNote(n.id, it); renaming = null } }
    moving?.let { n -> FolderPicker(repo, "Move to", n.folderId, { moving = null }) { f -> repo.moveNote(n.id, f.id); moving = null } }
    deleting?.let { n ->
        ConfirmDialog("Delete “${n.title}”?", "It goes to the trash, where you can get it back for ${repo.trashDays} days.", "Delete", danger = true, onDismiss = { deleting = null }) {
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
    deletingFolder?.let { f ->
        ConfirmDialog("Delete “${f.name}”?", "The notebook and everything in it go to the trash, where you can get them back for ${repo.trashDays} days.", "Delete", danger = true, onDismiss = { deletingFolder = null }) {
            repo.trashFolder(f.id)
            deletingFolder = null
            nav.home("all")
        }
    }
}

@Composable
private fun SheetAction(icon: ImageVector, label: String, danger: Boolean = false, onClick: () -> Unit) {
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
    Box(Modifier.fillMaxWidth().combinedClickable(onClick = onOpen, onLongClick = onMenu)) {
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
private fun Drawer(repo: Repo, view: String, dogearCount: Int, onPick: (String) -> Unit, onNewFolder: () -> Unit, onTrash: () -> Unit, onSettings: () -> Unit) {
    val p = LocalPaper.current
    val me by repo.me.collectAsState()
    val folders by repo.folders.collectAsState()
    val notes by repo.notes.collectAsState()
    val sync by repo.sync.collectAsState()
    val open = remember { mutableStateMapOf<String, Boolean>() }
    val counts = remember(notes) { notes.values.groupingBy { it.folderId }.eachCount() }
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
            item {
                Row(Modifier.fillMaxWidth().padding(start = 28.dp, end = 12.dp, top = 18.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Notebooks", style = MaterialTheme.typography.labelMedium, color = p.pencil, modifier = Modifier.weight(1f))
                    IconButton(onClick = onNewFolder) { Icon(Icons.Outlined.Add, "New notebook", tint = p.pencil) }
                }
            }
            repo.myRoot()?.let { root ->
                val c = counts[root.id] ?: 0
                if (c > 0) item { DrawerRow(Icons.Outlined.Book, "Top level", c.toString(), view == root.id) { onPick(root.id) } }
            }
            fun rows(list: List<Folder>, depth: Int): List<Pair<Folder, Int>> = list.flatMap { f ->
                listOf(f to depth) + if (open[f.id] == true) rows(repo.children(f.id), depth + 1) else emptyList()
            }
            val tree = rows(repo.topFolders(), 0)
            items(tree, key = { it.first.id }) { (f, depth) ->
                val kids = folders.values.any { it.parentId == f.id }
                val shared = f.spaceId != me?.id
                DrawerRow(
                    if (shared) Icons.Outlined.People else Icons.Outlined.Book,
                    f.name,
                    (counts[f.id] ?: 0).takeIf { it > 0 }?.toString() ?: "",
                    view == f.id,
                    indent = depth,
                    expand = if (kids) (open[f.id] == true) else null,
                    onExpand = { open[f.id] = !(open[f.id] ?: false) },
                    sub = if (shared && depth == 0) repo.ownerName(f.spaceId) else null,
                ) { onPick(f.id) }
            }
            item { Spacer(Modifier.height(12.dp)) }
            item { HorizontalDivider(color = p.rule, modifier = Modifier.padding(horizontal = 24.dp)) }
            item { DrawerRow(Icons.Outlined.Delete, "Trash", "", false, onClick = onTrash) }
            item { DrawerRow(Icons.Outlined.Settings, "Settings", "", false, onClick = onSettings) }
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
private fun DrawerRow(
    icon: ImageVector,
    label: String,
    badge: String,
    selected: Boolean,
    indent: Int = 0,
    expand: Boolean? = null,
    onExpand: () -> Unit = {},
    sub: String? = null,
    onClick: () -> Unit,
) {
    val p = LocalPaper.current
    NavigationDrawerItem(
        icon = { Icon(icon, null, modifier = Modifier.size(22.dp)) },
        label = {
            Column {
                Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal)
                sub?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.faint, maxLines = 1) }
            }
        },
        badge = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (badge.isNotEmpty()) Text(badge, style = MaterialTheme.typography.labelSmall, color = p.faint)
                if (expand != null) {
                    IconButton(onClick = onExpand, modifier = Modifier.size(36.dp)) { Icon(if (expand) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, if (expand) "Collapse" else "Expand", tint = p.pencil) }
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

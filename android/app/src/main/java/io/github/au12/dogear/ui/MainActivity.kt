package io.github.au12.dogear.ui

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import io.github.au12.dogear.DogEarApp
import io.github.au12.dogear.data.Repo
import io.github.au12.dogear.data.Stage
import io.github.au12.dogear.editor.EditorPool

class MainActivity : ComponentActivity() {
    private val nav: Nav by viewModels()
    private val repo: Repo get() = (application as DogEarApp).repo
    /** Shared text waiting for the account to be ready. */
    private var pendingShare: Pair<String, String?>? = null
    private var pendingNew = false

    override fun onCreate(savedInstanceState: Bundle?) {
        val splash = installSplashScreen()
        super.onCreate(savedInstanceState)
        splash.setKeepOnScreenCondition { repo.stage.value == Stage.LOADING }
        enableEdgeToEdge()
        if (savedInstanceState == null) handle(intent)
        setContent {
            val theme by repo.prefs.theme.collectAsState()
            DogEarTheme(theme) { Root() }
        }
    }

    override fun onDestroy() {
        // The waiting editor page was made for this activity.
        EditorPool.clear(this)
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    private fun handle(intent: Intent?) {
        when (intent?.action) {
            Intent.ACTION_SEND -> {
                val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
                pendingShare = text to intent.getStringExtra(Intent.EXTRA_SUBJECT)
            }
            ACTION_NEW_NOTE -> pendingNew = true
        }
    }

    @Composable
    private fun Root() {
        val stage by repo.stage.collectAsState()
        val snackbar = remember { SnackbarHostState() }
        LaunchedEffect(Unit) { repo.messages.collect { snackbar.showSnackbar(it) } }
        LaunchedEffect(stage) {
            if (stage != Stage.READY) return@LaunchedEffect
            pendingShare?.let { (text, subject) ->
                pendingShare = null
                val title = subject?.takeIf { it.isNotBlank() } ?: text.lineSequence().firstOrNull { it.isNotBlank() }?.take(80)?.removePrefix("http://")?.removePrefix("https://") ?: ""
                val target = repo.prefs.lastFolder?.takeIf { repo.canWrite(it) } ?: repo.myRoot()?.id
                runCatching { repo.createNote(target, title) }.onSuccess { nav.push(Screen.Note(it, focus = true, initialText = text)) }
            }
            if (pendingNew) {
                pendingNew = false
                val target = repo.prefs.lastFolder?.takeIf { repo.canWrite(it) } ?: repo.myRoot()?.id
                runCatching { repo.createNote(target) }.onSuccess { nav.push(Screen.Note(it, focus = true)) }
            }
        }
        Box(Modifier.fillMaxSize().background(LocalPaper.current.paper)) {
            when (stage) {
                Stage.LOADING -> Unit
                Stage.READY -> {
                    // Back goes back; from a notebook or tag picked in the drawer it goes to All notes before leaving.
                    val top = nav.top
                    BackHandler(enabled = nav.stack.size > 1 || (top is Screen.Notes && top.view != "all")) {
                        if (!nav.pop()) nav.home("all")
                    }
                    when (val s = nav.top) {
                        is Screen.Notes -> NotesScreen(repo, nav, s.view, snackbar)
                        is Screen.Note -> androidx.compose.runtime.key(s.id) { NoteScreen(repo, nav, s.id, s.focus, s.initialText, snackbar) }
                        is Screen.Search -> SearchScreen(repo, nav, s.query)
                        is Screen.Trash -> TrashScreen(repo, nav, snackbar)
                        is Screen.TrashPreview -> androidx.compose.runtime.key(s.item.id) { TrashPreviewScreen(repo, nav, s.item, snackbar) }
                        is Screen.Settings -> SettingsScreen(repo, nav, snackbar)
                        is Screen.Account -> AccountScreen(repo, nav, snackbar)
                        is Screen.Security -> SecurityScreen(repo, nav, snackbar)
                        is Screen.Admin -> AdminScreen(repo, nav, snackbar)
                        is Screen.History -> HistoryScreen(repo, nav, s.noteId)
                        is Screen.VersionView -> androidx.compose.runtime.key(s.version.id) { VersionScreen(repo, nav, s.noteId, s.version, snackbar) }
                        is Screen.Share -> ShareScreen(repo, nav, s.folderId, snackbar)
                    }
                }
                else -> SignInScreen(repo)
            }
        }
    }

    companion object {
        const val ACTION_NEW_NOTE = "io.github.au12.dogear.NEW_NOTE"
    }
}

package io.github.au12.dogear.ui

import androidx.compose.runtime.mutableStateListOf
import androidx.lifecycle.ViewModel
import io.github.au12.dogear.data.TrashItem
import io.github.au12.dogear.data.Version

/** Where you are in the app. */
sealed interface Screen {
    /** A list of notes: "all", "dogears", "tag:<name>", or a notebook's id. */
    data class Notes(val view: String) : Screen
    data class Note(val id: String, val focus: Boolean = false, val initialText: String? = null) : Screen
    data class Search(val query: String = "") : Screen
    data object Trash : Screen
    /** Something in the trash, to look at before restoring it. */
    data class TrashPreview(val item: TrashItem) : Screen
    data object Settings : Screen
    data object Account : Screen
    data object Security : Screen
    /** People and security (admins). */
    data object Admin : Screen
    data class History(val noteId: String) : Screen
    data class VersionView(val noteId: String, val version: Version) : Screen
    /** Who a notebook is shared with. */
    data class Share(val folderId: String) : Screen
}

class Nav : ViewModel() {
    val stack = mutableStateListOf<Screen>(Screen.Notes("all"))
    val top: Screen get() = stack.last()

    fun push(s: Screen) {
        if (stack.lastOrNull() != s) stack.add(s)
    }

    fun replace(s: Screen) {
        stack[stack.size - 1] = s
    }

    /** Back: false when there's nowhere to go (the app closes). */
    fun pop(): Boolean {
        if (stack.size <= 1) return false
        stack.removeAt(stack.size - 1)
        return true
    }

    fun home(view: String) {
        stack.clear()
        stack.add(Screen.Notes(view))
    }
}

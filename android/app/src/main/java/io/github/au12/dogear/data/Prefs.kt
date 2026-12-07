package io.github.au12.dogear.data

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** Settings for this phone. */
class Prefs(context: Context) {
    private val sp = context.getSharedPreferences("dogear", Context.MODE_PRIVATE)

    var server: String?
        get() = sp.getString("server", null)
        set(v) = sp.edit().putString("server", v).apply()

    var lastUsername: String
        get() = sp.getString("username", "") ?: ""
        set(v) = sp.edit().putString("username", v).apply()

    /** system, light or dark. */
    private val _theme = MutableStateFlow(sp.getString("theme", "system") ?: "system")
    val theme: StateFlow<String> = _theme
    fun setTheme(v: String) {
        sp.edit().putString("theme", v).apply()
        _theme.value = v
    }

    /** small, normal or large. */
    private val _textSize = MutableStateFlow(sp.getString("textSize", "normal") ?: "normal")
    val textSize: StateFlow<String> = _textSize
    fun setTextSize(v: String) {
        sp.edit().putString("textSize", v).apply()
        _textSize.value = v
    }

    /** Where a note's column sits when the screen is wider than it (a tablet, or sideways): left or center. */
    private val _align = MutableStateFlow(sp.getString("align", "left") ?: "left")
    val align: StateFlow<String> = _align
    fun setAlign(v: String) {
        sp.edit().putString("align", v).apply()
        _align.value = v
    }

    /** How long a note's lines can be on a wide screen: narrow (comfortable) or wide. */
    private val _width = MutableStateFlow(sp.getString("width", "narrow") ?: "narrow")
    val width: StateFlow<String> = _width
    fun setWidth(v: String) {
        sp.edit().putString("width", v).apply()
        _width.value = v
    }

    /** Write notes as rich text (rich) or as the Markdown itself (markdown). As on the web, a choice per device. */
    private val _editorKind = MutableStateFlow(sp.getString("editorKind", "rich") ?: "rich")
    val editorKind: StateFlow<String> = _editorKind
    fun setEditorKind(v: String) {
        sp.edit().putString("editorKind", v).apply()
        _editorKind.value = v
    }

    /** Notes open for writing (edit) or reading (read). */
    private val _noteMode = MutableStateFlow(sp.getString("noteMode", "edit") ?: "edit")
    val noteMode: StateFlow<String> = _noteMode
    fun setNoteMode(v: String) {
        sp.edit().putString("noteMode", v).apply()
        _noteMode.value = v
    }

    /** Keep every note on the phone (not just the ones opened), so all of them work offline. */
    private val _keepAll = MutableStateFlow(sp.getBoolean("keepAll", true))
    val keepAll: StateFlow<Boolean> = _keepAll
    fun setKeepAll(v: Boolean) {
        sp.edit().putBoolean("keepAll", v).apply()
        _keepAll.value = v
    }

    /** How the note list is sorted: updated, created or title. */
    private val _sort = MutableStateFlow(sp.getString("sort", "updated") ?: "updated")
    val sort: StateFlow<String> = _sort
    fun setSort(v: String) {
        sp.edit().putString("sort", v).apply()
        _sort.value = v
    }

    var lastFolder: String?
        get() = sp.getString("lastFolder", null)
        set(v) = sp.edit().putString("lastFolder", v).apply()

    fun clearAccount() {
        sp.edit().remove("lastFolder").apply()
    }
}

package io.github.au12.dogear.ui

import android.text.format.DateUtils
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Book
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.People
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.au12.dogear.data.Folder
import io.github.au12.dogear.data.Repo

fun relTime(ms: Long): String {
    if (ms <= 0) return ""
    val diff = System.currentTimeMillis() - ms
    if (diff < 60_000) return "Just now"
    return DateUtils.getRelativeTimeSpanString(ms, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS, DateUtils.FORMAT_ABBREV_RELATIVE).toString()
}

fun formatBytes(n: Long): String = when {
    n < 1024 -> "$n bytes"
    n < 1024 * 1024 -> "%.0f KB".format(n / 1024.0)
    n < 1024L * 1024 * 1024 -> "%.1f MB".format(n / (1024.0 * 1024))
    else -> "%.2f GB".format(n / (1024.0 * 1024 * 1024))
}

/** A day and time, for things like when a version was kept. */
fun fullTime(ms: Long): String = if (ms <= 0) "" else java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT).format(java.util.Date(ms))

fun parseColor(hex: String, fallback: Color = Color(0xFFC2410C)): Color = runCatching {
    Color(android.graphics.Color.parseColor(hex))
}.getOrDefault(fallback)

/** The folded corner: DogEar's mark, on dog-eared notes and in the empty states. */
@Composable
fun DogEarMark(size: Dp, color: Color = LocalPaper.current.fold, modifier: Modifier = Modifier) {
    Canvas(modifier.size(size)) {
        val p = Path().apply {
            moveTo(0f, 0f)
            lineTo(this@Canvas.size.width, 0f)
            lineTo(this@Canvas.size.width, this@Canvas.size.height)
            close()
        }
        drawPath(p, color)
    }
}

/** The app icon drawn small: a page with its corner turned down. */
@Composable
fun PageMark(size: Dp, modifier: Modifier = Modifier) {
    val p = LocalPaper.current
    Canvas(modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val s = w / 224f
        val page = Path().apply {
            moveTo(24 * s, 0f)
            lineTo(92 * s, 0f)
            lineTo(224 * s, 88 * s)
            lineTo(224 * s, h - 24 * s)
            quadraticTo(224 * s, h, 200 * s, h)
            lineTo(24 * s, h)
            quadraticTo(0f, h, 0f, h - 24 * s)
            lineTo(0f, 24 * s)
            quadraticTo(0f, 0f, 24 * s, 0f)
            close()
        }
        drawPath(page, p.ink)
        val fold = Path().apply {
            moveTo(92 * s, 0f)
            lineTo(224 * s, 88 * s)
            lineTo(142.8f * s, 121.9f * s)
            close()
        }
        drawPath(fold, p.fold)
        val line = p.paper
        drawRoundRect(line, topLeft = Offset(44 * s, 150 * s), size = androidx.compose.ui.geometry.Size(136 * s, 16 * s), cornerRadius = androidx.compose.ui.geometry.CornerRadius(8 * s))
        drawRoundRect(line, topLeft = Offset(44 * s, 192 * s), size = androidx.compose.ui.geometry.Size(136 * s, 16 * s), cornerRadius = androidx.compose.ui.geometry.CornerRadius(8 * s))
        drawRoundRect(line, topLeft = Offset(44 * s, 234 * s), size = androidx.compose.ui.geometry.Size(84 * s, 16 * s), cornerRadius = androidx.compose.ui.geometry.CornerRadius(8 * s))
    }
}

@Composable
fun PersonDot(name: String, color: String, size: Dp = 26.dp) {
    Box(
        Modifier.size(size).clip(CircleShape).background(parseColor(color)),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.let { parts -> if (parts.size > 1) "${parts.first().first()}${parts.last().first()}" else parts.firstOrNull()?.take(1) ?: "?" }.uppercase(),
            color = Color.White,
            fontSize = (size.value * 0.42f).sp,
            fontWeight = FontWeight.Bold,
        )
    }
}

/** Asks for a name (new notebook, rename). */
@Composable
fun NameDialog(title: String, initial: String, confirm: String, onDismiss: () -> Unit, onConfirm: (String) -> Unit) {
    var value by remember { mutableStateOf(TextFieldValue(initial, TextRange(0, initial.length))) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            OutlinedTextField(
                value = value,
                onValueChange = { value = it },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().focusRequester(focus),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { if (value.text.isNotBlank()) onConfirm(value.text) }),
            )
        },
        confirmButton = { TextButton(onClick = { onConfirm(value.text) }, enabled = value.text.isNotBlank()) { Text(confirm) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
fun ConfirmDialog(title: String, body: String, confirm: String, danger: Boolean = false, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(body) },
        confirmButton = {
            TextButton(onClick = onConfirm) { Text(confirm, color = if (danger) LocalPaper.current.danger else MaterialTheme.colorScheme.primary) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

/** Copies text, for pasting elsewhere. */
fun copyText(context: android.content.Context, label: String, text: String) {
    val cm = context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
    cm.setPrimaryClip(android.content.ClipData.newPlainText(label, text))
}

/** Picks a notebook (moving a note or a notebook): yours, then ones shared with you to edit. */
@Composable
fun FolderPicker(repo: Repo, title: String, disabled: (Folder) -> Boolean, onDismiss: () -> Unit, onPick: (Folder) -> Unit) {
    val rows = remember {
        val out = mutableListOf<Pair<Folder, Int>>()
        fun walk(f: Folder, depth: Int) {
            out += f to depth
            for (c in repo.children(f.id)) walk(c, depth + 1)
        }
        repo.myRoot()?.let { walk(it, 0) }
        for ((_, roots) in repo.sharedRoots()) for (r in roots) if (r.access != "read") walk(r, 0)
        out.filter { (f, _) -> repo.canWrite(f.id) }
    }
    val p = LocalPaper.current
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            LazyColumn(Modifier.heightIn(max = 420.dp)) {
                items(rows, key = { it.first.id }) { (f, depth) ->
                    val off = disabled(f)
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .then(if (off) Modifier else Modifier.clickableRow { onPick(f) })
                            .padding(start = (depth * 16).dp, top = 12.dp, bottom = 12.dp, end = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            when {
                                f.parentId == null && f.spaceId == repo.me.value?.id -> Icons.Outlined.Inbox
                                f.spaceId != repo.me.value?.id -> Icons.Outlined.People
                                else -> Icons.Outlined.Book
                            },
                            null,
                            tint = if (off) p.faint else p.pencil,
                            modifier = Modifier.size(20.dp),
                        )
                        Spacer(Modifier.width(12.dp))
                        Text(
                            if (f.parentId == null && f.spaceId == repo.me.value?.id) "Unfiled (top level)" else repo.folderLabel(f),
                            color = if (off) p.faint else p.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            style = MaterialTheme.typography.bodyLarge,
                        )
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

fun Modifier.clickableRow(onClick: () -> Unit): Modifier = this.clickable(onClick = onClick)

@Composable
fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        style = MaterialTheme.typography.labelMedium,
        color = LocalPaper.current.pencil,
        modifier = modifier.padding(horizontal = 20.dp, vertical = 8.dp),
    )
}

@Composable
fun EmptyState(title: String, body: String, modifier: Modifier = Modifier, action: (@Composable () -> Unit)? = null) {
    val p = LocalPaper.current
    Column(modifier.fillMaxWidth().padding(PaddingValues(horizontal = 40.dp, vertical = 64.dp)), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        PageMark(44.dp)
        Spacer(Modifier.size(6.dp))
        Text(title, style = MaterialTheme.typography.titleMedium, color = p.ink)
        Text(body, style = MaterialTheme.typography.bodyMedium, color = p.pencil, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        action?.invoke()
    }
}

@Composable
fun Chevron() = Icon(Icons.Outlined.ChevronRight, null, tint = LocalPaper.current.faint)

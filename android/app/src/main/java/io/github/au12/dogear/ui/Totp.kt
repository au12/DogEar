package io.github.au12.dogear.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.au12.dogear.data.ApiException
import io.github.au12.dogear.data.Repo
import io.github.au12.dogear.data.TotpBegin
import kotlinx.coroutines.launch

/**
 * Turning on two-step sign-in: scan the code (or open it in an authenticator app on this phone),
 * confirm with a code from the app, then save the recovery codes. Used in settings and while
 * signing in to a server that requires it.
 */
@Composable
fun TotpSetup(repo: Repo, onCancel: (() -> Unit)?, onDone: () -> Unit) {
    val p = LocalPaper.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var info by remember { mutableStateOf<TotpBegin?>(null) }
    var code by remember { mutableStateOf("") }
    var codes by remember { mutableStateOf<List<String>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        try {
            info = repo.totpBegin()
        } catch (e: ApiException) {
            error = if (e.offline) "Can't reach your server right now." else e.message
        }
    }
    val shown = codes
    if (shown != null) {
        RecoveryCodesPanel(shown, "Two-step sign-in is on. Save these recovery codes somewhere safe, like a password manager. Each one gets you in once if you lose your phone.", onDone)
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Scan this with an authenticator app (1Password, Bitwarden, Google Authenticator, Aegis…), or open it in one on this phone. Then enter the code it shows.", style = MaterialTheme.typography.bodyMedium, color = p.ink2)
        val i = info
        if (i == null) {
            if (error == null) Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = p.pencil) }
        } else {
            Row(verticalAlignment = Alignment.Top) {
                QrCode(i.qrSvg, Modifier.size(156.dp))
                Column(Modifier.padding(start = 14.dp).weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Can't scan? Enter this key instead:", style = MaterialTheme.typography.bodySmall, color = p.pencil)
                    SelectionContainer {
                        Text(i.secret.chunked(4).joinToString(" "), fontFamily = FontFamily.Monospace, fontSize = 14.sp, color = p.ink)
                    }
                    TextButton(onClick = { copyText(context, "Setup key", i.secret) }, contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)) { Text("Copy key") }
                }
            }
            if (i.uri.isNotBlank()) {
                OutlinedButton(onClick = {
                    try {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(i.uri)))
                    } catch (e: ActivityNotFoundException) {
                        error = "No authenticator app on this phone opens setup links. Scan the code or enter the key instead."
                    }
                }, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) { Text("Open in an authenticator app") }
            }
        }
        OutlinedTextField(
            value = code,
            onValueChange = { code = it.filter(Char::isDigit).take(6) },
            label = { Text("Code from the app") },
            singleLine = true,
            textStyle = MaterialTheme.typography.titleLarge.copy(letterSpacing = 6.sp),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = {}),
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(12.dp),
            colors = paperFieldColors(),
        )
        error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            if (onCancel != null) TextButton(onClick = onCancel) { Text("Cancel") }
            Box(Modifier.weight(1f))
            InkButton("Turn on", enabled = code.length == 6 && info != null, busy = busy) {
                busy = true
                error = null
                scope.launch {
                    try {
                        codes = repo.totpEnable(code)
                    } catch (e: ApiException) {
                        error = if (e.offline) "Can't reach your server right now." else e.message
                        code = ""
                    } finally {
                        busy = false
                    }
                }
            }
        }
    }
}

/** The codes, with ways to keep them. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RecoveryCodesPanel(codes: List<String>, intro: String, onDone: () -> Unit) {
    val p = LocalPaper.current
    val context = LocalContext.current
    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) { uri: Uri? ->
        if (uri != null) runCatching {
            context.contentResolver.openOutputStream(uri, "wt")?.use { it.write("DogEar recovery codes\n\n${codes.joinToString("\n")}\n".toByteArray()) }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(intro, style = MaterialTheme.typography.bodyMedium, color = p.ink2)
        SelectionContainer {
            FlowRow(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(p.leaf).padding(14.dp),
                horizontalArrangement = Arrangement.spacedBy(18.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                for (c in codes) Text(c, fontFamily = FontFamily.Monospace, fontSize = 15.sp, color = p.ink, modifier = Modifier.width(130.dp))
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(onClick = { copyText(context, "DogEar recovery codes", codes.joinToString("\n")) }, shape = RoundedCornerShape(10.dp)) { Text("Copy codes") }
            OutlinedButton(onClick = { saver.launch("dogear-recovery-codes.txt") }, shape = RoundedCornerShape(10.dp)) { Text("Save as a file") }
        }
        InkButton("I saved them", modifier = Modifier.fillMaxWidth(), onClick = onDone)
    }
}

@Composable
fun RecoveryCodesDialog(codes: List<String>, intro: String, onDone: () -> Unit) {
    AlertDialog(
        onDismissRequest = {},
        title = { Text("New recovery codes") },
        text = { RecoveryCodesPanel(codes, intro, onDone) },
        confirmButton = {},
    )
}

/**
 * The server's QR code (an SVG of one stroked path, from the qrcode library), drawn here: the
 * same picture the web app shows, without a renderer for SVG.
 */
@Composable
fun QrCode(svg: String, modifier: Modifier = Modifier) {
    val parsed = remember(svg) {
        runCatching {
            val box = Regex("""viewBox="0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)"""").find(svg)?.groupValues?.get(1)?.toFloat() ?: return@runCatching null
            val d = Regex("""<path[^>]*stroke="[^"]+"[^>]*\sd="([^"]+)"""").find(svg)?.groupValues?.get(1)
                ?: Regex("""<path[^>]*\sd="([^"]+)"[^>]*stroke=""").find(svg)?.groupValues?.get(1)
                ?: return@runCatching null
            box to PathParser().parsePathString(d).toPath()
        }.getOrNull()
    }
    Box(modifier.clip(RoundedCornerShape(8.dp)).background(Color.White).semantics { contentDescription = "QR code for your authenticator app" }) {
        if (parsed == null) return@Box
        val (size, path) = parsed
        Canvas(Modifier.matchParentSize()) {
            val s = this.size.width / size
            withTransform({ scale(s, s, pivot = Offset.Zero) }) {
                drawPath(path, Color.Black, style = Stroke(width = 1f))
            }
        }
    }
}

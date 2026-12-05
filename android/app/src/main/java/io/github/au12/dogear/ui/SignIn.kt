package io.github.au12.dogear.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.au12.dogear.data.Repo
import io.github.au12.dogear.data.Stage
import kotlinx.coroutines.launch

@Composable
fun SignInScreen(repo: Repo) {
    val p = LocalPaper.current
    val stage by repo.stage.collectAsState()
    val scope = rememberCoroutineScope()
    var server by remember { mutableStateOf(repo.prefs.server?.trimEnd('/') ?: "") }
    var username by remember { mutableStateOf(repo.prefs.lastUsername) }
    var password by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var recovery by remember { mutableStateOf(false) }
    var showPassword by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(repo.signInError) }
    val codeFocus = remember { FocusRequester() }
    val uri = LocalUriHandler.current

    LaunchedEffect(stage) {
        if (stage == Stage.MFA) runCatching { codeFocus.requestFocus() }
    }

    fun submit() {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            error = when (stage) {
                Stage.MFA -> repo.secondStep(code, recovery).takeIf { it != "enroll" }
                else -> repo.signIn(server, username, password).takeIf { it != "mfa" && it != "enroll" }
            }
            busy = false
        }
    }

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = p.ink,
        unfocusedBorderColor = p.rule,
        focusedContainerColor = p.paper,
        unfocusedContainerColor = p.paper,
        cursorColor = p.ink,
        focusedLabelColor = p.ink,
    )

    Column(
        Modifier.fillMaxSize().background(p.leaf).statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(Modifier.height(56.dp))
        PageMark(54.dp)
        Spacer(Modifier.height(18.dp))
        Text("DogEar", style = MaterialTheme.typography.displaySmall, color = p.ink)
        Text(
            when (stage) {
                Stage.MFA -> "One more step"
                Stage.ENROLL -> "Two-step sign-in needed"
                else -> "Your notes, on your server"
            },
            style = MaterialTheme.typography.bodyLarge,
            color = p.pencil,
        )
        Spacer(Modifier.height(32.dp))
        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            when (stage) {
                Stage.ENROLL -> {
                    Text(
                        "Your server asks everyone to use two-step sign-in, and your account hasn't set it up yet. Sign in on the web once to set it up, then come back here.",
                        style = MaterialTheme.typography.bodyLarge,
                        color = p.ink2,
                    )
                    Button(onClick = { runCatching { uri.openUri(server.ifBlank { repo.prefs.server ?: "" }) } }, modifier = Modifier.fillMaxWidth().height(52.dp), shape = RoundedCornerShape(12.dp)) {
                        Text("Open DogEar on the web")
                    }
                    TextButton(onClick = { scope.launch { repo.signOut() } }, modifier = Modifier.fillMaxWidth()) { Text("Use another account") }
                }
                Stage.MFA -> {
                    Text(
                        if (recovery) "Enter one of your recovery codes." else "Enter the 6-digit code from your authenticator app.",
                        style = MaterialTheme.typography.bodyLarge,
                        color = p.ink2,
                    )
                    OutlinedTextField(
                        value = code,
                        onValueChange = { code = if (recovery) it.take(40) else it.filter(Char::isDigit).take(6) },
                        label = { Text(if (recovery) "Recovery code" else "Code") },
                        singleLine = true,
                        textStyle = MaterialTheme.typography.titleLarge.copy(letterSpacing = if (recovery) 1.sp else 6.sp),
                        keyboardOptions = KeyboardOptions(keyboardType = if (recovery) KeyboardType.Ascii else KeyboardType.NumberPassword, imeAction = ImeAction.Done),
                        keyboardActions = KeyboardActions(onDone = { submit() }),
                        modifier = Modifier.fillMaxWidth().focusRequester(codeFocus),
                        shape = RoundedCornerShape(12.dp),
                        colors = fieldColors,
                    )
                    error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
                    SubmitButton(if (busy) null else "Continue", enabled = code.length >= (if (recovery) 6 else 6)) { submit() }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        TextButton(onClick = { recovery = !recovery; code = "" }) { Text(if (recovery) "Use a code instead" else "Use a recovery code") }
                        TextButton(onClick = { scope.launch { repo.signOut() } }) { Text("Start over") }
                    }
                }
                else -> {
                    OutlinedTextField(
                        value = server,
                        onValueChange = { server = it.trim() },
                        label = { Text("Server address") },
                        placeholder = { Text("notes.example.com") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        colors = fieldColors,
                    )
                    OutlinedTextField(
                        value = username,
                        onValueChange = { username = it },
                        label = { Text("Username") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next, autoCorrectEnabled = false),
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        colors = fieldColors,
                    )
                    OutlinedTextField(
                        value = password,
                        onValueChange = { password = it },
                        label = { Text("Password") },
                        singleLine = true,
                        visualTransformation = if (showPassword) VisualTransformation.None else PasswordVisualTransformation(),
                        trailingIcon = {
                            IconButton(onClick = { showPassword = !showPassword }, modifier = Modifier.semantics { contentDescription = if (showPassword) "Hide password" else "Show password" }) {
                                Icon(if (showPassword) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility, null)
                            }
                        },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
                        keyboardActions = KeyboardActions(onGo = { submit() }),
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        colors = fieldColors,
                    )
                    error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
                    SubmitButton(if (busy) null else "Sign in", enabled = server.isNotBlank() && username.isNotBlank() && password.isNotEmpty()) { submit() }
                    Text(
                        "Use the address you open DogEar at in your browser. Your notes stay on your server; this phone keeps a copy so they work offline.",
                        style = MaterialTheme.typography.bodySmall,
                        color = p.pencil,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                }
            }
        }
        Spacer(Modifier.height(40.dp))
    }
}

@Composable
private fun SubmitButton(label: String?, enabled: Boolean, onClick: () -> Unit) {
    val p = LocalPaper.current
    Button(
        onClick = onClick,
        enabled = enabled && label != null,
        modifier = Modifier.fillMaxWidth().height(52.dp),
        shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors(containerColor = p.ink, contentColor = p.paper, disabledContainerColor = p.rule, disabledContentColor = p.faint),
    ) {
        if (label == null) CircularProgressIndicator(Modifier.size(22.dp), color = p.paper, strokeWidth = 2.5.dp)
        else Text(label, fontWeight = FontWeight.Bold, fontSize = 16.sp)
    }
}

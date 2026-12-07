package io.github.au12.dogear.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.au12.dogear.data.InviteInfo
import io.github.au12.dogear.data.Repo
import io.github.au12.dogear.data.Stage
import kotlinx.coroutines.launch

@Composable
fun SignInScreen(repo: Repo) {
    val p = LocalPaper.current
    val stage by repo.stage.collectAsState()
    // signin, setup (a new server's first account) or invite (an invite or reset link)
    var view by remember { mutableStateOf("signin") }
    var server by remember { mutableStateOf(repo.prefs.server?.trimEnd('/') ?: "") }

    Column(
        Modifier.fillMaxSize().background(p.leaf).statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(Modifier.height(56.dp))
        PageMark(54.dp)
        Spacer(Modifier.height(18.dp))
        Text("DogEar", style = MaterialTheme.typography.displaySmall, color = p.ink)
        Text(
            when {
                stage == Stage.MFA -> "One more step"
                stage == Stage.ENROLL -> "Set up two-step sign-in"
                view == "setup" -> "Welcome to your new DogEar"
                view == "invite" -> "Finish setting up"
                else -> "Your notes, on your server"
            },
            style = MaterialTheme.typography.bodyLarge,
            color = p.pencil,
        )
        Spacer(Modifier.height(32.dp))
        Column(Modifier.widthIn(max = 440.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            when {
                stage == Stage.ENROLL -> EnrollForm(repo)
                stage == Stage.MFA -> MfaForm(repo)
                view == "setup" -> SetupForm(repo, server, { server = it }) { view = "signin" }
                view == "invite" -> InviteForm(repo) { view = "signin" }
                else -> SignInForm(repo, server, { server = it }, onSetup = { view = "setup" }, onInvite = { view = "invite" })
            }
        }
        Spacer(Modifier.height(40.dp))
    }
}

@Composable
private fun ColumnScope.SignInForm(repo: Repo, server: String, setServer: (String) -> Unit, onSetup: () -> Unit, onInvite: () -> Unit) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    var username by remember { mutableStateOf(repo.prefs.lastUsername) }
    var password by remember { mutableStateOf("") }
    var showPassword by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(repo.signInError) }
    fun submit() {
        if (busy || server.isBlank() || username.isBlank() || password.isEmpty()) return
        busy = true
        error = null
        scope.launch {
            val r = repo.signIn(server, username, password)
            if (r != null && r != "mfa" && r != "enroll") {
                // A brand-new server has no accounts to sign in to yet.
                if (repo.needsSetup(server) == true) onSetup() else error = r
            }
            busy = false
        }
    }
    OutlinedTextField(
        value = server,
        onValueChange = { setServer(it.trim()) },
        label = { Text("Server address") },
        placeholder = { Text("notes.example.com") },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, autoCorrectEnabled = false),
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = paperFieldColors(),
    )
    OutlinedTextField(
        value = username,
        onValueChange = { username = it },
        label = { Text("Username") },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next, autoCorrectEnabled = false),
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = paperFieldColors(),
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
        colors = paperFieldColors(),
    )
    error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
    SubmitButton(if (busy) null else "Sign in", enabled = server.isNotBlank() && username.isNotBlank() && password.isNotEmpty()) { submit() }
    Text(
        "Use the address you open DogEar at in your browser. Your notes stay on your server; this phone keeps a copy so they work offline. Forgot your password? Ask whoever runs your DogEar for a reset link.",
        style = MaterialTheme.typography.bodySmall,
        color = p.pencil,
        modifier = Modifier.padding(top = 6.dp),
    )
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        TextButton(onClick = onInvite) { Text("Have an invite or reset link?") }
        TextButton(onClick = onSetup) { Text("New server?") }
    }
}

@Composable
private fun ColumnScope.MfaForm(repo: Repo) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    var code by remember { mutableStateOf("") }
    var recovery by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(recovery) { runCatching { focus.requestFocus() } }
    fun submit() {
        if (busy || code.length < 6) return
        busy = true
        error = null
        scope.launch {
            error = repo.secondStep(code, recovery).takeIf { it != "enroll" }
            if (error != null) code = ""
            busy = false
        }
    }
    Text(
        if (recovery) "Enter one of your recovery codes. Each one works once." else "Open your authenticator app and enter the 6-digit code for DogEar.",
        style = MaterialTheme.typography.bodyLarge,
        color = p.ink2,
    )
    OutlinedTextField(
        value = code,
        onValueChange = {
            code = if (recovery) it.take(40) else it.filter(Char::isDigit).take(6)
            if (!recovery && code.length == 6) submit()
        },
        label = { Text(if (recovery) "Recovery code" else "Code") },
        singleLine = true,
        textStyle = MaterialTheme.typography.titleLarge.copy(letterSpacing = if (recovery) 1.sp else 6.sp),
        keyboardOptions = KeyboardOptions(keyboardType = if (recovery) KeyboardType.Ascii else KeyboardType.NumberPassword, imeAction = ImeAction.Done, autoCorrectEnabled = false),
        keyboardActions = KeyboardActions(onDone = { submit() }),
        modifier = Modifier.fillMaxWidth().focusRequester(focus),
        shape = RoundedCornerShape(12.dp),
        colors = paperFieldColors(),
    )
    error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
    SubmitButton(if (busy) null else "Continue", enabled = code.length >= 6) { submit() }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        TextButton(onClick = { recovery = !recovery; code = ""; error = null }) { Text(if (recovery) "Use your authenticator app" else "Lost your phone? Use a recovery code") }
        TextButton(onClick = { scope.launch { repo.signOut() } }) { Text("Start over") }
    }
}

/** The server requires two-step sign-in and this account hasn't set it up: set it up here. */
@Composable
private fun ColumnScope.EnrollForm(repo: Repo) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    var error by remember { mutableStateOf<String?>(null) }
    Text("This DogEar asks everyone to confirm sign-ins with a code from their phone.", style = MaterialTheme.typography.bodyLarge, color = p.ink2)
    TotpSetup(repo, onCancel = { scope.launch { repo.signOut() } }) {
        scope.launch { error = repo.finishEnrolling() }
    }
    error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
}

/** A new server's first account: an admin, with the setup code from the container log. */
@Composable
private fun ColumnScope.SetupForm(repo: Repo, server: String, setServer: (String) -> Unit, onBack: () -> Unit) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    var code by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    Text("Create the first account. It's an admin, and it can invite everyone else.", style = MaterialTheme.typography.bodyLarge, color = p.ink2)
    OutlinedTextField(
        value = server,
        onValueChange = { setServer(it.trim()) },
        label = { Text("Server address") },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, autoCorrectEnabled = false),
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = paperFieldColors(),
    )
    OutlinedTextField(
        value = code,
        onValueChange = { code = it.uppercase().take(40) },
        label = { Text("Setup code") },
        supportingText = { Text("It's printed in the container log when DogEar starts for the first time.") },
        placeholder = { Text("XXXX-XXXX-XXXX") },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false, imeAction = ImeAction.Next),
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = paperFieldColors(),
    )
    OutlinedTextField(
        value = name,
        onValueChange = { name = it.take(60) },
        label = { Text("Your name") },
        singleLine = true,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next),
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = paperFieldColors(),
    )
    OutlinedTextField(
        value = username,
        onValueChange = { username = it.lowercase().filter { c -> c.isLetterOrDigit() || c == '-' || c == '_' }.take(32) },
        label = { Text("Username") },
        supportingText = { Text("Your notes live in a folder with this name.") },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, autoCorrectEnabled = false, imeAction = ImeAction.Next),
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = paperFieldColors(),
    )
    PasswordField("Password", password, "At least 10 characters.") { password = it }
    error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
    SubmitButton(if (busy) null else "Create account", enabled = server.isNotBlank() && code.isNotBlank() && name.isNotBlank() && username.length >= 2 && password.length >= 10) {
        busy = true
        error = null
        scope.launch {
            error = repo.setUpServer(server, code, name, username, password).takeIf { it != "mfa" && it != "enroll" }
            busy = false
        }
    }
    TextButton(onClick = onBack, modifier = Modifier.fillMaxWidth()) { Text("Sign in instead") }
}

/** An invite or password-reset link from an admin: choose a password (and a name). */
@Composable
private fun ColumnScope.InviteForm(repo: Repo, onBack: () -> Unit) {
    val p = LocalPaper.current
    val scope = rememberCoroutineScope()
    var linkText by remember { mutableStateOf("") }
    var link by remember { mutableStateOf<Repo.InviteLink?>(null) }
    var info by remember { mutableStateOf<InviteInfo?>(null) }
    var name by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var again by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val i = info
    if (i == null) {
        Text("Paste the link you were sent. It looks like https://notes.example.com/invite#…", style = MaterialTheme.typography.bodyLarge, color = p.ink2)
        OutlinedTextField(
            value = linkText,
            onValueChange = { linkText = it.trim() },
            label = { Text("Invite or reset link") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false, imeAction = ImeAction.Go),
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(12.dp),
            colors = paperFieldColors(),
        )
        error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
        SubmitButton(if (busy) null else "Continue", enabled = linkText.isNotBlank()) {
            val parsed = repo.parseInvite(linkText)
            if (parsed == null) {
                error = "That isn't a whole invite link. Copy all of it, including the part after #."
                return@SubmitButton
            }
            busy = true
            error = null
            scope.launch {
                repo.inviteInfo(parsed).onSuccess {
                    link = parsed
                    info = it
                    name = it.displayName
                }.onFailure { error = it.message ?: "That link didn't work" }
                busy = false
            }
        }
        TextButton(onClick = onBack, modifier = Modifier.fillMaxWidth()) { Text("Sign in instead") }
        return
    }
    val invite = i.kind == "invite"
    Text(
        if (invite) "Hi ${i.displayName}. Choose a password to finish setting up ${i.username}." else "Choose a new password for ${i.username}. You'll be signed out everywhere else.",
        style = MaterialTheme.typography.bodyLarge,
        color = p.ink2,
    )
    if (invite) {
        OutlinedTextField(
            value = name,
            onValueChange = { name = it.take(60) },
            label = { Text("Your name") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next),
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(12.dp),
            colors = paperFieldColors(),
        )
    }
    PasswordField("Password", password, "At least 10 characters.") { password = it }
    PasswordField("Type it again", again) { again = it }
    error?.let { Text(it, color = p.danger, style = MaterialTheme.typography.bodyMedium) }
    SubmitButton(if (busy) null else if (invite) "Finish setting up" else "Save password", enabled = password.isNotEmpty() && again.isNotEmpty()) {
        if (password != again) {
            error = "The passwords don't match"
            return@SubmitButton
        }
        val l = link ?: return@SubmitButton
        busy = true
        error = null
        scope.launch {
            error = repo.acceptInvite(l, i, password, name).takeIf { it != "mfa" && it != "enroll" }
            busy = false
        }
    }
    TextButton(onClick = onBack, modifier = Modifier.fillMaxWidth()) { Text("Sign in instead") }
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

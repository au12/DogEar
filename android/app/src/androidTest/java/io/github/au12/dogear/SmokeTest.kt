package io.github.au12.dogear

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import io.github.au12.dogear.ui.MainActivity
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * On a real (emulated) phone against a real server (CI starts one with the demo notes):
 * sign in, open a note, write a new one, and check the server got it.
 */
@RunWith(AndroidJUnit4::class)
class SmokeTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(inst)
    private val server = InstrumentationRegistry.getArguments().getString("server") ?: "http://10.0.2.2:3643"
    private val user = InstrumentationRegistry.getArguments().getString("user") ?: "alex"
    private val password = InstrumentationRegistry.getArguments().getString("password") ?: "correct-horse-battery"

    private val shots = java.io.File(inst.targetContext.getExternalFilesDir(null), "shots").apply { mkdirs() }

    /**
     * A freshly started emulator is often too busy for its own launcher or System UI, and Android
     * puts "… isn't responding" over everything (the app included). Wait it out.
     */
    private fun dismissSystemDialogs() {
        if (!device.hasObject(By.textContains("t responding"))) return
        (device.findObject(By.text("Wait")) ?: device.findObject(By.text("Close app")))?.tapIfFresh()
        Thread.sleep(500)
    }

    private fun waitFor(text: String, ms: Long = 30_000) {
        val until = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < until) {
            dismissSystemDialogs()
            if (device.wait(Until.hasObject(By.textContains(text)), 2_000)) return
        }
        throw AssertionError("“$text” didn't appear")
    }

    /** Waits for something on screen and returns it. */
    private fun find(selector: BySelector, what: String, ms: Long = 30_000): UiObject2 {
        val until = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < until) {
            dismissSystemDialogs()
            device.wait(Until.findObject(selector), 2_000)?.let { return it }
        }
        throw AssertionError("$what didn't appear")
    }

    /**
     * Waits for something and taps it. Compose can redraw between finding a row and tapping it
     * (a drawer settling, a list recomposing), which leaves the found row stale; then it's found
     * again. A stale row throws before any tap is sent, so this never taps twice.
     */
    private fun tap(selector: BySelector, what: String, ms: Long = 30_000) {
        val until = System.currentTimeMillis() + ms
        while (true) {
            try {
                find(selector, what, maxOf(2_000L, until - System.currentTimeMillis())).click()
                return
            } catch (e: StaleObjectException) {
                if (System.currentTimeMillis() >= until) throw AssertionError("$what kept changing as it was tapped", e)
                Thread.sleep(300)
            }
        }
    }

    /** Taps a row found a moment ago; false if the screen redrew under it (nothing was tapped). */
    private fun UiObject2.tapIfFresh(): Boolean =
        try {
            click()
            true
        } catch (ignored: StaleObjectException) {
            false
        }

    /** Presses Back until [text] shows (the keyboard takes one press), never past it out of the app. */
    private fun backTo(text: String) {
        repeat(4) {
            if (device.wait(Until.hasObject(By.text(text)), 2_000)) {
                // Let the screen finish sliding in before the next tap.
                device.waitForIdle(3_000)
                Thread.sleep(500)
                return
            }
            device.pressBack()
        }
        waitFor(text)
    }

    /** Whether the drawer is open (it keeps where it was scrolled to, so any of its rows will do). */
    private fun drawerOpen(): Boolean =
        listOf("Dog-ears", "Trash", "Settings", "People and security").any { device.hasObject(By.text(it)) }

    /** Opens the notebook drawer (waiting for its button, and trying again if a tap is lost). */
    private fun openDrawer() {
        repeat(5) {
            dismissSystemDialogs()
            if (drawerOpen()) return
            device.wait(Until.findObject(By.desc("Notebooks")), 5_000)?.tapIfFresh()
            val until = System.currentTimeMillis() + 4_000
            while (System.currentTimeMillis() < until) {
                if (drawerOpen()) return
                Thread.sleep(250)
            }
        }
        throw AssertionError("The notebook drawer didn't open")
    }

    /** Opens the drawer and taps a row in it, scrolling the drawer to find it. */
    private fun drawerItem(text: String) {
        openDrawer()
        val until = System.currentTimeMillis() + 30_000
        var down = true
        while (System.currentTimeMillis() < until) {
            dismissSystemDialogs()
            // The drawer may still be settling, so a row found here can go stale before the tap:
            // look again on the next pass.
            if (device.findObject(By.text(text))?.tapIfFresh() == true) return
            val list = listOf("Dog-ears", "Trash", "Tags", "Settings", "Notebooks")
                .firstNotNullOfOrNull { device.findObject(By.scrollable(true).hasDescendant(By.text(it))) }
            if (list == null) {
                Thread.sleep(500)
                continue
            }
            try {
                if (!list.scroll(if (down) Direction.DOWN else Direction.UP, 0.7f)) down = !down
            } catch (ignored: StaleObjectException) {
                Thread.sleep(300)
            }
        }
        throw AssertionError("“$text” isn't in the drawer")
    }

    /** Scrolls the note down until [text] shows. */
    private fun scrollNoteTo(text: String) {
        repeat(10) {
            dismissSystemDialogs()
            if (device.wait(Until.hasObject(By.textContains(text)), 1_500)) return
            device.swipe(device.displayWidth / 2, device.displayHeight * 3 / 4, device.displayWidth / 2, device.displayHeight / 4, 20)
        }
        waitFor(text, 5_000)
    }

    /** Pictures of the real app for the README (CI publishes them on the screenshots branch). */
    private fun shot(name: String) {
        Thread.sleep(800)
        device.takeScreenshot(java.io.File(shots, "$name.png"))
    }

    @Test
    fun signInReadWriteAndSync() {
        try {
            steps()
        } catch (e: Throwable) {
            // What the phone showed, for the CI artifacts.
            runCatching { device.takeScreenshot(java.io.File(shots, "failure.png")) }
            runCatching { device.dumpWindowHierarchy(java.io.File(shots, "failure.xml")) }
            throw e
        }
    }

    private fun steps() {
        val ctx = inst.targetContext
        ctx.startActivity(Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
        waitFor("Server address")
        shot("android-signin")
        val fields = device.findObjects(By.clazz("android.widget.EditText"))
        assertTrue("sign-in fields", fields.size >= 3)
        fields[0].text = server
        fields[1].text = user
        fields[2].text = password
        tap(By.text("Sign in"), "The Sign in button")
        waitFor("All notes", 40_000)

        // The notes from the demo library, and the notebooks in the drawer.
        waitFor("Quote checklist", 40_000)
        shot("android-notes")
        device.findObject(By.desc("Notebooks"))?.tapIfFresh()
        if (device.wait(Until.hasObject(By.text("Dog-ears")), 5_000)) {
            shot("android-notebooks")
            device.pressBack()
            // Back closes the drawer and stays in the app.
            waitFor("Quote checklist")
        }

        // The formula note, with its math typeset.
        if (device.wait(Until.hasObject(By.textContains("Diffraction limit")), 10_000)) {
            tap(By.textContains("Diffraction limit"), "The formula note")
            device.wait(Until.hasObject(By.textContains("Diffraction Limited Aperture")), 40_000)
            Thread.sleep(2_000)
            shot("android-math")
            device.findObject(By.textContains("Crop Factor ("))?.tapIfFresh()
            Thread.sleep(1_500)
            shot("android-editing")
            backTo("All notes")
        }

        // A note opens in the editor and shows its text.
        tap(By.textContains("Quote checklist"), "Quote checklist in the list")
        waitFor("Before a quote goes out", 40_000)
        backTo("All notes")

        // A new note: title, then text, written with the keyboard.
        tap(By.desc("New note"), "The New note button")
        Thread.sleep(2_500)
        inst.sendStringSync("Phone test")
        device.pressEnter()
        Thread.sleep(2_000)
        inst.sendStringSync("Written on the emulator")
        Thread.sleep(3_000)
        backTo("All notes")

        // The server has it.
        val jar = object : CookieJar {
            val all = mutableListOf<Cookie>()
            override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
                all += cookies
            }
            override fun loadForRequest(url: HttpUrl) = all.filter { it.matches(url) }
        }
        val http = OkHttpClient.Builder().cookieJar(jar).build()
        val json = Json { ignoreUnknownKeys = true }
        val login = http.newCall(
            Request.Builder().url("$server/api/auth/login").header("X-Requested-With", "dogear")
                .post("""{"username":"$user","password":"$password"}""".toRequestBody("application/json".toMediaType())).build(),
        ).execute().use { json.parseToJsonElement(it.body.string()).jsonObject }
        val csrf = login["csrf"]!!.jsonPrimitive.content
        var found = false
        val deadline = System.currentTimeMillis() + 60_000
        while (!found && System.currentTimeMillis() < deadline) {
            val notes = http.newCall(Request.Builder().url("$server/api/sync?since=0&epoch=0").header("X-Requested-With", "dogear").header("X-DogEar-CSRF", csrf).build())
                .execute().use { json.parseToJsonElement(it.body.string()).jsonObject["notes"]!!.jsonArray }
            val note = notes.map { it.jsonObject }.firstOrNull { it["title"]!!.jsonPrimitive.content == "Phone test" }
            if (note != null) {
                val id = note["id"]!!.jsonPrimitive.content
                val text = http.newCall(Request.Builder().url("$server/api/notes/$id").header("X-Requested-With", "dogear").header("X-DogEar-CSRF", csrf).build())
                    .execute().use { json.parseToJsonElement(it.body.string()).jsonObject["text"]!!.jsonPrimitive.content }
                found = text.contains("Written on the emulator")
            }
            if (!found) Thread.sleep(2_000)
        }
        assertTrue("The new note reached the server", found)

        // Every note, picture and file is on the phone by now, opened or not.
        val repo = (ctx.applicationContext as DogEarApp).repo
        val kept = { repo.filesState.value.run { known && total > 0 && missing == 0 } && repo.notesKept().run { first == second } }
        val filesBy = System.currentTimeMillis() + 60_000
        while (!kept() && System.currentTimeMillis() < filesBy) Thread.sleep(500)
        assertTrue("Everything is on the phone (files ${repo.filesState.value}, notes ${repo.notesKept()})", kept())

        moreScreens()
    }

    /** The rest of what the web app does, on the phone: each screen opens and shows what it should. */
    private fun moreScreens() {
        // A note's menu: Markdown, reading, history.
        tap(By.textContains("Quote checklist"), "Quote checklist in the list")
        waitFor("Before a quote goes out", 40_000)
        tap(By.desc("Note options"), "The note's menu")
        tap(By.text("Edit as Markdown"), "Edit as Markdown")
        waitFor("Before a quote goes out", 20_000)
        shot("android-markdown")
        tap(By.desc("Note options"), "The note's menu")
        tap(By.text("Edit as rich text"), "Edit as rich text")
        waitFor("Before a quote goes out", 20_000)
        tap(By.desc("Read"), "The Read button")
        waitFor("Before a quote goes out", 20_000)
        shot("android-reading")
        tap(By.desc("Edit"), "The Edit button")
        tap(By.desc("Note options"), "The note's menu")
        tap(By.text("Version history"), "Version history")
        waitFor("Version history", 20_000)
        shot("android-history")
        backTo("All notes")

        // Notes that link here show under the note (from the Work notebook: in All notes, this
        // one is too far down to be on screen).
        drawerItem("Work")
        waitFor("Quote checklist")
        tap(By.textContains("VFD sizing notes"), "VFD sizing notes in Work")
        waitFor("output current", 40_000)
        scrollNoteTo("Linked from")
        backTo("Quote checklist")

        // Sharing a notebook.
        tap(By.desc("More"), "The notebook's menu")
        tap(By.text("Share…"), "Share…")
        waitFor("Everything in this notebook is shared", 20_000)
        shot("android-share")
        device.pressBack()
        waitFor("Quote checklist")

        // Tags.
        drawerItem("work")
        waitFor("#work")
        device.pressBack()

        // Settings, your account, sign-in and security, people and security.
        drawerItem("Settings")
        waitFor("Sign-in and security")
        shot("android-settings")
        tap(By.text("Account"), "Account")
        waitFor("Your colour")
        device.pressBack()
        tap(By.text("Sign-in and security"), "Sign-in and security")
        waitFor("Where you're signed in", 20_000)
        shot("android-security")
        device.pressBack()
        tap(By.text("People and security"), "People and security")
        // (The Add person button floats over the list; UI Automator doesn't always list it.)
        waitFor("Everyone here has their own notes", 20_000)
        shot("android-people")
        tap(By.text("Activity"), "The Activity tab")
        waitFor("Signed in", 20_000)
        device.pressBack()
        waitFor("Sign-in and security")
        device.pressBack()

        // The trash.
        drawerItem("Trash")
        waitFor("Kept for", 20_000)
        backTo("All notes")
    }
}

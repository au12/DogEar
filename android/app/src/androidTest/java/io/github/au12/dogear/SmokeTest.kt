package io.github.au12.dogear

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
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
        (device.findObject(By.text("Wait")) ?: device.findObject(By.text("Close app")))?.click()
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

    /** Presses Back until [text] shows (the keyboard takes one press), never past it out of the app. */
    private fun backTo(text: String) {
        repeat(4) {
            if (device.wait(Until.hasObject(By.text(text)), 2_000)) return
            device.pressBack()
        }
        waitFor(text)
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
        find(By.text("Sign in"), "The Sign in button").click()
        waitFor("All notes", 40_000)

        // The notes from the demo library, and the notebooks in the drawer.
        waitFor("Quote checklist", 40_000)
        shot("android-notes")
        device.findObject(By.desc("Notebooks"))?.click()
        if (device.wait(Until.hasObject(By.text("Dog-ears")), 5_000)) {
            shot("android-notebooks")
            device.pressBack()
            // Back closes the drawer and stays in the app.
            waitFor("Quote checklist")
        }

        // The formula note, with its math typeset.
        device.wait(Until.findObject(By.textContains("Diffraction limit")), 10_000)?.let { row ->
            row.click()
            device.wait(Until.hasObject(By.textContains("Diffraction Limited Aperture")), 40_000)
            Thread.sleep(2_000)
            shot("android-math")
            device.findObject(By.textContains("Crop Factor ("))?.click()
            Thread.sleep(1_500)
            shot("android-editing")
            backTo("All notes")
        }

        // A note opens in the editor and shows its text.
        find(By.textContains("Quote checklist"), "Quote checklist in the list").click()
        waitFor("Before a quote goes out", 40_000)
        backTo("All notes")

        // A new note: title, then text, written with the keyboard.
        find(By.desc("New note"), "The New note button").click()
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
    }
}

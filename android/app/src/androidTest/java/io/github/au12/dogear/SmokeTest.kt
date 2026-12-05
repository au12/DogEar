package io.github.au12.dogear

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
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

    private fun waitFor(text: String, ms: Long = 30_000) {
        assertTrue("“$text” didn't appear", device.wait(Until.hasObject(By.textContains(text)), ms))
    }

    /** Pictures of the real app for the README (CI publishes them on the screenshots branch). */
    private fun shot(name: String) {
        Thread.sleep(800)
        val dir = java.io.File(inst.targetContext.getExternalFilesDir(null), "shots").apply { mkdirs() }
        device.takeScreenshot(java.io.File(dir, "$name.png"))
    }

    @Test
    fun signInReadWriteAndSync() {
        val ctx = inst.targetContext
        ctx.startActivity(Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
        waitFor("Server address")
        shot("android-signin")
        val fields = device.findObjects(By.clazz("android.widget.EditText"))
        assertTrue("sign-in fields", fields.size >= 3)
        fields[0].text = server
        fields[1].text = user
        fields[2].text = password
        device.findObject(By.text("Sign in")).click()
        waitFor("All notes", 40_000)

        // A note from the demo library opens in the editor and shows its text.
        waitFor("Quote checklist", 40_000)
        shot("android-notes")
        device.findObject(By.desc("Notebooks"))?.click()
        if (device.wait(Until.hasObject(By.text("Dog-ears")), 5_000)) {
            shot("android-notebooks")
            device.pressBack()
        }
        // The formula note, with its math typeset.
        if (device.wait(Until.hasObject(By.textContains("Diffraction limit")), 10_000)) {
            device.findObject(By.textContains("Diffraction limit")).click()
            waitFor("Diffraction Limited Aperture", 40_000)
            Thread.sleep(2_000)
            shot("android-math")
            device.findObject(By.textContains("Crop Factor ("))?.click()
            Thread.sleep(1_500)
            shot("android-editing")
            device.pressBack()
            Thread.sleep(500)
            device.pressBack()
            waitFor("All notes")
        }
        device.findObject(By.textContains("Quote checklist")).click()
        waitFor("Before a quote goes out", 40_000)
        device.pressBack()
        waitFor("All notes")

        // A new note: title, then text, written with the keyboard.
        device.findObject(By.text("New note")).click()
        Thread.sleep(2_500)
        inst.sendStringSync("Phone test")
        device.pressEnter()
        Thread.sleep(2_000)
        inst.sendStringSync("Written on the emulator")
        Thread.sleep(3_000)
        device.pressBack()
        waitFor("All notes")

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

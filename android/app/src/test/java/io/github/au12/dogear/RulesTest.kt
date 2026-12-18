package io.github.au12.dogear

import io.github.au12.dogear.data.Api
import io.github.au12.dogear.data.Repo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The rules the app shares with the server and the web app. */
class RulesTest {
    @Test
    fun titlesAreSafeFileNames() {
        assertEquals("Plans - 2026", Repo.safeName("Plans/2026"))
        assertEquals("Q3 - review", Repo.safeName("Q3: review"))
        assertEquals("What", Repo.safeName("What?"))
        assertEquals("Untitled", Repo.safeName("   "))
        assertEquals("Untitled", Repo.safeName("..."))
        assertEquals("hidden", Repo.safeName(".hidden"))
        assertEquals("attachments", Repo.safeName("_attachments"))
        assertEquals("con_", Repo.safeName("con"))
        assertEquals(200, Repo.safeName("é".repeat(150)).toByteArray().size)
    }

    @Test
    fun serverAddresses() {
        assertEquals("https://notes.example.com/", Api.normalizeServer("notes.example.com")!!.toString())
        assertEquals("https://notes.example.com/", Api.normalizeServer("https://notes.example.com/")!!.toString())
        assertEquals("http://192.168.1.20:3643/", Api.normalizeServer("192.168.1.20:3643")!!.toString())
        // Plain http only on the home network (or a tailnet); anywhere else it becomes https.
        assertEquals("https://notes.example.com/", Api.normalizeServer("http://notes.example.com")!!.toString())
        assertEquals("https://203.0.113.5:3643/", Api.normalizeServer("203.0.113.5:3643")!!.toString())
        assertEquals("https://203.0.113.5:3643/", Api.normalizeServer("http://203.0.113.5:3643")!!.toString())
        assertEquals("http://10.0.10.5:3643/", Api.normalizeServer("http://10.0.10.5:3643")!!.toString())
        assertEquals("http://100.101.1.2:3643/", Api.normalizeServer("100.101.1.2:3643")!!.toString())
        assertEquals("http://unraid:3643/", Api.normalizeServer("unraid:3643")!!.toString())
        assertEquals("http://[fd00::5]:3643/", Api.normalizeServer("[fd00::5]:3643")!!.toString())
        assertEquals("http://tower.local:3643/", Api.normalizeServer("tower.local:3643")!!.toString())
        assertEquals("https://example.com/notes/", Api.normalizeServer("example.com/notes")!!.toString())
        assertNull(Api.normalizeServer(""))
        assertNull(Api.normalizeServer("ftp://example.com"))
    }
}

package io.github.au12.dogear.editor

import android.app.Activity
import android.content.Context
import android.os.Looper
import io.github.au12.dogear.data.Api

/**
 * One editor page kept loaded and waiting, so opening a note doesn't wait for a WebView to
 * start and the editor to load: the note screen takes the spare, and a new spare is made
 * after a note closes (and once when the app starts).
 *
 * The spare belongs to the activity it was made for; one made for another is thrown away.
 * Everything here runs on the main thread.
 */
object EditorPool {
    private var spare: EditorBridge? = null

    /** A page for a note screen: the spare if there's a good one, or a new one. */
    fun take(context: Context, api: Api, paper: Int, onEvent: (EditorEvent) -> Unit): EditorBridge {
        val s = spare
        spare = null
        if (s != null && !s.destroyed && s.owner === context && s.api === api && s.webView.parent == null) {
            s.rebind(onEvent)
            s.setPaper(paper)
            return s
        }
        s?.destroy()
        return EditorBridge(context, api, paper, onEvent)
    }

    /** Starts loading a spare page, if there isn't one already. */
    fun prepare(context: Context, api: Api, paper: Int) {
        val s = spare
        if (s != null && !s.destroyed && s.owner === context && s.api === api) return
        s?.destroy()
        spare = runCatching { EditorBridge(context, api, paper) {} }.getOrNull()
    }

    /**
     * The same, once the app has nothing else to do (making a WebView takes the main thread for
     * a moment, the first one in a while much longer): not in the middle of a scroll or an animation.
     */
    fun prepareWhenIdle(context: Context, api: Api, paper: Int) {
        Looper.getMainLooper().queue.addIdleHandler {
            if (context !is Activity || !context.isDestroyed) prepare(context, api, paper)
            false
        }
    }

    /** The activity is going away: so does the spare. */
    fun clear(context: Context? = null) {
        val s = spare ?: return
        if (context != null && s.owner !== context) return
        spare = null
        s.destroy()
    }
}

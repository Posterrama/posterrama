package app.posterrama.tv

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.net.http.SslError
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import android.view.View
import android.webkit.CookieManager
import android.webkit.HttpAuthHandler
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.util.concurrent.Executors
import org.json.JSONObject

/**
 * The posters, full screen, with a calm message over them while the server is away. The app and the
 * screensaver both show this.
 */
@SuppressLint("ViewConstructor")
class PosterScreen(context: Context, private val onTurned: (Int) -> Unit = {}) : FrameLayout(context) {

    private val settings = Settings(context)
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor { task ->
        Thread(task, "server").apply { isDaemon = true }
    }
    private val finder = Finder(context)
    private val message = MessageView(context)
    private val turned = TurnedView(context, message).apply { quarters = settings.quarters }
    private var web: WebView? = null
    private var connection = Connection(SystemClock::elapsedRealtime)
    private var running = false
    private var asking = false
    private var round = 0 // What was asked before a stop does not count any more
    private var lastAnswer = Prober.Answer.NOTHING

    // Beats that the page did not answer
    private var silent = 0

    /** The page tells when its own menu opens and closes (screen-menu.js of the server) */
    var showsPageMenu = false
        private set

    /** The page asks for the menu of the app */
    var onAppMenu: () -> Unit = {}

    /** Whether people look at posters, and not at a message */
    val showsPosters get() = connection.look == Connection.Look.POSTERS

    init {
        setBackgroundColor(context.getColor(R.color.bg))
        addView(turned, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    }

    fun start() {
        if (running) return
        running = true
        connection = Connection(SystemClock::elapsedRealtime)
        message.starting()
        if (settings.server == null) return message.noServer()
        look()
        tellSoon()
    }

    /** Nothing goes on in the background: no sound, no traffic. The next start begins afresh. */
    fun stop() {
        running = false
        round++
        asking = false
        main.removeCallbacksAndMessages(null)
        finder.stop()
        dropPage()
    }

    fun restart() {
        stop()
        start()
    }

    fun close() {
        stop()
        worker.shutdownNow()
    }

    // --- The server ---

    private val beat = Runnable { look() }

    private val ready = Runnable {
        if (connection.look == Connection.Look.LOADING) {
            connection.pageReady()
            followTurn()
            message.hide()
            if (isFocusedByNobody()) focusPage()
            again()
        }
    }

    /** The menu may be open already */
    private fun isFocusedByNobody() = rootView.findFocus().let { it == null || it === web }

    /** The server can take long not to answer, and people should not wait for that */
    private fun tellSoon() {
        main.postDelayed(::tell, TELL)
    }

    private fun again(wait: Long = connection.nextLookIn()) {
        main.removeCallbacks(beat)
        if (running) main.postDelayed(beat, wait)
    }

    private fun look() {
        val server = settings.server ?: return
        if (asking || !running) return
        if (connection.isStuck()) act(connection.pageFailed())
        if (connection.look == Connection.Look.POSTERS) checkPage()
        asking = true
        val mine = round
        worker.execute {
            val answer = Prober.ask(server)
            main.post {
                if (mine != round) return@post
                asking = false
                if (running && server == settings.server) heard(answer) else if (running) look()
            }
        }
    }

    private fun heard(answer: Prober.Answer) {
        lastAnswer = answer
        act(connection.answered(answer == Prober.Answer.POSTERRAMA))
        tell()
        if (connection.shouldSearch()) searchElsewhere()
        again()
    }

    private fun act(step: Connection.Step) {
        when (step) {
            Connection.Step.LOAD -> load()
            Connection.Step.SHOW_AWAY -> {
                dropPage()
                message.starting()
                again()
                tellSoon()
            }
            Connection.Step.NOTHING -> Unit
        }
    }

    private fun tell() {
        val server = settings.server ?: return
        if (connection.isWorthTelling()) message.away(server, lastAnswer, Finder.ownAddresses().isEmpty())
    }

    /** The router may have given the server another address. Only the one that knows this screen counts. */
    private fun searchElsewhere() {
        val old = settings.server
        val proof = settings.proof ?: return
        finder.start(onFound = { found ->
            if (found.address != old) worker.execute {
                if (Prober.isMine(found.address, proof)) main.post {
                    if (running && settings.server == old && connection.look == Connection.Look.AWAY) {
                        moveTo(found.address)
                        restart()
                    }
                }
            }
        }, onDone = {})
    }

    fun moveTo(server: ServerAddress) {
        if (server != settings.server) settings.moves++
        settings.server = server
    }

    // --- The page ---

    private fun load() {
        val server = settings.server ?: return
        silent = 0
        dropPage()
        val page = makePage(server)
        web = page
        addView(page, 0, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        // The displays go to the right one themselves, so any of them will do
        page.loadUrl(server.origin + settings.display)
    }

    private fun dropPage() {
        val page = web ?: return
        web = null
        showsPageMenu = false
        main.removeCallbacks(ready)
        removeView(page)
        page.stopLoading()
        // Later, as this can be the page that is just telling what went wrong
        Handler(Looper.getMainLooper()).post(page::destroy)
    }

    /** A page that hangs does not answer. Then it gets a new one. */
    private fun checkPage() {
        val page = web ?: return
        if (++silent > 2) {
            Log.w(TAG, "The page does not answer")
            act(connection.pageFailed())
            return
        }
        page.evaluateJavascript("1") { if (web === page) silent = 0 }
        askMe { id, secret ->
            if (id.isEmpty()) return@askMe
            val proof = ServerProof.of(id, secret)
            if (proof != settings.proof) settings.proof = proof
        }
    }

    private fun failed(page: WebView, why: String) {
        if (web !== page) return
        Log.w(TAG, "The page failed: $why")
        act(connection.pageFailed())
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun makePage(server: ServerAddress): WebView {
        val page = WebView(context)
        page.setBackgroundColor(Color.TRANSPARENT)
        page.isVerticalScrollBarEnabled = false
        page.isHorizontalScrollBarEnabled = false
        page.overScrollMode = View.OVER_SCROLL_NEVER
        page.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            // The fanfare of a film night has nobody who clicks first
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            allowFileAccess = false
            allowContentAccess = false
            setGeolocationEnabled(false)
            setSupportZoom(false)
            // Text as large as the page means it, whatever the TV is set to
            textZoom = 100
            userAgentString = "$userAgentString PosterramaTV/${BuildConfig.VERSION_NAME}"
        }
        introduce(page, server)
        listen(page, server)
        page.webViewClient = Client(server)
        page.webChromeClient = Chrome()
        return page
    }

    /**
     * Tells the page which screen this is, before it makes up a number itself. What the page kept
     * from an earlier time at this address is out of date, and the server would refuse it. Without
     * it, the server recognises this screen by its number.
     */
    private fun introduce(page: WebView, server: ServerAddress) {
        val id = settings.screenId
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setCookie(server.origin, "pr_iid=$id; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax")
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(
                page,
                """
                try {
                    const kept = localStorage, moves = '${settings.moves}';
                    if (kept.getItem('posterrama.tv.moves') !== moves) {
                        Object.keys(kept)
                            .filter(key => /^posterrama[.-]device[.-]/.test(key))
                            .forEach(key => kept.removeItem(key));
                        indexedDB.deleteDatabase('posterrama');
                        kept.setItem('posterrama.tv.moves', moves);
                    }
                    kept.setItem('posterrama.installId', ${JSONObject.quote(id)});
                } catch (e) {}
                """.trimIndent(),
                setOf(server.origin),
            )
        }
    }

    @SuppressLint("RequiresFeature")
    private fun listen(page: WebView, server: ServerAddress) {
        if (!hearsPage) return
        WebViewCompat.addWebMessageListener(page, "posterramaApp", setOf(server.origin)) { _, said, _, _, _ ->
            if (web !== page) return@addWebMessageListener
            when (said.data) {
                "menu:open" -> showsPageMenu = true
                "menu:closed" -> showsPageMenu = false
                "app:menu" -> onAppMenu()
            }
        }
    }

    private inner class Client(private val server: ServerAddress) : WebViewClient() {

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            // Inside the page the server itself decides, such as for a trailer of YouTube
            val fine = if (request.isForMainFrame) server.owns(url) else url.startsWith("https://") || server.owns(url)
            if (!fine) Log.i(TAG, "Not opened: another site")
            return !fine
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url.toString()
            val strange = (request.isForMainFrame || url.startsWith("http://")) && !server.owns(url)
            return if (strange) WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", null, null) else null
        }

        override fun onPageStarted(view: WebView, url: String, icon: Bitmap?) {
            main.removeCallbacks(ready)
            // The menu went away with the page before
            showsPageMenu = false
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (web !== view || !server.owns(url)) return
            val path = Uri.parse(url).path
            if (path in DISPLAYS && path != settings.display) settings.display = path.orEmpty()
            // A display that turns out to be the wrong one goes to another right away
            main.removeCallbacks(ready)
            main.postDelayed(ready, 500)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) failed(view, "error ${error.errorCode}")
        }

        override fun onReceivedHttpError(
            view: WebView,
            request: WebResourceRequest,
            response: WebResourceResponse,
        ) {
            if (request.isForMainFrame) failed(view, "answer ${response.statusCode}")
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            handler.cancel()
        }

        override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, host: String, realm: String) {
            handler.cancel()
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            if (web === view) failed(view, if (detail.didCrash()) "it crashed" else "the TV needed the memory")
            else view.destroy()
            return true
        }
    }

    private class Chrome : WebChromeClient() {
        // Otherwise a grey sign to play shows for a moment before every video
        override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)

        // Nobody is there to close a dialog
        override fun onJsAlert(view: WebView, url: String, text: String, result: JsResult) = no(result)
        override fun onJsConfirm(view: WebView, url: String, text: String, result: JsResult) = no(result)
        override fun onJsBeforeUnload(view: WebView, url: String, text: String, result: JsResult): Boolean {
            result.confirm()
            return true
        }

        override fun onJsPrompt(view: WebView, url: String, text: String, value: String?, result: JsPromptResult) =
            no(result)

        private fun no(result: JsResult): Boolean {
            result.cancel()
            return true
        }
    }

    /** The page turns itself when the server says so. It remembers how, for the start without a server. */
    private fun followTurn() = askPage("(window.PosterramaTurn||{}).now||0") { answer ->
        val quarters = (answer?.toIntOrNull() ?: return@askPage) / 90
        if (quarters == settings.quarters) return@askPage
        settings.quarters = quarters
        turned.quarters = quarters
        onTurned(quarters)
    }

    // --- For the menu ---

    private val hearsPage = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)

    /**
     * The menu of the page: how this screen looks. False when there is none: with an older server,
     * without the posters, or when it does not come.
     */
    fun openPageMenu(onAnswer: (Boolean) -> Unit) {
        if (!hearsPage) return onAnswer(false)
        val script = "((menu)=>!!(menu&&menu.isOffered()&&(menu.open(),1)))((window.PosterramaCore||{}).screenMenu)"
        askPage(script) { answer ->
            if (answer != "true") return@askPage onAnswer(false)
            main.postDelayed({ onAnswer(showsPageMenu) }, 1_500)
        }
    }

    /** One level up in that menu */
    fun pageMenuBack() = askPage("window.PosterramaCore.screenMenu.back()") {
        // Closed now, or gone already: the next press is for the app again
        if (it != "true") showsPageMenu = false
    }

    fun closePageMenu() = askPage("window.PosterramaCore.screenMenu.close()") {}

    /**
     * Asks something of the page; null when there is none, or when it hangs. A picture that is
     * turned is a page in a frame (turn.js of the server), and then the question goes there.
     */
    fun askPage(script: String, onAnswer: (String?) -> Unit) {
        val page = web
        if (page == null || !showsPosters) return onAnswer(null)
        var waiting = true
        fun answer(text: String?) {
            if (waiting) onAnswer(text)
            waiting = false
        }
        main.postDelayed({ answer(null) }, 1_500)
        // Not with eval(), which the server forbids its pages
        val there = "(document.getElementById('turned')||{}).contentWindow||window"
        val asked = "(window=>((document,location,PosterramaDevice)=>($script))" +
            "(window.document,window.location,window.PosterramaDevice))($there)"
        page.evaluateJavascript(asked) { answer(it?.takeIf { text -> text != "null" }) }
    }

    /** Which screen this is for the server, and its secret; both empty while it has no number yet */
    private fun askMe(onAnswer: (String, String) -> Unit) {
        val state = "(window.PosterramaDevice&&PosterramaDevice.getState&&PosterramaDevice.getState())||null"
        askPage(state) { text ->
            val me = text?.let { runCatching { JSONObject(it) }.getOrNull() }
            val id = me?.optString("deviceId").orEmpty()
            val secret = me?.optString("deviceSecret").orEmpty()
            if (id.isEmpty() || id == "null" || secret.isEmpty()) onAnswer("", "") else onAnswer(id, secret)
        }
    }

    /** The name of this TV in the admin; null when it is not in the list of screens */
    fun askName(onAnswer: (String?) -> Unit) {
        val server = settings.server ?: return onAnswer(null)
        askMe { id, secret ->
            if (id.isEmpty()) return@askMe onAnswer(null)
            runCatching {
                worker.execute {
                    val name = Prober.nameOf(server, id, secret)
                    main.post { onAnswer(name) }
                }
            }
        }
    }

    fun focusPage() {
        web?.requestFocus()
    }

    fun sendKey(event: KeyEvent) = web?.dispatchKeyEvent(event) ?: false

    private companion object {
        const val TAG = "Posterrama"
        const val TELL = 8_500L
        val DISPLAYS = setOf("/screensaver", "/wallart", "/cinema")
    }
}

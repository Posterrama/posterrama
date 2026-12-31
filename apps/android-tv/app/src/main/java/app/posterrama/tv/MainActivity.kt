package app.posterrama.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher

/** The posters, and over them the menu or the choice of a server */
class MainActivity : Activity() {

    private lateinit var root: FrameLayout
    private lateinit var screen: PosterScreen
    private lateinit var settings: Settings
    private var menu: MenuView? = null
    private var menuConnected = true
    private var chooser: ChooserView? = null
    private var hint: TextView? = null
    private var opening = false
    private val main = Handler(Looper.getMainLooper())

    // OK waits until it is let go, as holding it opens the menu
    private var okDown: KeyEvent? = null
    private var okOpenedMenu = false

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        settings = Settings(this)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        root = FrameLayout(this)
        val turned = TurnedView(this, root).apply { quarters = settings.quarters }
        screen = PosterScreen(this) { turned.quarters = it }
        screen.onAppMenu = ::openAppMenu
        setContentView(
            FrameLayout(this).apply {
                addView(screen, fill())
                addView(turned, fill())
            },
        )
        hideBars()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, ::goBack)
        }
        if (settings.server == null) choose()
    }

    override fun onStart() {
        super.onStart()
        if (chooser == null) screen.start()
    }

    override fun onStop() {
        super.onStop()
        main.removeCallbacksAndMessages(null)
        opening = false
        hideHint()
        closeMenu()
        screen.stop()
    }

    override fun onDestroy() {
        chooser?.close()
        screen.close()
        main.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    override fun onWindowFocusChanged(focused: Boolean) {
        super.onWindowFocusChanged(focused)
        if (!focused) return
        hideBars()
        // Back from the settings of the TV, where something may be allowed now
        menu?.show(items())
    }

    private fun fill() = FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT,
        FrameLayout.LayoutParams.MATCH_PARENT,
    )

    private fun hideBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.insetsController?.apply {
                hide(WindowInsets.Type.systemBars())
                systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
            return
        }
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or
            View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
            View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
            View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE
    }

    // --- The choice of a server ---

    private fun choose() {
        closeMenu()
        screen.stop()
        screen.visibility = View.GONE
        chooser = ChooserView(this) { server ->
            screen.moveTo(server)
            closeChooser()
        }.also { root.addView(it, fill()) }
    }

    private fun closeChooser() {
        chooser?.close()
        root.removeView(chooser)
        chooser = null
        screen.visibility = View.VISIBLE
        screen.start()
        main.postDelayed(::offerHint, 5_000)
    }

    /** Waits for the posters: on the card "Connect this screen", Back does something else */
    private fun offerHint() {
        if (settings.knowsMenu || hint != null || chooser != null) return
        screen.askPage(HAS_CARD) { if (it == "false") showHint() else main.postDelayed(::offerHint, 3_000) }
    }

    private fun showHint() {
        val text = words(getString(R.string.menu_hint), soft = false).apply {
            background = box(getColor(R.color.shade), radius = 24)
            setPadding(dp(20), dp(10), dp(20), dp(10))
        }
        root.addView(
            text,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL,
            ).apply { bottomMargin = dp(36) },
        )
        hint = text
        main.postDelayed(::hideHint, 12_000)
    }

    private fun hideHint() {
        root.removeView(hint)
        hint = null
    }

    // --- The menu ---

    /** That of the page, and otherwise the one of the app */
    private fun openMenu() {
        if (menu != null || chooser != null || opening) return
        hideHint()
        settings.knowsMenu = true
        opening = true
        screen.openPageMenu { there ->
            opening = false
            if (!there) openAppMenu()
        }
    }

    private fun openAppMenu() {
        if (menu != null || chooser != null) return
        if (screen.showsPageMenu) screen.closePageMenu()
        val view = MenuView(this)
        menu = view
        menuConnected = true
        root.addView(view, fill())
        view.tell(about(null))
        view.show(items())
        if (!screen.showsPosters) return
        screen.askName { name ->
            if (menu !== view) return@askName
            view.tell(
                about(
                    when {
                        name == null -> getString(R.string.about_not_connected)
                        name.isEmpty() -> null
                        else -> getString(R.string.about_screen, name)
                    },
                ),
            )
            menuConnected = name != null
            if (!menuConnected) view.show(items())
        }
    }

    private fun about(which: String?) = listOfNotNull(
        which,
        settings.server?.let { getString(R.string.about_server, it.short) },
        getString(R.string.about_version, BuildConfig.VERSION_NAME),
    ).joinToString("\n")

    private fun items(): List<MenuView.Item> = listOfNotNull(
        item(R.string.menu_continue) { closeMenu() },
        if (menuConnected) null else item(R.string.menu_connect) {
            closeMenu()
            // The page has its own card for this. It starts afresh to report as the new screen.
            screen.askPage("Promise.resolve(PosterramaDevice.showSetup()).then(()=>location.reload()),1") {}
        },
        item(R.string.menu_reload) {
            closeMenu()
            screen.restart()
        },
        item(R.string.menu_server) { choose() },
        item(if (startsWithTv()) R.string.menu_start_on else R.string.menu_start_off) {
            switchStart()
            menu?.show(items())
        },
        item(R.string.menu_dream) { openDreamSettings() },
        item(R.string.menu_leave) {
            closeMenu()
            leave()
        },
    )

    private fun item(text: Int, onClick: () -> Unit) = MenuView.Item(getString(text), onClick)

    private fun closeMenu() {
        val view = menu ?: return
        menu = null
        root.removeView(view)
        screen.focusPage()
    }

    private fun leave() {
        moveTaskToBack(true)
    }

    /** Chosen here, and allowed in the settings of the TV */
    private fun startsWithTv() = settings.startsWithTv && StartReceiver.mayStart(this)

    private fun switchStart() {
        settings.startsWithTv = !startsWithTv()
        if (!settings.startsWithTv || StartReceiver.mayStart(this)) return
        val ask = Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName"))
        if (open(ask)) {
            say(R.string.start_not_allowed)
        } else {
            settings.startsWithTv = false
            say(R.string.start_not_possible)
        }
    }

    private fun openDreamSettings() {
        if (!open(Intent(android.provider.Settings.ACTION_DREAM_SETTINGS))) say(R.string.dream_not_possible)
    }

    private fun open(intent: Intent) = try {
        startActivity(intent)
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (_: SecurityException) {
        false
    }

    private fun say(text: Int) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    // --- The remote control ---

    private fun goBack() {
        when {
            menu != null -> closeMenu()
            chooser != null -> if (settings.server == null) leave() else closeChooser()
            screen.showsPageMenu -> screen.pageMenuBack()
            // Back first closes the card "Connect this screen" of the page
            else -> screen.askPage(CLOSE_CARD) { if (it != "true") openMenu() }
        }
    }

    // Newer ones call goBack() by themselves, see onCreate()
    @SuppressLint("GestureBackNavigation")
    @Deprecated("For Android 12 and older")
    override fun onBackPressed() = goBack()

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode in MENU_KEYS) {
            if (event.action == KeyEvent.ACTION_UP) toggleMenu()
            return true
        }
        if (okOpenedMenu && event.keyCode in OK_KEYS) {
            // Still the same press, which must not choose something in the menu
            if (event.action == KeyEvent.ACTION_UP) okOpenedMenu = false
            return true
        }
        val withPage = menu == null && chooser == null
        if (withPage && !screen.showsPageMenu && event.keyCode in OK_KEYS) return pressOk(event)
        return super.dispatchKeyEvent(event)
    }

    private fun toggleMenu() = when {
        menu != null -> closeMenu()
        screen.showsPageMenu -> screen.closePageMenu()
        else -> openMenu()
    }

    private fun pressOk(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            if (event.repeatCount == 0) okDown = event
            else if (okDown != null && (event.isLongPress || event.eventTime - event.downTime >= HOLD)) {
                okDown = null
                okOpenedMenu = true
                openMenu()
            }
            return true
        }
        val down = okDown ?: return true
        okDown = null
        screen.sendKey(down)
        screen.sendKey(event)
        return true
    }

    private companion object {
        const val HOLD = 600L
        val MENU_KEYS = setOf(KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SETTINGS, KeyEvent.KEYCODE_INFO)
        val OK_KEYS = setOf(KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER)
        const val HAS_CARD = "!!document.getElementById('pr-close')"
        const val CLOSE_CARD =
            "(()=>{const b=document.getElementById('pr-close');if(b)b.click();return !!b})()"
    }
}

package app.posterrama.tv

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import java.util.concurrent.Executors

/** The first screen: shows every Posterrama in the house, and takes an address when there is none */
@SuppressLint("ViewConstructor")
class ChooserView(context: Context, private val onChosen: (ServerAddress) -> Unit) : FrameLayout(context) {

    private val finder = Finder(context)
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val status = context.words()
    private val found = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    private val again = context.choice(context.getString(R.string.search_again)) { search() }
    private val typing = LinearLayout(context).apply { isBaselineAligned = false }
    private val address = EditText(context)
    private var count = 0
    private var trying = false

    @Volatile
    private var attempt = 0

    init {
        setBackgroundColor(context.getColor(R.color.bg))
        val column = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(context.dp(56), context.dp(40), context.dp(56), context.dp(40))
        }
        column.put(context.heading(context.getString(R.string.choose_title), 56f))
        column.put(status, top = 10)
        column.put(found, top = 14, width = LinearLayout.LayoutParams.MATCH_PARENT)
        column.put(context.words(context.getString(R.string.type_label), soft = false), top = 26)
        makeTyping()
        column.put(typing, top = 8, width = LinearLayout.LayoutParams.MATCH_PARENT)
        column.put(again, top = 22)
        val scroll = ScrollView(context).apply {
            isVerticalScrollBarEnabled = false
            isFillViewport = true
            addView(column)
        }
        addView(scroll, LayoutParams(context.dp(720), LayoutParams.MATCH_PARENT, Gravity.CENTER_HORIZONTAL))
        search()
    }

    private fun makeTyping() {
        address.apply {
            hint = context.getString(R.string.type_hint)
            typeface = resources.getFont(R.font.archivo)
            textSize = 18f
            setTextColor(context.getColor(R.color.ink))
            setHintTextColor(context.getColor(R.color.faint))
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = EditorInfo.IME_ACTION_GO or EditorInfo.IME_FLAG_NO_EXTRACT_UI
            isSingleLine = true
            minHeight = context.dp(46)
            setPadding(context.dp(16), 0, context.dp(16), 0)
            background = context.box(context.getColor(R.color.panel), context.getColor(R.color.line))
            setOnFocusChangeListener { _, focused ->
                background = context.box(
                    context.getColor(R.color.panel),
                    context.getColor(if (focused) R.color.glow else R.color.line),
                )
            }
            setOnEditorActionListener { _, _, _ ->
                connect()
                true
            }
        }
        typing.addView(address, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        typing.addView(
            context.choice(context.getString(R.string.connect)) { connect() },
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
                .apply { marginStart = context.dp(10) },
        )
    }

    private fun search() {
        count = 0
        found.removeAllViews()
        status.setText(R.string.searching)
        again.visibility = View.INVISIBLE
        finder.start(::add) {
            again.visibility = View.VISIBLE
            if (trying) return@start
            status.setText(if (count == 0) R.string.found_none else R.string.found_choose)
            if (count == 0 && !address.hasFocus()) again.requestFocus()
        }
    }

    private fun add(one: Finder.Found) {
        val name = one.name ?: context.getString(R.string.app_name)
        val button = context.choice("$name\n${one.address.short}") { choose(one.address) }
        found.put(button, top = 8, width = LinearLayout.LayoutParams.MATCH_PARENT)
        // The first one is ready to be chosen, unless somebody is typing
        if (count++ == 0 && !(address.hasFocus() && address.text.isNotEmpty())) button.requestFocus()
        if (!trying) status.setText(R.string.found_choose)
    }

    private fun choose(server: ServerAddress) {
        close()
        onChosen(server)
    }

    private fun connect() {
        val guesses = ServerAddress.guesses(address.text.toString())
        if (guesses.isEmpty()) return status.setText(R.string.type_wrong)
        trying = true
        // Another address, or a server from the list, takes the place of the one that is being tried
        val mine = ++attempt
        status.setText(R.string.connecting)
        worker.execute {
            var best = Prober.Answer.NOTHING
            for (guess in guesses) {
                if (mine != attempt) return@execute
                val answer = Prober.ask(guess)
                if (answer == Prober.Answer.POSTERRAMA) {
                    main.post { if (mine == attempt) choose(guess) }
                    return@execute
                }
                if (answer != Prober.Answer.NOTHING && best == Prober.Answer.NOTHING) best = answer
            }
            main.post {
                if (mine != attempt) return@post
                trying = false
                status.setText(
                    when (best) {
                        Prober.Answer.SOMETHING_ELSE -> R.string.type_something_else
                        Prober.Answer.NOT_SAFE -> R.string.type_not_safe
                        Prober.Answer.BAD_CERTIFICATE -> R.string.type_certificate
                        else -> R.string.type_nothing
                    },
                )
            }
        }
    }

    fun close() {
        attempt++
        finder.stop()
        main.removeCallbacksAndMessages(null)
        worker.shutdownNow()
    }
}

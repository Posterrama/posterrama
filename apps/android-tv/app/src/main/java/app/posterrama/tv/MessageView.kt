package app.posterrama.tv

import android.content.Context
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout

/** What the screen says when there are no posters to show. Dark and calm: it may stay all night. */
class MessageView(context: Context) : FrameLayout(context) {

    private val sign = ImageView(context).apply { setImageResource(R.drawable.sign) }
    private val title = context.heading("")
    private val text = context.words()
    private val card = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
    }
    private var place = 0

    init {
        setBackgroundColor(context.getColor(R.color.bg))
        // Room for a screen on its side, also when the card drifts
        setPadding(context.dp(36), 0, context.dp(36), 0)
        text.gravity = Gravity.CENTER
        text.maxWidth = context.dp(560)
        card.addView(sign, LinearLayout.LayoutParams(context.dp(84), context.dp(84)))
        card.put(title, top = 22)
        card.put(text, top = 12)
        addView(card, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER))
    }

    private fun say(heading: String, line: String) {
        title.text = heading
        text.text = line
        title.visibility = if (heading.isEmpty()) View.GONE else View.VISIBLE
        text.visibility = if (line.isEmpty()) View.GONE else View.VISIBLE
        animate().cancel()
        alpha = 1f
        visibility = View.VISIBLE
    }

    /** Only the sign, as most of the time the posters are there a moment later */
    fun starting() = say("", "")

    fun noServer() = say(
        context.getString(R.string.no_server_title),
        context.getString(R.string.no_server_text),
    )

    fun away(server: ServerAddress, answer: Prober.Answer, noNetwork: Boolean) {
        val line = when {
            noNetwork -> context.getString(R.string.away_no_network)
            answer == Prober.Answer.SOMETHING_ELSE -> context.getString(R.string.away_something_else, server.short)
            answer == Prober.Answer.BAD_CERTIFICATE -> context.getString(R.string.away_certificate, server.short)
            answer == Prober.Answer.NOT_SAFE -> context.getString(R.string.away_not_safe, server.short)
            else -> context.getString(R.string.away_nothing, server.short)
        }
        say(context.getString(R.string.away_title), line)
        drift()
    }

    /** Another place every time, so that nothing burns into the screen */
    private fun drift() {
        val (x, y) = PLACES[place++ % PLACES.size]
        card.animate().translationX(context.dp(x).toFloat()).translationY(context.dp(y).toFloat()).setDuration(4_000)
    }

    fun hide() {
        animate().alpha(0f).setDuration(600).withEndAction { visibility = View.GONE }
    }

    private companion object {
        val PLACES = listOf(0 to 0, 60 to -30, 110 to 20, 40 to 60, -50 to 50, -110 to 0, -60 to -50)
    }
}

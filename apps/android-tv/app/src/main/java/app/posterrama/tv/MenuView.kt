package app.posterrama.tv

import android.content.Context
import android.view.Gravity
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView

/** The small menu over the posters */
class MenuView(context: Context) : FrameLayout(context) {

    class Item(val text: CharSequence, val onClick: () -> Unit)

    private val list = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    private val about = context.words(size = 14f)

    init {
        setBackgroundColor(context.getColor(R.color.shade))
        isClickable = true
        val side = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(context.getColor(R.color.panel))
            // Inside the edge that some TVs cut off
            setPadding(context.dp(36), context.dp(30), context.dp(48), context.dp(30))
        }
        side.put(context.heading(context.getString(R.string.app_name)))
        side.put(about, top = 6)
        side.addView(
            ScrollView(context).apply {
                isVerticalScrollBarEnabled = false
                addView(list)
            },
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f).apply {
                topMargin = context.dp(16)
            },
        )
        addView(side, LayoutParams(context.dp(400), LayoutParams.MATCH_PARENT, Gravity.END))
    }

    fun tell(text: CharSequence) {
        about.text = text
    }

    /** Keeps the place of the remote control when the list is made again */
    fun show(items: List<Item>) {
        val at = list.indexOfChild(list.focusedChild).coerceAtLeast(0)
        list.removeAllViews()
        for (item in items) {
            list.put(context.choice(item.text, item.onClick), top = 8, width = LinearLayout.LayoutParams.MATCH_PARENT)
        }
        list.getChildAt(at.coerceAtMost(list.childCount - 1))?.requestFocus()
    }
}

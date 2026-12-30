package app.posterrama.tv

import android.annotation.SuppressLint
import android.content.Context
import android.view.View
import android.view.ViewGroup

/**
 * Shows its only child turned by quarters. A TV that hangs on its side does not know that. The page
 * turns itself, as the server says; this lets the menu and the messages of the app turn along.
 */
@SuppressLint("ViewConstructor")
class TurnedView(context: Context, private val content: View) : ViewGroup(context) {

    /** Quarters to the right, 0 to 3 */
    var quarters = 0
        set(value) {
            field = value.mod(4)
            content.rotation = 90f * field
            requestLayout()
        }

    private val isOnItsSide get() = quarters % 2 == 1

    init {
        addView(content)
    }

    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val width = MeasureSpec.getSize(widthSpec)
        val height = MeasureSpec.getSize(heightSpec)
        setMeasuredDimension(width, height)
        content.measure(
            MeasureSpec.makeMeasureSpec(if (isOnItsSide) height else width, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(if (isOnItsSide) width else height, MeasureSpec.EXACTLY),
        )
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        // Around the middle, which is also the point around which it turns
        val x = (right - left - content.measuredWidth) / 2
        val y = (bottom - top - content.measuredHeight) / 2
        content.layout(x, y, x + content.measuredWidth, y + content.measuredHeight)
    }
}

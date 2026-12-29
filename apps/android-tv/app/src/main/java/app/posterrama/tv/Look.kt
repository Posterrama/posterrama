package app.posterrama.tv

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/** The look of the admin of Posterrama, for the few things the app draws itself */
internal fun Context.dp(size: Int) =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, size.toFloat(), resources.displayMetrics).toInt()

internal fun Context.box(color: Int, line: Int? = null, radius: Int = 6) = GradientDrawable().apply {
    setColor(color)
    cornerRadius = dp(radius).toFloat()
    if (line != null) setStroke(dp(1), line)
}

internal fun Context.heading(text: CharSequence, size: Float = 44f) = TextView(this).apply {
    this.text = text
    typeface = resources.getFont(R.font.league_gothic)
    setTextColor(getColor(R.color.ink))
    textSize = size
    includeFontPadding = false
}

internal fun Context.words(text: CharSequence = "", soft: Boolean = true, size: Float = 16f) = TextView(this).apply {
    this.text = text
    typeface = resources.getFont(R.font.archivo)
    setTextColor(getColor(if (soft) R.color.soft else R.color.ink))
    textSize = size
    setLineSpacing(0f, 1.25f)
}

/** Orange where the remote control is */
internal fun Context.choice(text: CharSequence, onClick: () -> Unit) = Button(this, null, 0).apply {
    this.text = text
    typeface = Typeface.create(resources.getFont(R.font.archivo), Typeface.BOLD)
    textSize = 16f
    isFocusable = true
    isClickable = true
    gravity = Gravity.CENTER_VERTICAL or Gravity.START
    minHeight = dp(46)
    setPadding(dp(18), dp(8), dp(18), dp(8))
    val focused = intArrayOf(android.R.attr.state_focused)
    setTextColor(ColorStateList(arrayOf(focused, intArrayOf()), intArrayOf(getColor(R.color.on), getColor(R.color.ink))))
    background = StateListDrawable().apply {
        addState(focused, box(getColor(R.color.glow)))
        addState(intArrayOf(), box(getColor(R.color.panel), getColor(R.color.line)))
    }
    setOnClickListener { onClick() }
}

internal fun LinearLayout.put(view: android.view.View, top: Int = 0, width: Int = WRAP_CONTENT) {
    addView(view, LinearLayout.LayoutParams(width, WRAP_CONTENT).apply { topMargin = context.dp(top) })
}

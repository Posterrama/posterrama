package app.posterrama.tv

import android.service.dreams.DreamService

/** Posterrama as the screensaver of the TV. Any key ends it, as with every screensaver. */
class PosterDream : DreamService() {

    private var screen: PosterScreen? = null

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        isInteractive = false
        isFullscreen = true
        isScreenBright = true
        screen = PosterScreen(this).also(::setContentView)
    }

    override fun onDreamingStarted() {
        super.onDreamingStarted()
        screen?.start()
    }

    override fun onDreamingStopped() {
        screen?.stop()
        super.onDreamingStopped()
    }

    override fun onDetachedFromWindow() {
        screen?.close()
        screen = null
        super.onDetachedFromWindow()
    }
}

package io.github.pedroadesantez.finora

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import androidx.core.view.isVisible

/**
 * Stands in for the page until the server has answered. It looks like Splash in
 * apps/web/src/components/ui.tsx, which takes over from it in the same place.
 */
@SuppressLint("ViewConstructor")
class LoadingView(context: Context) : FrameLayout(context) {
    private val ring = ImageView(context).apply { setImageResource(R.drawable.loading_ring) }
    private val turning = ObjectAnimator.ofFloat(ring, View.ROTATION, 0f, 360f).apply {
        duration = 1000
        interpolator = LinearInterpolator()
        repeatCount = ValueAnimator.INFINITE
    }
    private val note = TextView(context).apply {
        setText(R.string.waking)
        textSize = 14f
        gravity = Gravity.CENTER
        setTextColor(context.getColor(R.color.muted))
        accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val explain = Runnable { note.isVisible = true }

    init {
        setBackgroundColor(context.getColor(R.color.canvas))
        contentDescription = context.getString(R.string.loading)
        // Touches must not reach the page behind it.
        isClickable = true
        val dp = resources.displayMetrics.density
        val center = { LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER) }
        addView(ring, center())
        addView(ImageView(context).apply { setImageResource(R.drawable.loading_mark) }, center())
        addView(
            note,
            LayoutParams(MATCH_PARENT, WRAP_CONTENT, Gravity.CENTER).apply {
                topMargin = (84 * dp).toInt()
                marginStart = (24 * dp).toInt()
                marginEnd = marginStart
            },
        )
        isVisible = false
    }

    fun show() {
        animate().cancel()
        alpha = 1f
        isVisible = true
        note.isVisible = false
        if (!turning.isStarted) turning.start()
        removeCallbacks(explain)
        postDelayed(explain, EXPLAIN_AFTER)
    }

    fun hide() {
        removeCallbacks(explain)
        animate().alpha(0f).setDuration(150).withEndAction {
            isVisible = false
            turning.cancel()
        }
    }

    override fun onDetachedFromWindow() {
        removeCallbacks(explain)
        turning.cancel()
        super.onDetachedFromWindow()
    }

    private companion object {
        const val EXPLAIN_AFTER = 5_000L
    }
}

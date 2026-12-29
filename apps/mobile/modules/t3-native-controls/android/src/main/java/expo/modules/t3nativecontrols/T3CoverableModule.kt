package expo.modules.t3nativecontrols

import android.content.Context
import android.graphics.Rect
import android.graphics.drawable.Animatable
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsAnimation
import android.widget.ImageView
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class T3CoverableModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3Coverable")

    View(T3CoverableView::class) {
      Prop("shownHeight") { view: T3CoverableView, height: Float -> view.shownHeight = height }
      Prop("still") { view: T3CoverableView, still: Boolean -> view.still = still }
      Prop("inert") { view: T3CoverableView, inert: Boolean -> view.inert = inert }
    }
  }
}

private const val UNCLIPPED = 1 shl 20

/**
 * Draws only the top of its children, down to what covers them. They stay attached and laid out, so
 * lists keep their place, and what lies under the cover stays recorded, so it can show at once.
 */
class T3CoverableView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var shownHeight = Float.MAX_VALUE
    set(value) {
      if (field == value) return
      field = value
      val pixels = (value * resources.displayMetrics.density).toInt()
      clipBounds = null
      if (pixels > 0) {
        stopped.forEach { it.drawable?.setVisible(true, false) }
        stopped.clear()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          leaveOut(if (pixels < UNCLIPPED) viewsOffScreen(this) else emptySet())
        }
      }
      if (pixels < UNCLIPPED) clipBounds = Rect(0, 0, UNCLIPPED, pixels)
    }

  private var leftOut = emptySet<View>()

  /**
   * For each frame Android goes through every view of the window, and most of them are rows of a
   * list above or below the screen. They stay out for as long as something covers the children.
   */
  @RequiresApi(Build.VERSION_CODES.Q)
  private fun leaveOut(views: Set<View>) {
    for (view in leftOut + views) {
      val visibility = if (view in views) INVISIBLE else VISIBLE
      if (view.visibility == visibility) continue
      view.setTransitionVisibility(visibility)
      (view.parent as? View)?.invalidate()
    }
    leftOut = views
    drawChanges()
  }

  private fun drawChanges() {
    getChildAt(0)?.let { super.onDescendantInvalidated(it, it) }
  }

  private fun canHoldList(view: View) = view.height > height / 2

  private fun viewsOffScreen(group: ViewGroup): Set<View> {
    val screen = Rect()
    if (!group.getLocalVisibleRect(screen)) return emptySet()
    val place = Rect()
    return (0 until group.childCount).map(group::getChildAt).flatMapTo(mutableSetOf()) { child ->
      child.getHitRect(place)
      when {
        place.isEmpty || Rect.intersects(place, screen) ->
          if (child is ViewGroup && canHoldList(child)) viewsOffScreen(child) else emptySet()
        child.visibility == VISIBLE || child in leftOut -> setOf(child)
        else -> emptySet()
      }
    }
  }

  /**
   * Holds back what asks to be drawn while the view moves as one layer. React Native's views do not
   * clip, so Android draws all of the layer anew for any change in it.
   */
  var still = false
    set(value) {
      if (field == value) return
      field = value
      if (!value) drawChanges()
    }

  private val stopped = mutableSetOf<ImageView>()

  /** An animated picture asks for a frame at each of its own, so out of sight it stops at the first. */
  override fun onDescendantInvalidated(child: View, target: View) {
    if (still) return
    super.onDescendantInvalidated(child, target)
    if (shownHeight > 0 || target !is ImageView) return
    val picture = target.drawable
    if (picture is Animatable && picture.setVisible(false, false)) stopped += target
  }

  /**
   * Keeps screen readers, keyboard navigation and the motion of the on-screen keyboard out. The app
   * can still focus a child, because its request can reach the view before the prop that ends this.
   */
  var inert = false
    set(value) {
      if (field == value) return
      field = value
      importantForAccessibility =
        if (value) {
          IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        } else {
          IMPORTANT_FOR_ACCESSIBILITY_AUTO
        }
    }

  override fun addFocusables(views: ArrayList<View>, direction: Int, focusableMode: Int) {
    if (!inert) super.addFocusables(views, direction, focusableMode)
  }

  override fun onRequestFocusInDescendants(direction: Int, previouslyFocusedRect: Rect?) =
    !inert && super.onRequestFocusInDescendants(direction, previouslyFocusedRect)

  // Every frame of the keyboard's motion otherwise visits each view.
  @RequiresApi(Build.VERSION_CODES.R)
  override fun dispatchWindowInsetsAnimationProgress(
    insets: WindowInsets,
    running: List<WindowInsetsAnimation>
  ): WindowInsets =
    if (inert) insets else super.dispatchWindowInsetsAnimationProgress(insets, running)
}

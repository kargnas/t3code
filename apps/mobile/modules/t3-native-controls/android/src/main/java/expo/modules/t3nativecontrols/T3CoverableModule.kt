package expo.modules.t3nativecontrols

import android.content.Context
import android.graphics.Canvas
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class T3CoverableModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3Coverable")

    View(T3CoverableView::class) {
      Prop("covered") { view: T3CoverableView, covered: Boolean -> view.covered = covered }
    }
  }
}

/**
 * Leaves its children out of the frame while something opaque covers them. They stay attached and
 * laid out, so lists keep their place. Under a fully transparent view Android would still walk
 * every one of them on each frame.
 */
class T3CoverableView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var covered = false
    set(value) {
      if (field == value) return
      field = value
      invalidate()
    }

  override fun dispatchDraw(canvas: Canvas) {
    if (!covered) super.dispatchDraw(canvas)
  }
}

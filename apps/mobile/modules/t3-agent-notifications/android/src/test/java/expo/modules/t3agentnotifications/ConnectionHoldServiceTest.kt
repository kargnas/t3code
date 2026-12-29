package expo.modules.t3agentnotifications

import android.content.ComponentName
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 36], manifest = Config.NONE)
class ConnectionHoldServiceTest {
  /** Android's rule: stopping a service that still owes a startForeground() call ends the app. */
  private class AndroidContext(base: Context) : ContextWrapper(base) {
    private var owesForeground = false

    override fun startForegroundService(service: Intent): ComponentName? {
      owesForeground = true
      return super.startForegroundService(service)
    }

    override fun stopService(name: Intent): Boolean {
      check(!owesForeground) { "Context.startForegroundService() did not then call Service.startForeground()" }
      return super.stopService(name)
    }
  }

  @Test
  fun returningBeforeTheHoldRunsDoesNotEndTheApp() {
    val application = RuntimeEnvironment.getApplication()
    val context = AndroidContext(application)

    assertTrue(ConnectionHoldService.start(context, "Connected", "Stays connected", 600_000))
    ConnectionHoldService.stop(context)

    val hold = shadowOf(application).nextStartedService
    val service = Robolectric.buildService(ConnectionHoldService::class.java, hold).create().startCommand(0, 1)
    assertNotNull(shadowOf(service.get()).lastForegroundNotification)
  }
}

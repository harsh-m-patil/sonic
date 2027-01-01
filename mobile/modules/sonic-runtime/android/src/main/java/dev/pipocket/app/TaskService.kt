package dev.pipocket.app

import android.app.Service
import android.content.Intent
import android.os.IBinder

// Holds the process in the foreground while a task or browser sign-in is active.
// Swiping the app away destroys the activity, not this service or the runtime.
class TaskService : Service() {
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    startForeground(RuntimeHost.ONGOING_ID, RuntimeHost.ongoingNotification(this))
    if (!RuntimeHost.needsService) stopSelf(startId)
    return START_NOT_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null
}

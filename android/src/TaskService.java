package dev.pipocket.app;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;

public final class TaskService extends Service {
    @Override public int onStartCommand(Intent intent,int flags,int id) {
        Pocket pocket=(Pocket)getApplication();
        startForeground(1,pocket.signingIn() ?
            pocket.notification("Waiting for sign-in","Return to Sonic to finish or cancel.",true) :
            pocket.notification("Pi is running","Tap to view activity or steer the task.",true));
        if(!pocket.running() && !pocket.signingIn()) stopSelf(id);
        return START_NOT_STICKY;
    }
    @Override public IBinder onBind(Intent intent) {return null;}
}

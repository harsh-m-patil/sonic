package dev.pipocket.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

// Due alarms, and the events after which alarms must be set again. Starting the
// process already restores them; only a clock change needs new times.
public final class RoutineReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context,Intent intent) {
        Pocket pocket=(Pocket)context.getApplicationContext();
        String action=intent.getAction();
        if(Routines.DUE.equals(action) && intent.getData()!=null)
            pocket.routineDue(intent.getData().getSchemeSpecificPart(),false);
        else if(Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) pocket.replaced();
        else if(Intent.ACTION_TIMEZONE_CHANGED.equals(action) || Intent.ACTION_TIME_CHANGED.equals(action))
            pocket.routines.rearm(true);
    }
}

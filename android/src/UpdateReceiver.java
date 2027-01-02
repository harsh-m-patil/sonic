package dev.pipocket.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

// What Android says about an update Sonic asked it to install. Not exported.
public final class UpdateReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context,Intent intent) {
        ((Pocket)context.getApplicationContext()).updates.answered(intent);
    }
}

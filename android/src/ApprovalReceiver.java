package dev.pipocket.app;

import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.widget.Toast;

// Allow or Deny on an approval's notification. Not exported, so only Sonic's own notification can send it.
public final class ApprovalReceiver extends BroadcastReceiver {
    static final String ALLOW="dev.pipocket.app.ALLOW",DENY="dev.pipocket.app.DENY";

    @Override public void onReceive(Context context,Intent intent) {
        boolean allow=ALLOW.equals(intent.getAction());
        if(!allow && !DENY.equals(intent.getAction()) || intent.getData()==null) return;
        // Android 12 asks for the unlock itself. Older ones send this from the lock screen too.
        if(allow && context.getSystemService(KeyguardManager.class).isDeviceLocked()) {
            Toast.makeText(context,"Unlock your phone to allow this.",Toast.LENGTH_LONG).show();return;
        }
        ((Pocket)context.getApplicationContext()).answer(intent.getData().getSchemeSpecificPart(),intent.getStringExtra("request"),allow);
    }
}

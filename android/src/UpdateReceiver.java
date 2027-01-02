package dev.pipocket.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

// What Android's installer says about an update Sonic started. Not exported.
public final class UpdateReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context,Intent intent) {
        int status=intent.getIntExtra(PackageInstaller.EXTRA_STATUS,PackageInstaller.STATUS_FAILURE);
        Intent confirm=intent.getParcelableExtra(Intent.EXTRA_INTENT);
        ((Pocket)context.getApplicationContext()).updater.result(status,confirm);
    }
}

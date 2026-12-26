package dev.pipocket.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.widget.Toast;

/** Open HTTPS links in the system browser (provider login, Cursor sign-in, etc.). */
final class Browser {
    private Browser() {}
    static void open(Activity activity, String address) {
        Uri uri = Uri.parse(address);
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null) {
            Toast.makeText(activity, "Invalid link.", Toast.LENGTH_LONG).show();
            return;
        }
        try {
            activity.startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException | SecurityException e) {
            Toast.makeText(activity, "No browser available.", Toast.LENGTH_LONG).show();
        }
    }
}
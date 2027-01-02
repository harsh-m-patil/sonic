package dev.pipocket.app;

import android.app.PendingIntent;
import android.content.*;
import android.content.pm.PackageInstaller;
import android.net.*;
import android.os.Build;
import android.provider.Settings;
import org.json.*;
import java.io.*;
import java.nio.file.Files;

// Replaces Sonic with a newer release. Android only accepts one signed with the key of the installed
// copy. From Android 12 it can do so without asking, once Sonic may install apps.
final class Updater {
    private static final String SOURCE="https://github.com/harsh-m-patil/sonic/releases/download/";
    private final Pocket app;
    private final SharedPreferences store;
    private final UpdateFile files;
    // What the page shows. `stage` is "", "downloading" or "installing".
    private String stage="",sha="",error="";
    private int percent;
    private boolean asked; // Waiting for the user to let Sonic install apps.

    Updater(Pocket app) {
        this.app=app;
        store=app.getSharedPreferences("updates",Context.MODE_PRIVATE);
        files=new UpdateFile(app.getCacheDir().toPath().resolve("updates"));
    }
    synchronized String state() {
        try {
            return new JSONObject().put("kind","app_update").put("stage",stage).put("sha",sha).put("percent",percent).put("error",error)
                .put("ready",!sha.isEmpty() && files.ready(sha)).put("allowed",allowed()).toString();
        } catch(JSONException e) {return "{}";}
    }
    private boolean allowed() {return app.getPackageManager().canRequestPackageInstalls();}
    private synchronized void set(String stage,int percent,String error) {this.stage=stage;this.percent=percent;this.error=error;app.updateChanged();}
    private boolean metered() {return app.getSystemService(ConnectivityManager.class).isActiveNetworkMetered();}

    /** A quiet one wasn't asked for, so it waits for Wi-Fi and says nothing when it fails. */
    synchronized void download(String url,String wanted,long bytes,boolean quiet) {
        if(!stage.isEmpty() || !UpdateFile.valid(SOURCE,url,wanted,bytes)) return;
        sha=wanted;
        if(files.ready(wanted) || quiet && metered()) {set("",0,"");return;}
        set("downloading",0,"");
        new Thread(()->{
            String problem="";
            try {files.download(url,wanted,bytes,done->set("downloading",done,""));}
            catch(UpdateFile.Problem e) {problem=e.getMessage();}
            catch(IOException | RuntimeException e) {problem="The download stopped. Try again to go on where it was.";}
            set("",0,quiet?"":problem);
        },"Update download").start();
    }
    void install(MainActivity activity) {
        synchronized(this) {
            if(!stage.isEmpty() || sha.isEmpty() || !files.ready(sha)) return;
            if(app.running() || app.signingIn()) {set("",0,"Wait for your agents to finish. Updating closes Sonic.");return;}
            if(!allowed()) {
                asked=true;
                try {activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+app.getPackageName())));}
                catch(ActivityNotFoundException e) {asked=false;set("",0,"Allow Sonic to install apps in Android settings first.");}
                return;
            }
            set("installing",0,"");
        }
        new Thread(()->{
            try {commit();}
            catch(IOException | RuntimeException e) {failed("Android could not start the update.");}
        },"Update").start();
    }
    /** Back from Android's settings: go on if it was allowed there. */
    void resumed(MainActivity activity) {
        boolean go;
        synchronized(this) {go=asked && allowed();asked=false;}
        if(go) install(activity);
    }
    private void commit() throws IOException {
        File apk=files.path(sha).toFile();
        PackageInstaller installer=app.getPackageManager().getPackageInstaller();
        for(PackageInstaller.SessionInfo old:installer.getMySessions()) {
            try {installer.abandonSession(old.getSessionId());} catch(SecurityException ignored) { /* Already finished. */ }
        }
        PackageInstaller.SessionParams params=new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(app.getPackageName());params.setSize(apk.length());
        if(Build.VERSION.SDK_INT>=31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id=installer.createSession(params);
        try(PackageInstaller.Session session=installer.openSession(id)) {
            try(OutputStream out=session.openWrite("Sonic.apk",0,apk.length())) {
                Files.copy(apk.toPath(),out);session.fsync(out);
            }
            // Android fills in the result, so this one has to be mutable. It only reaches our own receiver.
            PendingIntent result=PendingIntent.getBroadcast(app,0,new Intent(app,UpdateReceiver.class),
                PendingIntent.FLAG_UPDATE_CURRENT|(Build.VERSION.SDK_INT>=31?PendingIntent.FLAG_MUTABLE:0));
            // Android ends Sonic once this goes through, so note it first.
            store.edit().putBoolean("updating",true).commit();
            session.commit(result.getIntentSender());
        } catch(IOException | RuntimeException e) {
            try {installer.abandonSession(id);} catch(SecurityException ignored) { /* It is gone already. */ }
            throw e;
        }
    }
    void result(int status,Intent confirm) {
        if(status==PackageInstaller.STATUS_PENDING_USER_ACTION && confirm!=null) {
            try {app.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));return;}
            catch(RuntimeException e) {failed("Android could not ask you to confirm the update.");return;}
        }
        if(status==PackageInstaller.STATUS_SUCCESS) return;
        failed(status==PackageInstaller.STATUS_FAILURE_ABORTED?"":
            status==PackageInstaller.STATUS_FAILURE_CONFLICT?"This copy of Sonic is signed with another key, so Android can’t update it with a release.":
            status==PackageInstaller.STATUS_FAILURE_STORAGE?"Not enough storage to install the update.":
            status==PackageInstaller.STATUS_FAILURE_BLOCKED?"Your phone blocked the update. Play Protect or the phone’s own security app may say why.":
            "Android did not accept the update.");
    }
    private void failed(String why) {store.edit().remove("updating").apply();set("",0,why);}
    /** Sonic was replaced, by this or by hand. True if the user should hear of it. */
    boolean replaced() {
        boolean own=store.getBoolean("updating",false);
        store.edit().remove("updating").apply();files.clear("");
        return own;
    }
}

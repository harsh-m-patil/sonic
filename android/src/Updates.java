package dev.pipocket.app;

import android.app.PendingIntent;
import android.content.*;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import org.json.*;
import java.io.*;
import java.net.*;

// Downloads a newer Sonic from its GitHub releases and hands it to Android, which only
// installs it over this one if the same key signed it. Main thread only, but for the copying.
final class Updates {
    private static final String RELEASES="https://github.com/harsh-m-patil/sonic/releases/download/";
    private final Pocket pocket;
    private final Handler main=new Handler(Looper.getMainLooper());
    private boolean working;
    Updates(Pocket pocket) {this.pocket=pocket;}

    private File folder() {return new File(pocket.getCacheDir(),"update");}
    private SharedPreferences state() {return pocket.getSharedPreferences("update",Context.MODE_PRIVATE);}

    // The tap on Update or Install. The page names a version, never an address.
    void start(String version) {
        if(working || !version.matches("\\d+\\.\\d+\\.\\d+")) return;
        if(!pocket.getPackageManager().canRequestPackageInstalls()) {
            tell("permission",null);
            pocket.open(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+pocket.getPackageName())));
            return;
        }
        File apk=new File(folder(),version+".apk");
        if(apk.exists()) {install(apk);return;}
        working=true;tell("downloading",0);
        new Thread(()->{
            String problem=download(version,apk);
            main.post(()->{
                working=false;
                if(problem!=null) tell("failed",problem);else install(apk);
            });
        },"Update download").start();
    }
    private String download(String version,File apk) {
        File part=new File(folder(),"part");
        try {
            folder().mkdirs();
            File[] old=folder().listFiles();
            if(old!=null) for(File file:old) file.delete();
            HttpURLConnection link=(HttpURLConnection)new URL(RELEASES+"v"+version+"/Sonic.apk").openConnection();
            link.setConnectTimeout(20_000);link.setReadTimeout(30_000);link.setRequestProperty("User-Agent","Sonic");
            try {
                if(link.getResponseCode()!=200) return "GitHub could not send the update ("+link.getResponseCode()+").";
                long size=link.getContentLengthLong(),done=0;
                int told=0;
                try(InputStream in=link.getInputStream();OutputStream out=new FileOutputStream(part)) {
                    byte[] buffer=new byte[65536];
                    for(int n;(n=in.read(buffer))>0;) {
                        out.write(buffer,0,n);done+=n;
                        int percent=size>0?(int)(done*100/size):0;
                        if(percent>told) {told=percent;main.post(()->tell("downloading",percent));}
                    }
                }
                if(size>0 && done!=size || !part.renameTo(apk)) return "The download did not finish. Try again.";
                return null;
            } finally {link.disconnect();}
        } catch(IOException e) {
            android.util.Log.w("Sonic","Update download",e);
            return "The download did not finish. Check your connection and free space.";
        }
    }
    // Installing closes Sonic, so it waits for the agents, and for Sonic to be on screen to ask.
    private boolean mayInstall() {
        boolean busy=pocket.running() || pocket.signingIn();
        if(busy || !pocket.visible()) tell("ready",busy?"Agents are still working. Install when they finish.":null);
        return !busy && pocket.visible();
    }
    private void install(File apk) {
        if(!mayInstall()) return;
        working=true;tell("installing",null);
        new Thread(()->{
            PackageInstaller installer=pocket.getPackageManager().getPackageInstaller();
            int id=-1;
            try {
                // One left behind by a confirmation that was never answered.
                for(PackageInstaller.SessionInfo left:installer.getMySessions())
                    try {installer.abandonSession(left.getSessionId());} catch(SecurityException e) {android.util.Log.w("Sonic","Old session",e);}
                PackageInstaller.SessionParams params=new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(pocket.getPackageName());
                // Android allows this once Sonic has installed itself. Otherwise it asks.
                if(Build.VERSION.SDK_INT>=31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
                id=installer.createSession(params);
                try(PackageInstaller.Session session=installer.openSession(id)) {
                    try(InputStream in=new FileInputStream(apk);OutputStream out=session.openWrite("Sonic.apk",0,apk.length())) {
                        byte[] buffer=new byte[65536];
                        for(int n;(n=in.read(buffer))>0;) out.write(buffer,0,n);
                        session.fsync(out);
                    }
                }
                int written=id;
                main.post(()->commit(installer,written));
            } catch(IOException | RuntimeException e) {
                android.util.Log.w("Sonic","Update install",e);
                if(id>=0) try {installer.abandonSession(id);} catch(SecurityException gone) {android.util.Log.w("Sonic","Old session",gone);}
                main.post(()->{working=false;tell("failed","Android could not read the update. Free some space and try again.");});
            }
        },"Update install").start();
    }
    private void commit(PackageInstaller installer,int id) {
        working=false;
        // A task may have started while the file was copied.
        if(!mayInstall()) {installer.abandonSession(id);return;}
        try(PackageInstaller.Session session=installer.openSession(id)) {
            // Android writes its answer into this intent, so it has to be mutable.
            PendingIntent answer=PendingIntent.getBroadcast(pocket,id,new Intent(pocket,UpdateReceiver.class),
                PendingIntent.FLAG_UPDATE_CURRENT|(Build.VERSION.SDK_INT>=31?PendingIntent.FLAG_MUTABLE:0));
            state().edit().putBoolean("installing",true).commit();
            session.commit(answer.getIntentSender());
        } catch(IOException | RuntimeException e) {
            android.util.Log.w("Sonic","Update commit",e);
            tell("failed","Android could not install the update.");
        }
    }
    // Android's answer. Success is not seen here: it ends this process first.
    void answered(Intent intent) {
        int status=intent.getIntExtra(PackageInstaller.EXTRA_STATUS,PackageInstaller.STATUS_FAILURE);
        if(status==PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm=intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if(confirm!=null) pocket.open(confirm);
            return;
        }
        if(status==PackageInstaller.STATUS_SUCCESS) return;
        state().edit().remove("installing").apply();
        android.util.Log.w("Sonic","Update refused: "+intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
        if(status==PackageInstaller.STATUS_FAILURE_ABORTED) tell("ready",null);
        else tell("failed","Android would not install this update. Get it from GitHub instead.");
    }
    // The new version is running. True if the update was started from inside Sonic.
    boolean replaced() {
        File[] old=folder().listFiles();
        if(old!=null) for(File file:old) file.delete();
        boolean ours=state().getBoolean("installing",false);
        state().edit().clear().apply();
        return ours;
    }
    private void tell(String step,Object detail) {
        try {
            JSONObject event=new JSONObject().put("kind","app_update").put("state",step);
            if(detail instanceof Integer) event.put("percent",detail);
            else if(detail!=null) event.put("reason",detail);
            pocket.tell(event.toString());
        } catch(JSONException e) {android.util.Log.e("Sonic","Update event",e);}
    }
}

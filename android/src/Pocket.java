package dev.pipocket.app;

import android.app.*;
import android.content.*;
import android.os.*;
import org.json.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.concurrent.*;

// Own the authenticated socket independently of the Activity. While a user-
// initiated run is in flight TaskService keeps this process in the foreground.
public final class Pocket extends Application {
    private static final String COMMAND="com.termux.RUN_COMMAND";
    private static final String TERMUX="/data/data/com.termux/files/";
    private final ExecutorService writes=Executors.newSingleThreadExecutor();
    private final Handler main=new Handler(Looper.getMainLooper());
    private volatile Link current;
    private MainActivity ui;
    private NotificationManager notifications;
    private String connected,thread;
    private boolean waiting,failed;
    boolean running;

    @Override public void onCreate() {
        super.onCreate();
        notifications=getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel("tasks","Agent activity",NotificationManager.IMPORTANCE_LOW));
        notifications.createNotificationChannel(new NotificationChannel("alerts","Results and approvals",NotificationManager.IMPORTANCE_DEFAULT));
    }
    Notification notification(String title,String message,boolean ongoing) {
        Intent intent=new Intent(this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return new Notification.Builder(this,ongoing?"tasks":"alerts")
            .setSmallIcon(R.drawable.notify).setColor(getColor(R.color.accent)).setContentTitle(title).setContentText(message)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setOngoing(ongoing).setAutoCancel(!ongoing)
            .setContentIntent(PendingIntent.getActivity(this,0,intent,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT)).build();
    }
    private void alert(String title,String message) {
        if(ui!=null && ui.visible) return;
        if(notifications.areNotificationsEnabled()) notifications.notify(2,notification(title,message,false));
    }
    void visible(boolean yes) {
        if(yes) notifications.cancel(2);
        else if(waiting) approvalAlert();
    }
    private void approvalAlert() {alert("Approval needed","Review a command before Pi continues.");}
    private void begin() {
        running=true;waiting=failed=false;
        try {startForegroundService(new Intent(this,TaskService.class));}
        catch(RuntimeException ignored) { /* Android can restrict service starts during backgrounding. */ }
    }
    private void end(boolean error,boolean stopped) {
        if(!running) return;
        running=waiting=false;
        stopService(new Intent(this,TaskService.class));
        notifications.cancel(2);
        if(!stopped) alert(error?"Task failed":"Task complete",error?"Open Sonic to review the error.":"Your reply is ready in Sonic.");
    }
    void connect(MainActivity activity) {
        ui=activity;
        if(current!=null && connected!=null) {
            try {
                JSONObject event=new JSONObject(connected);
                if(thread!=null) event.put("live",new JSONObject(thread));
                ui.emit(event.toString());
            } catch(JSONException e){offline("Could not restore connection.");}
        } else if(current==null) {
            current=new Link();new Thread(current,"Termux link").start();
        }
    }
    void detach(MainActivity activity) {
        if(ui!=activity) return;
        ui=null;
        if(!running) offline("");
    }
    void offline(String reason) {
        Link link=current;current=null;connected=thread=null;
        if(link!=null) link.close();
        end(true,reason.isEmpty());
        if(ui!=null) ui.emit("{\"kind\":\"offline\",\"error\":"+JSONObject.quote(reason)+"}");
    }
    private void receive(String line) {
        try {
            JSONObject e=new JSONObject(line);
            switch(e.optString("kind")) {
                case "connected": connected=line;break;
                case "ready": if(e.optBoolean("busy") && !running) begin();break;
                case "approval": waiting=true;approvalAlert();break;
                case "answer": if(running && !e.optBoolean("history")) failed=!e.optString("error").isEmpty();break;
                case "closed": end(true,false);break;
                case "error": if("prompt".equals(e.optString("command"))) end(true,false);break;
                case "idle": end(failed,e.optBoolean("aborted"));break;
            }
        } catch(JSONException e){offline("Invalid bridge response.");return;}
        if(ui!=null) ui.emit(line);
        else if(!running) offline("");
    }
    void send(String line) {
        Link link=current;
        if(link==null || line.indexOf('\n')>=0 || line.indexOf('\r')>=0) return;
        try {
            JSONObject request=new JSONObject(line);
            switch(request.getString("type")) {
                case "open": thread=line;break;
                case "prompt": begin();break;
                case "decision": case "abort": waiting=false;notifications.cancel(2);break;
            }
        } catch(JSONException e){return;}
        writes.execute(()->{
            if(link!=current || link.writer==null) return;
            try {link.writer.write(line+"\n");link.writer.flush();}
            catch(IOException e){link.fail("Connection lost. Reconnect to Termux.");}
        });
    }

    // One ephemeral loopback listener, closed immediately on mutual authentication.
    private final class Link implements Runnable {
        volatile ServerSocket listener;
        volatile Socket socket;
        volatile BufferedWriter writer;
        String secret() {
            byte[] bytes=new byte[32];new SecureRandom().nextBytes(bytes);
            StringBuilder out=new StringBuilder();
            for(byte b:bytes) out.append(Integer.toHexString((b&255)+256).substring(1));
            return out.toString();
        }
        void close() {
            try {if(listener!=null) listener.close();} catch(IOException ignored){}
            try {if(socket!=null) socket.close();} catch(IOException ignored){}
        }
        void fail(String msg) {main.post(()->{if(current==this) offline(msg);});}
        void launch(int port,String program,String keys) {
            if(current!=this) return;
            Intent job=new Intent(COMMAND).setClassName("com.termux","com.termux.app.RunCommandService")
                .putExtra(COMMAND+"_PATH",TERMUX+"usr/bin/node")
                .putExtra(COMMAND+"_ARGUMENTS",new String[]{"-e",program,Integer.toString(port)})
                .putExtra(COMMAND+"_WORKDIR",TERMUX+"home")
                .putExtra(COMMAND+"_BACKGROUND",true)
                .putExtra(COMMAND+"_STDIN",keys+"\n")
                .putExtra(COMMAND+"_COMMAND_LABEL",getString(R.string.app_name));
            try {if(startService(job)==null) fail("Termux command service not found.");}
            catch(RuntimeException e){fail("Could not start Termux: "+e.getMessage());}
        }
        String program() throws IOException {
            ByteArrayOutputStream out=new ByteArrayOutputStream();
            byte[] bytes=new byte[4096];
            for(String asset:new String[]{"bridge.cjs","durable.cjs"}) {
                try(InputStream in=getAssets().open(asset)) {
                    int size;
                    while((size=in.read(bytes))!=-1) out.write(bytes,0,size);
                    out.write('\n');
                }
            }
            return out.toString("UTF-8");
        }
        @Override public void run() {
            try {
                String hello=secret(),reply=secret(),script=program();
                listener=new ServerSocket(0,4,InetAddress.getByName("127.0.0.1"));
                int port=listener.getLocalPort();
                main.post(()->launch(port,script,hello+" "+reply));
                long end=SystemClock.elapsedRealtime()+15000;
                while(current==this) {
                    int left=(int)(end-SystemClock.elapsedRealtime());
                    if(left<=0) throw new SocketTimeoutException();
                    listener.setSoTimeout(left);
                    socket=listener.accept();socket.setSoTimeout(1500);
                    InputStream in=socket.getInputStream();byte[] proof=new byte[65];
                    try {new DataInputStream(in).readFully(proof);}
                    catch(IOException e) {socket.close();continue;}
                    if(!(hello+"\n").equals(new String(proof,StandardCharsets.US_ASCII))) {socket.close();continue;}
                    listener.close();socket.setSoTimeout(0);socket.setTcpNoDelay(true);
                    writer=new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(),StandardCharsets.UTF_8));
                    writer.write(reply+"\n");writer.flush();
                    BufferedReader reader=new BufferedReader(new InputStreamReader(in,StandardCharsets.UTF_8));
                    String line;
                    while(current==this && (line=reader.readLine())!=null) {
                        String record=line;
                        main.post(()->{if(current==this) receive(record);});
                    }
                    fail("Termux disconnected. Reconnect to resume.");return;
                }
            } catch(SocketTimeoutException e){fail("No reply from Termux. Check the setup command, then reopen Termux and retry.");}
            catch(IOException e){fail("Termux connection: "+e.getMessage());}
            finally {close();}
        }
    }
}

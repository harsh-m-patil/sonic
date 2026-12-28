package dev.pipocket.app;

import android.app.*;
import android.content.*;
import android.os.*;
import org.json.*;
import java.io.*;
import java.lang.Process;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.concurrent.*;
import java.util.zip.GZIPOutputStream;
import android.util.Base64;

// Own the authenticated socket independently of the Activity. While a user-
// initiated run is in flight TaskService keeps this process in the foreground.
public final class Pocket extends Application {
    private static final String COMMAND="com.termux.RUN_COMMAND";
    private static final String TERMUX="/data/data/com.termux/files/";
    private final ExecutorService writes=Executors.newSingleThreadExecutor();
    private final Handler main=new Handler(Looper.getMainLooper());
    private volatile Link current;
    volatile Path runtime;
    private MainActivity ui;
    private NotificationManager notifications;
    private String connected,thread;
    // Main thread only. Presence keeps the service alive; true means the
    // session is waiting for approval. Reattach even when viewing an idle chat.
    private final HashMap<String,Boolean> runs=new HashMap<>();
    // Deliver outcomes missed while the WebView was detached on its next connection.
    private final HashMap<String,String> results=new HashMap<>();
    private final HashMap<String,JSONObject> newThreads=new HashMap<>();
    boolean running() {return !runs.isEmpty();}
    private boolean signingIn;
    boolean signingIn() {return signingIn;}
    // Keep Pi's callback listener or device poller alive while a browser is foregrounded.
    void signingIn(boolean active) {
        if(signingIn==active) return;
        signingIn=active;
        if(active) startTaskService();
        else if(!running()) stopService(new Intent(this,TaskService.class));
    }
    boolean embedded() {return true;}
    // Bundled tools are the default runtime; Termux is opt-in under Settings.
    // MainActivity.getPreferences() stores under its local class name, not the package-qualified one.
    boolean bundledRuntime() {
        if(!embedded()) return false;
        return !"termux".equals(getSharedPreferences("MainActivity",MODE_PRIVATE).getString("runtime","bundled"));
    }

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
    private void alert(int id,String title,String message) {
        if(ui!=null && ui.visible) return;
        if(notifications.areNotificationsEnabled()) notifications.notify(id,notification(title,message,false));
    }
    void visible(boolean yes) {
        if(yes) {notifications.cancel(2);notifications.cancel(3);}
        else if(runs.containsValue(true)) approvalAlert();
    }
    private void approvalAlert() {alert(3,"Approval needed","Open Workspaces to review pending commands.");}
    private void begin(String session) {
        boolean first=!running();
        runs.putIfAbsent(session,false);
        if(first) startTaskService();
    }
    private void startTaskService() {
        try {startForegroundService(new Intent(this,TaskService.class));}
        catch(RuntimeException ignored) { /* Android can restrict service starts during backgrounding. */ }
    }
    private void end(String session,boolean error,boolean stopped) {
        if(runs.remove(session)==null) return;
        if(!running() && !signingIn) stopService(new Intent(this,TaskService.class));
        if(!runs.containsValue(true)) notifications.cancel(3);
        if(!stopped) {
            if(ui==null) results.put(session,error?"Failed":"Finished");
            alert(2,error?"Task failed":"Task complete",error?"Open Sonic to review the error.":"Your reply is ready in Sonic.");
        }
    }
    private void attachInbox(JSONObject event) throws JSONException {
        event.put("runs",new JSONObject(runs));
        event.put("results",new JSONObject(results));results.clear();
        event.put("subagents",new JSONArray(newThreads.values()));newThreads.clear();
    }
    void connect(MainActivity activity) {
        ui=activity;
        if(current!=null && connected!=null) {
            try {
                JSONObject event=new JSONObject(connected);
                if(thread!=null) event.put("live",new JSONObject(thread));
                attachInbox(event);
                ui.emit(event.toString());
            } catch(JSONException e){offline("Could not restore connection.");}
        } else if(current==null) {
            current=new Link();new Thread(current,"Sonic link").start();
        }
    }
    void detach(MainActivity activity) {
        if(ui!=activity) return;
        ui=null;
        if(!running()) offline("");
    }
    void offline(String reason) {
        Link link=current;current=null;connected=thread=null;
        if(link!=null) link.close();
        if(running()) {
            runs.clear();stopService(new Intent(this,TaskService.class));notifications.cancel(3);
            if(!reason.isEmpty()) alert(2,"Connection lost",reason);
        }
        if(ui!=null) {
            ui.providers.close();
            ui.emit("{\"kind\":\"offline\",\"error\":"+JSONObject.quote(reason)+"}");
        }
    }
    private void receive(String line) {
        try {
            JSONObject e=new JSONObject(line);
            String session=e.optString("session");
            switch(e.optString("kind")) {
                case "connected":
                    connected=line;
                    if(ui!=null) {attachInbox(e);line=e.toString();}
                    break;
                case "subagent":
                    JSONObject child=e.getJSONObject("thread");
                    String id=child.getString("session");
                    if(ui==null) newThreads.put(id,child);
                    if(e.optBoolean("busy")) begin(id);
                    break;
                case "ready": if(e.optBoolean("busy")) begin(session);break;
                case "approval": runs.replace(session,true);approvalAlert();break;
                case "closed": end(session,true,false);break;
                case "error": if("prompt".equals(e.optString("command"))) end(session,true,false);break;
                case "idle": end(session,e.optBoolean("failed"),e.optBoolean("aborted"));break;
            }
        } catch(JSONException e){offline("Invalid bridge response.");return;}
        if(ui!=null) ui.emit(line);
        else if(!running()) offline("");
    }
    boolean termuxSession(String command) {
        Intent job=new Intent(COMMAND).setClassName("com.termux","com.termux.app.RunCommandService")
            .putExtra(COMMAND+"_PATH",TERMUX+"usr/bin/bash")
            .putExtra(COMMAND+"_ARGUMENTS",new String[]{"-lc",command})
            .putExtra(COMMAND+"_WORKDIR",TERMUX+"home")
            .putExtra(COMMAND+"_BACKGROUND",false)
            .putExtra(COMMAND+"_SESSION_ACTION","0");
        try {return startService(job)!=null;}
        catch(RuntimeException e) {return false;}
    }
    // Login responses are never routed through the WebView or task socket.
    boolean providerRequest(JSONObject request) {
        Link link=current;
        if(!bundledRuntime() || link==null || connected==null || link.child==null) return false;
        writes.execute(()->{
            if(link!=current) return;
            try {
                if("login".equals(request.optString("action")) && "openai".equals(request.optString("provider")))
                    request.put("deviceId",ProviderKeys.deviceId(this));
                link.control(request);
            } catch(IOException | JSONException e) {link.fail("Provider connection lost. Please reconnect.");}
        });
        return true;
    }
    void send(String line) {
        Link link=current;
        if(link==null || line.indexOf('\n')>=0 || line.indexOf('\r')>=0) return;
        try {
            JSONObject request=new JSONObject(line);
            switch(request.getString("type")) {
                case "open": thread=line;break;
                case "prompt": begin(request.getString("session"));break;
                case "decision": case "abort":
                    runs.replace(request.getString("session"),false);
                    if(!runs.containsValue(true)) notifications.cancel(3);
                    break;
            }
        } catch(JSONException e){return;}
        writes.execute(()->{
            if(link!=current || link.writer==null) return;
            try {link.writer.write(line+"\n");link.writer.flush();}
            catch(IOException e){link.fail(bundledRuntime()?"Sonic stopped. Try again to resume.":"Connection lost. Reconnect to Termux.");}
        });
    }

    // One ephemeral loopback listener, closed immediately on mutual authentication.
    private final class Link implements Runnable {
        volatile ServerSocket listener;
        volatile Socket socket;
        volatile BufferedWriter writer;
        volatile Process child;
        String secret() {
            byte[] bytes=new byte[32];new SecureRandom().nextBytes(bytes);
            StringBuilder out=new StringBuilder();
            for(byte b:bytes) out.append(Integer.toHexString((b&255)+256).substring(1));
            return out.toString();
        }
        void close() {
            try {if(listener!=null) listener.close();} catch(IOException ignored){}
            try {if(socket!=null) socket.close();} catch(IOException ignored){}
            Process local=child;
            // Give the bridge time to close its SQLite writers on socket EOF.
            if(local!=null && local.isAlive()) main.postDelayed(()->{
                if(local.isAlive()) local.destroyForcibly();
            },3000);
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
        void launchEmbedded(int port,String script,String proof) throws IOException {
            try(InputStream version=getAssets().open("runtime.id");InputStream zip=getAssets().open("runtime.zip")) {
                byte[] id=new byte[64];new DataInputStream(version).readFully(id);
                runtime=EmbeddedRuntime.install(getCodeCacheDir(),new File(getApplicationInfo().nativeLibraryDir),
                    new String(id,StandardCharsets.US_ASCII),zip);
            }
            if(current!=this) return;
            String login=ProviderKeys.payload(Pocket.this);
            File sink=new File("/dev/null");
            child=EmbeddedRuntime.process(runtime,new File(getFilesDir(),"home"),new File(getCacheDir(),"tmp"),script,port)
                .redirectError(sink).start();
            if(current!=this) {child.destroyForcibly();return;}
            OutputStream in=child.getOutputStream();
            in.write((proof+" "+login+"\n").getBytes(StandardCharsets.US_ASCII));in.flush();
            new Thread(this::providerEvents,"Provider events").start();
            new Thread(()->{
                try {
                    int status=child.waitFor();
                    if(current==this) fail("The local runtime exited ("+status+"). Try again to resume.");
                } catch(InterruptedException e) {Thread.currentThread().interrupt();}
            },"Sonic runtime").start();
        }
        synchronized void control(JSONObject message) throws IOException {
            OutputStream stream=child.getOutputStream();
            stream.write((message.toString()+"\n").getBytes(StandardCharsets.UTF_8));stream.flush();
        }
        void providerEvents() {
            try(BufferedReader reader=new BufferedReader(new InputStreamReader(child.getInputStream(),StandardCharsets.UTF_8))) {
                String line;
                while((line=reader.readLine())!=null && current==this) {
                    if(!line.startsWith("{\"action\":")) continue;
                    JSONObject event=new JSONObject(line);
                    if("store".equals(event.getString("action"))) {
                        boolean ok=ProviderKeys.save(Pocket.this,event.getString("payload"));
                        control(new JSONObject().put("action","saved").put("id",event.getString("id")).put("ok",ok));
                    } else main.post(()->{if(current==this && ui!=null) ui.providers.receive(event);});
                }
            } catch(IOException | JSONException e) {fail("Provider connection lost. Please reconnect.");}
        }
        String program() throws IOException {
            ByteArrayOutputStream out=new ByteArrayOutputStream();
            byte[] bytes=new byte[4096];
            for(String asset:new String[]{"runtime-prelude.cjs","sonic-path.cjs","cursor-sdk.cjs","cursor-auth.cjs","opencode-sdk.cjs","opencode-runtime.cjs","claude-sdk.cjs","antigravity-runtime.cjs","harness.cjs","subagent.cjs","fuzzy.js","composer.cjs","cursor.cjs","opencode.cjs","claude.cjs","antigravity.cjs","durable.cjs","providers.cjs","bridge.cjs"}) {
                try(InputStream in=getAssets().open(asset)) {
                    int size;
                    while((size=in.read(bytes))!=-1) out.write(bytes,0,size);
                    out.write('\n');
                }
            }
            // The whole program is one process argument, limited to 128 KiB, so send it gzipped.
            ByteArrayOutputStream packed=new ByteArrayOutputStream();
            try(GZIPOutputStream gzip=new GZIPOutputStream(packed)) {out.writeTo(gzip);}
            return "eval(require('node:zlib').gunzipSync(Buffer.from('"+
                Base64.encodeToString(packed.toByteArray(),Base64.NO_WRAP)+"','base64')).toString())";
        }
        @Override public void run() {
            try {
                String hello=secret(),reply=secret(),script=program();
                listener=new ServerSocket(0,4,InetAddress.getByName("127.0.0.1"));
                int port=listener.getLocalPort();
                if(bundledRuntime()) launchEmbedded(port,script,hello+" "+reply);
                else main.post(()->launch(port,script,hello+" "+reply));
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
                    fail(bundledRuntime()?"Sonic stopped. Try again to resume.":"Termux disconnected. Reconnect to resume.");return;
                }
            } catch(SocketTimeoutException e){fail(bundledRuntime()?"Sonic took too long to start. Try again.":"No reply from Termux. Check the setup command, then reopen Termux and retry.");}
            catch(IOException | RuntimeException e){fail((bundledRuntime()?"Sonic runtime: ":"Termux connection: ")+e.getMessage());}
            finally {close();}
        }
    }
}

package dev.pipocket.app;

import java.util.Date;
import java.text.DateFormat;
import android.app.*;
import android.content.*;
import android.os.*;
import android.widget.Toast;
import org.json.*;
import java.io.*;
import java.lang.Process;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.UUID;
import java.util.concurrent.*;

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
    private PowerManager.WakeLock wakeLock;
    private File log;
    // Waits before restarting a runtime that stopped. After the last, the user decides.
    private static final int[] RETRY_SECONDS={4,15,60};
    private int retries;
    private long connectedAt;
    private final Runnable retry=this::restart;
    private String connected,thread;
    // Main thread only. Presence keeps the service alive; true means the
    // session is waiting for approval. Reattach even when viewing an idle chat.
    private final HashMap<String,Boolean> runs=new HashMap<>();
    // Deliver outcomes missed while the WebView was detached on its next connection.
    private final HashMap<String,String> results=new HashMap<>();
    private final HashMap<String,JSONObject> newThreads=new HashMap<>();
    private final HashMap<String,JSONObject> asks=new HashMap<>(); // Session -> the approval it waits for.
    boolean running() {return !runs.isEmpty();}
    java.util.Map<String,Boolean> runs() {return runs;}
    Routines routines;
    Widgets widgets; // On the home screen.
    Updates updates;
    void tell(String line) {if(ui!=null) ui.emit(line);}
    // One of Android's own screens, which may only be opened while Sonic is on screen.
    void open(Intent intent) {
        if(ui==null || !ui.visible) return;
        try {ui.startActivity(intent);}
        catch(ActivityNotFoundException | SecurityException e) {Toast.makeText(this,"Android could not open that screen.",Toast.LENGTH_LONG).show();}
    }
    void updated() {
        if(updates.replaced() && notifications.areNotificationsEnabled())
            notifications.notify(5,notification("Sonic updated","Tap to open it again.",false));
    }
    private final HashMap<String,String> routineRuns=new HashMap<>(); // Session -> routine.
    private final ArrayList<String> due=new ArrayList<>(); // Waiting for the runtime.
    private boolean signingIn;
    boolean signingIn() {return signingIn;}
    // Keep Pi's callback listener or device poller alive while a browser is foregrounded.
    void signingIn(boolean active) {
        if(signingIn==active) return;
        signingIn=active;
        if(active) startTaskService();
        else if(!running()) stopService(new Intent(this,TaskService.class));
    }
    boolean keepAwake() {return getSharedPreferences("MainActivity",MODE_PRIVATE).getBoolean("keepAwake",true);}
    void keepAwake(boolean on) {
        getSharedPreferences("MainActivity",MODE_PRIVATE).edit().putBoolean("keepAwake",on).apply();
        updateWakeLock();
    }
    // Held only while a task is working, not while every task waits for the user.
    private void updateWakeLock() {
        // Nobody is there to wake a scheduled run, so it always holds the lock.
        boolean wanted=runs.containsValue(false) && (keepAwake() || !routineRuns.isEmpty());
        if(wanted && !wakeLock.isHeld()) wakeLock.acquire();
        else if(!wanted && wakeLock.isHeld()) wakeLock.release();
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
        log=new File(getFilesDir(),"diagnostics.log");
        Thread.UncaughtExceptionHandler crash=Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((failed,error)->{
            Diagnosis.add(log,"app crashed "+error.getClass().getName());
            StackTraceElement[] stack=error.getStackTrace();
            for(int i=0;i<stack.length && i<12;i++) Diagnosis.add(log,"at "+stack[i].getClassName()+"."+stack[i].getMethodName()+":"+stack[i].getLineNumber());
            if(crash!=null) crash.uncaughtException(failed,error);
        });
        wakeLock=getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"sonic:task");
        wakeLock.setReferenceCounted(false);
        notifications=getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel("tasks","Agent activity",NotificationManager.IMPORTANCE_LOW));
        notifications.createNotificationChannel(new NotificationChannel("alerts","Results and approvals",NotificationManager.IMPORTANCE_DEFAULT));
        routines=new Routines(this);
        widgets=new Widgets(this);
        updates=new Updates(this);
        routines.interrupted();
        routines.rearm(false);
        widgets.draw(); // They may still show a task from before Android ended Sonic.
    }
    @Override public void onConfigurationChanged(android.content.res.Configuration config) {
        super.onConfigurationChanged(config);
        widgets.draw();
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
        if(yes) {
            notifications.cancel(2);notifications.cancel(4);notifications.cancel(5);widgets.seen();
            for(String session:asks.keySet()) notifications.cancel(session,3);
            // Try again here if Android refused while Sonic was in the background.
            if(running() || signingIn) startTaskService();
        }
        else for(String session:asks.keySet()) approvalAlert(session);
    }
    // Each waiting thread has its own, which can answer it.
    private void approvalAlert(String session) {
        JSONObject ask=asks.get(session);
        if(ask==null || visible() || !notifications.areNotificationsEnabled()) return;
        String title=ask.optString("title"),body=ask.optString("body").trim(),text=title.isEmpty()?body:body.isEmpty()?title:title+"\n"+body;
        boolean whole=WidgetState.readable(text);
        String shown=whole?text:(text.length()>300?text.substring(0,300)+"…":text)+"\nOpen Sonic to read it before you allow it.";
        Notification.Builder note=new Notification.Builder(this,"alerts")
            .setSmallIcon(R.drawable.notify).setColor(getColor(R.color.accent)).setContentTitle("Approval needed: "+widgets.title(session))
            .setContentText(text.replaceAll("\\s+"," ")).setStyle(new Notification.BigTextStyle().bigText(shown))
            .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true).setOnlyAlertOnce(true)
            .setContentIntent(widgets.tap(session.hashCode()|0x40000000,"open",session));
        if(whole) note.addAction(answerAction(ApprovalReceiver.ALLOW,"Allow once",session,ask));
        note.addAction(answerAction(ApprovalReceiver.DENY,"Deny",session,ask));
        notifications.notify(session,3,note.build());
    }
    private Notification.Action answerAction(String action,String label,String session,JSONObject ask) {
        Intent intent=new Intent(this,ApprovalReceiver.class).setAction(action)
            .setData(android.net.Uri.fromParts("approval",session,null)).putExtra("request",ask.optString("id"));
        Notification.Action.Builder button=new Notification.Action.Builder(null,label,
            PendingIntent.getBroadcast(this,0,intent,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT));
        if(Build.VERSION.SDK_INT>=31) button.setAuthenticationRequired(action.equals(ApprovalReceiver.ALLOW));
        return button.build();
    }
    private void settled(String session) {
        if(asks.remove(session)!=null) notifications.cancel(session,3);
    }
    // From the notification. It can outlive the request, or Sonic's process.
    void answer(String session,String request,boolean allow) {
        JSONObject ask=asks.get(session);
        if(ask==null || connected==null || !ask.optString("id").equals(request)) {
            notifications.cancel(session,3);
            Toast.makeText(this,"Sonic is no longer waiting for this.",Toast.LENGTH_LONG).show();return;
        }
        try {
            String value=allow?"Allow once":"Deny";
            JSONObject answer=new JSONObject().put("session",session).put("value",value);
            send(new JSONObject(answer.toString()).put("type","decision").put("request",ask.get("id")).toString());
            if(ui!=null) ui.emit(answer.put("kind","answered").put("id",ask.get("id")).toString());
        } catch(JSONException ignored) { /* Names and values are never null. */ }
    }
    private void begin(String session) {
        boolean first=!running();
        runs.putIfAbsent(session,false);
        widgets.begin(session);
        updateWakeLock();
        if(first) startTaskService();
    }
    private void startTaskService() {
        try {startForegroundService(new Intent(this,TaskService.class));}
        catch(RuntimeException e) {taskServiceBlocked(e);}
    }
    // Without the service Android may stop a task once Sonic leaves the screen.
    void taskServiceBlocked(RuntimeException e) {
        Diagnosis.add(log,"foreground service refused "+e.getClass().getName());
        String message="Android blocked background work. Keep Sonic open until the task finishes.";
        if(ui!=null && ui.visible) Toast.makeText(this,message,Toast.LENGTH_LONG).show();
        else alert(4,"Task may stop",message);
    }
    // Runs a routine in a new thread, starting the runtime if nothing else has.
    void routineDue(String id,boolean manual) {
        JSONObject r=routines.find(id);
        if(r==null) return;
        if(!manual) {
            long at=r.optLong("nextAt");
            if(r.optBoolean("paused") || at==0 || at>System.currentTimeMillis()+1000) return;
            routines.advance(r);
        }
        String skip=routines.running(r)?"The previous run was still going.":
            !manual && routines.startedToday(r)>=r.optInt("maxPerDay")?"Daily run limit reached.":
            !r.optString("runtime").equals(bundledRuntime()?"bundled":"termux")?"Made for the other runtime. Switch in Settings, or edit it.":"";
        if(!skip.isEmpty()) {
            routines.record(r,"","skipped",skip);routinesChanged();
            if(!manual) routineAlert(r,"Routine skipped",skip);
            return;
        }
        String session=UUID.randomUUID().toString(),request;
        try {
            request=new JSONObject().put("type","routine").put("session",session).put("cwd",r.getString("cwd"))
                .put("harness",r.getString("harness")).put("model",r.optJSONObject("model")).put("level",r.optString("level"))
                .put("approvals",r.getString("approvals")).put("unattended",r.getString("unattended"))
                .put("message",r.getString("prompt")).toString();
        } catch(JSONException e) {return;}
        routines.record(r,session,"running","");
        routineRuns.put(session,id);
        try {widgets.name(session,new JSONObject().put("title",r.optString("name")).put("harness",r.optString("harness"))
            .put("project",new File(r.optString("cwd")).getName()).put("time",System.currentTimeMillis()));}
        catch(JSONException ignored) { /* Names and values are never null. */ }
        routinesChanged();
        begin(session);
        if(current==null) {main.removeCallbacks(retry);retries=0;start();}
        if(connected!=null) send(request);
        else due.add(request);
    }
    // routine_list and routine_save. An agent never turns a routine on: the user does, here.
    private JSONObject agentRoutine(JSONObject request) throws JSONException {
        JSONObject out=new JSONObject().put("type","html_previewed").put("id",request.getString("id"));
        if(request.optString("kind").equals("routine_list")) return out.put("text",routines.describe(""));
        JSONObject saved=routines.propose(request.getJSONObject("routine"),request.getJSONObject("defaults"),bundledRuntime()?"bundled":"termux");
        if(saved.has("error")) return out.put("error",saved.getString("error"));
        String id=saved.getString("id"),state="Saved.";
        routinesChanged();
        if(saved.getBoolean("review")) {
            JSONObject r=routines.find(id);
            if(visible()) {
                state="Saved paused. Sonic is asking the user to turn it on.";
                reviewRoutine(r);
            } else {
                state="Saved paused. It won’t run until the user resumes it under Routines in Sonic.";
                routineAlert(r,"Routine to review","It’s paused until you resume it.");
            }
        }
        return out.put("text",state+"\n"+routines.describe(id));
    }
    private void reviewRoutine(JSONObject r) {
        String id=r.optString("id"),shown=Routines.reviewed(r),spec=r.optString("spec");
        String when=r.optString("type").equals("cron")?"Cron "+spec:r.optString("type").equals("interval")?"Every "+spec+" minutes":
            "Once, "+DateFormat.getDateTimeInstance(DateFormat.MEDIUM,DateFormat.SHORT).format(new Date(Long.parseLong(spec)));
        String may=r.optString("approvals").equals("ask")?"only read without asking":r.optString("approvals").equals("edits")?"edit files without asking":
            r.optString("approvals").equals("auto")?"decide what needs asking":"do anything without asking";
        new AlertDialog.Builder(ui).setTitle("Turn on “"+r.optString("name")+"”?")
            .setMessage(when+"\n"+r.optString("harness")+" in "+r.optString("cwd")+"\nIt may "+may+".\n\n"+r.optString("prompt"))
            .setNegativeButton("Keep paused",null)
            .setPositiveButton("Turn on",(dialog,which)->{
                JSONObject now=routines.find(id);
                // Changed since it was read.
                String problem=now==null || !Routines.reviewed(now).equals(shown)?"This routine changed. Check it under Routines.":routines.pause(id,false);
                if(!problem.isEmpty()) Toast.makeText(this,problem,Toast.LENGTH_LONG).show();
                routinesChanged();
            }).show();
    }
    boolean visible() {return ui!=null && ui.visible;}
    void customWidgetsChanged() {if(ui!=null) ui.emit("{\"kind\":\"custom_widgets\"}");}
    void routinesChanged() {widgets.draw();if(ui!=null) ui.emit("{\"kind\":\"routines\"}");}
    private void routineAlert(JSONObject r,String title,String message) {
        if(ui!=null && ui.visible || !notifications.areNotificationsEnabled()) return;
        notifications.notify(r.optString("id"),5,notification(title+": "+r.optString("name"),message,false));
    }
    private void finishRoutine(String id,String session,boolean error,boolean stopped,String note) {
        JSONObject r=routines.finish(id,session,stopped?"stopped":error?"failed":"done",note);
        if(r==null) return;
        routinesChanged();
        if(stopped) return;
        boolean paused=error && r.optBoolean("paused") && r.optInt("failures")>=Schedule.MAX_FAILURES;
        routineAlert(r,error?"Routine failed":"Routine finished",paused?"Paused after repeated failures.":
            error?"Open Sonic to review the error.":"Its reply is ready in Sonic.");
    }
    private void end(String session,boolean error,boolean stopped) {end(session,error,stopped,"");}
    private void end(String session,boolean error,boolean stopped,String note) {
        settled(session);
        if(runs.remove(session)==null) return;
        widgets.end(session,error,stopped,ui!=null && ui.visible);
        String routine=routineRuns.remove(session);
        if(routine!=null) finishRoutine(routine,session,error,stopped,note);
        updateWakeLock();
        if(!running() && !signingIn) stopService(new Intent(this,TaskService.class));
        if(!stopped) {
            if(ui==null) results.put(session,error?"Failed":"Finished");
            if(routine==null) alert(2,error?"Task failed":"Task complete",error?"Open Sonic to review the error.":"Your reply is ready in Sonic.");
        }
    }
    private void attachInbox(JSONObject event) throws JSONException {
        event.put("runs",new JSONObject(runs));
        event.put("results",new JSONObject(results));results.clear();
        event.put("subagents",new JSONArray(newThreads.values()));newThreads.clear();
    }
    void connect(MainActivity activity) {
        ui=activity;
        if(current==null) {main.removeCallbacks(retry);retries=0;}
        if(current!=null && connected!=null) {
            try {
                JSONObject event=new JSONObject(connected);
                if(thread!=null) event.put("live",new JSONObject(thread));
                attachInbox(event);
                ui.emit(event.toString());
            } catch(JSONException e){offline("Could not restore connection.");}
        } else if(current==null) start();
    }
    private void start() {
        Diagnosis.add(log,"starting "+(bundledRuntime()?"bundled":"termux")+" runtime");
        current=new Link();new Thread(current,"Sonic link").start();
    }
    private void restart() {
        if(ui==null || current!=null) return;
        ui.emit("{\"kind\":\"connecting\"}");
        start();
    }
    // The runtime failed by itself. Restart one that had been working.
    private void lost(String reason) {
        Diagnosis.add(log,"lost: "+Diagnosis.reason(reason));
        boolean worked=connected!=null || retries>0;
        // A runtime that crashes right after connecting must not restart forever.
        if(connected!=null && SystemClock.elapsedRealtime()-connectedAt>60000) retries=0;
        int wait=ui!=null && worked && retries<RETRY_SECONDS.length?RETRY_SECONDS[retries++]:0;
        close(reason,wait);
        if(wait>0) main.postDelayed(retry,wait*1000L);
    }
    void detach(MainActivity activity) {
        if(ui!=activity) return;
        ui=null;
        if(!running()) offline("");
    }
    void offline(String reason) {
        main.removeCallbacks(retry);retries=0;
        close(reason,0);
    }
    private void close(String reason,int retrySeconds) {
        Link link=current;current=null;connected=thread=null;
        if(link!=null) link.close();
        due.clear();
        for(String session:new ArrayList<>(routineRuns.keySet()))
            finishRoutine(routineRuns.remove(session),session,true,reason.isEmpty(),reason);
        if(running()) {
            runs.clear();widgets.lost();updateWakeLock();stopService(new Intent(this,TaskService.class));
            for(String session:new ArrayList<>(asks.keySet())) settled(session);
            if(!reason.isEmpty()) alert(2,"Connection lost",reason);
        }
        if(ui!=null) {
            ui.providers.close();
            ui.emit("{\"kind\":\"offline\",\"error\":"+JSONObject.quote(reason)+",\"retrying\":"+retrySeconds+"}");
        }
    }
    // Pages of a thread's messages are long, and only the page reads them.
    private static boolean messages(String line) {return line.startsWith("{\"kind\":\"rows\"") || line.startsWith("{\"kind\":\"older\"");}
    private void receive(String line) {
        if(!messages(line)) try {
            JSONObject e=new JSONObject(line);
            String session=e.optString("session");
            boolean flush=false;
            switch(e.optString("kind")) {
                case "html_preview": // Works without the activity, so a task can go on in the background.
                    Link asked=current;
                    Render.preview(this,e,result->{if(current==asked) send(result.toString());});
                    return;
                case "widget_publish":
                    Link from=current;
                    widgets.custom.publish(e,result->{if(current==from) send(result.toString());});
                    return;
                case "routine_list":
                case "routine_save":
                    send(agentRoutine(e).toString());
                    return;
                case "connected":
                    connected=line;connectedAt=SystemClock.elapsedRealtime();
                    Diagnosis.add(log,"connected");
                    if(ui!=null) {attachInbox(e);line=e.toString();}
                    flush=true;
                    break;
                case "subagent":
                    JSONObject child=e.getJSONObject("thread");
                    String id=child.getString("session");
                    if(ui==null) newThreads.put(id,child);
                    widgets.name(id,child);
                    if(e.optBoolean("busy")) begin(id);
                    break;
                case "ready": if(e.optBoolean("busy")) begin(session);break;
                case "approval":
                    runs.replace(session,true);updateWakeLock();widgets.ask(session,e);
                    asks.put(session,e);approvalAlert(session);
                    break;
                case "closed": end(session,true,false);break;
                case "error": if("prompt".equals(e.optString("command"))) end(session,true,false,e.optString("error"));break;
                case "idle": end(session,e.optBoolean("failed"),e.optBoolean("aborted"));break;
            }
            if(flush) {
                for(String request:due) send(request);
                due.clear();
            }
        } catch(JSONException e){offline("Invalid bridge response.");return;}
        if(ui!=null) ui.emit(line);
        else if(!running()) offline("");
    }
    private static String secret() {
        byte[] bytes=new byte[32];new SecureRandom().nextBytes(bytes);
        StringBuilder out=new StringBuilder();
        for(byte b:bytes) out.append(Integer.toHexString((b&255)+256).substring(1));
        return out.toString();
    }
    private volatile boolean settingUp;
    private String setupEvent; // Shown again if the activity restarts meanwhile.
    void termuxSetup(MainActivity activity) {
        ui=activity;
        if(settingUp) {if(setupEvent!=null) ui.emit(setupEvent);return;}
        settingUp=true;setupEvent=null;
        new Thread(this::runSetup,"Termux setup").start();
    }
    private void setupEvent(String name,Object value) {
        try {
            String event=new JSONObject().put("kind","termux_setup").put(name,value).toString();
            main.post(()->{setupEvent=event;if(ui!=null) ui.emit(event);});
        } catch(JSONException ignored) { /* Names and values are never null. */ }
    }
    // The script reports line by line: "stage NAME", "line TEXT", "log TEXT", "fail REASON" or "done".
    private void runSetup() {
        boolean answered=false;String name="lost",value="Termux stopped answering.";
        StringBuilder log=new StringBuilder();
        try(ServerSocket server=new ServerSocket(0,4,InetAddress.getByName("127.0.0.1"));InputStream asset=getAssets().open("termux-setup.sh")) {
            String key=secret(),script=new String(asset.readAllBytes(),StandardCharsets.UTF_8);
            Intent job=new Intent(COMMAND).setClassName("com.termux","com.termux.app.RunCommandService")
                .putExtra(COMMAND+"_PATH",TERMUX+"usr/bin/bash")
                .putExtra(COMMAND+"_ARGUMENTS",new String[]{"-c",script,"sonic-setup",Integer.toString(server.getLocalPort())})
                .putExtra(COMMAND+"_WORKDIR",TERMUX+"home")
                .putExtra(COMMAND+"_BACKGROUND",true)
                .putExtra(COMMAND+"_STDIN",key+"\n")
                .putExtra(COMMAND+"_COMMAND_LABEL",getString(R.string.app_name));
            if(startService(job)==null) throw new IOException("Termux command service not found.");
            long end=SystemClock.elapsedRealtime()+10000;
            while(!answered) {
                int left=(int)(end-SystemClock.elapsedRealtime());
                if(left<=0) throw new SocketTimeoutException();
                server.setSoTimeout(left);
                try(Socket link=server.accept()) {
                    link.setSoTimeout(5000);
                    BufferedReader reader=new BufferedReader(new InputStreamReader(link.getInputStream(),StandardCharsets.UTF_8));
                    if(!key.equals(reader.readLine())) continue;
                    answered=true;link.setSoTimeout(60000);
                    String line;
                    while((line=reader.readLine())!=null) {
                        int space=line.indexOf(' ');
                        String word=space<0?line:line.substring(0,space),rest=space<0?"":line.substring(space+1);
                        if(word.equals("done")) {name="done";value="";break;}
                        if(word.equals("fail")) {name="error";value=rest+(log.length()==0?"":"\n"+log);break;}
                        if(word.equals("log")) log.append(rest).append('\n');
                        else if(word.equals("stage") || word.equals("line") && !rest.isEmpty()) setupEvent(word,rest);
                    }
                }
            }
        } catch(IOException | RuntimeException e) {
            if(!answered) {name="silent";value="No reply from Termux.";}
        }
        settingUp=false;
        setupEvent(name,name.equals("done")?Boolean.TRUE:value);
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
    // Everything the user is shown here is what gets shared.
    String report() {
        String version="unknown";
        try {version=getPackageManager().getPackageInfo(getPackageName(),0).versionName;}
        catch(android.content.pm.PackageManager.NameNotFoundException ignored) { /* This is our own package. */ }
        return "Sonic "+version+"\nAndroid "+Build.VERSION.RELEASE+" (API "+Build.VERSION.SDK_INT+"), "+Build.MANUFACTURER+" "+Build.MODEL
            +"\nRuntime: "+(bundledRuntime()?"bundled":"termux")
            +"\nNotifications: "+(notifications.areNotificationsEnabled()?"on":"off")
            +"\nKeep awake: "+(keepAwake()?"on":"off")
            +"\nBattery optimisation: "+(getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName())?"off":"on")
            +"\n\n"+String.join("\n",Diagnosis.read(log));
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
                    updateWakeLock();widgets.draw();
                    settled(request.getString("session"));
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
        void close() {
            try {if(listener!=null) listener.close();} catch(IOException ignored){}
            try {if(socket!=null) socket.close();} catch(IOException ignored){}
            Process local=child;
            // Give the bridge time to close its SQLite writers on socket EOF.
            if(local!=null && local.isAlive()) main.postDelayed(()->{
                if(local.isAlive()) local.destroyForcibly();
            },3000);
        }
        void fail(String msg) {main.post(()->{if(current==this) lost(msg);});}
        void launch(int port,String loader,String keys) {
            if(current!=this) return;
            Intent job=new Intent(COMMAND).setClassName("com.termux","com.termux.app.RunCommandService")
                .putExtra(COMMAND+"_PATH",TERMUX+"usr/bin/node")
                .putExtra(COMMAND+"_ARGUMENTS",new String[]{"-e",loader,getApplicationInfo().sourceDir,Integer.toString(port)})
                .putExtra(COMMAND+"_WORKDIR",TERMUX+"home")
                .putExtra(COMMAND+"_BACKGROUND",true)
                .putExtra(COMMAND+"_STDIN",keys+"\n")
                .putExtra(COMMAND+"_COMMAND_LABEL",getString(R.string.app_name));
            try {if(startService(job)==null) fail("Termux command service not found.");}
            catch(RuntimeException e){fail("Could not start Termux: "+e.getMessage());}
        }
        void launchEmbedded(int port,String loader,String proof) throws IOException {
            try(InputStream version=getAssets().open("runtime.id");InputStream zip=getAssets().open("runtime.zip")) {
                byte[] id=new byte[64];new DataInputStream(version).readFully(id);
                runtime=EmbeddedRuntime.install(getCodeCacheDir(),new File(getApplicationInfo().nativeLibraryDir),
                    new String(id,StandardCharsets.US_ASCII),zip);
            }
            if(current!=this) return;
            String login=ProviderKeys.payload(Pocket.this);
            child=EmbeddedRuntime.process(runtime,new File(getFilesDir(),"home"),new File(getCacheDir(),"tmp"),loader,getApplicationInfo().sourceDir,Integer.toString(port))
                .start();
            InputStream errors=child.getErrorStream();
            new Thread(()->Diagnosis.drain(errors,log),"Runtime errors").start();
            if(current!=this) {child.destroyForcibly();return;}
            OutputStream in=child.getOutputStream();
            in.write((proof+" "+login+"\n").getBytes(StandardCharsets.US_ASCII));in.flush();
            new Thread(this::providerEvents,"Provider events").start();
            new Thread(()->{
                try {
                    int status=child.waitFor();
                    Diagnosis.add(log,"runtime exited "+status);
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
        // The runtime stays in the APK, which Termux can read, so its size is not limited
        // by the command line. Only this small loader is passed to node -e.
        String loader() throws IOException {
            try(InputStream in=getAssets().open("runtime-loader.cjs")) {
                return new String(in.readAllBytes(),StandardCharsets.UTF_8);
            }
        }
        @Override public void run() {
            try {
                String hello=secret(),reply=secret(),loader=loader();
                listener=new ServerSocket(0,4,InetAddress.getByName("127.0.0.1"));
                int port=listener.getLocalPort();
                if(bundledRuntime()) launchEmbedded(port,loader,hello+" "+reply);
                else main.post(()->launch(port,loader,hello+" "+reply));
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
            catch(IOException | RuntimeException e){Diagnosis.add(log,"link error "+e.getClass().getName());fail((bundledRuntime()?"Sonic runtime: ":"Termux connection: ")+e.getMessage());}
            finally {close();}
        }
    }
}

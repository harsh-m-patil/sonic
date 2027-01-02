package dev.pipocket.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.*;
import android.os.Bundle;
import android.os.SystemClock;
import android.widget.RemoteViews;
import org.json.*;
import java.time.*;
import java.util.*;

// The home screen widgets: what they know, kept between launches, and what a tap does.
// Main thread only. WidgetState decides what they say and WidgetViews how it looks.
final class Widgets {
    static final String TAP="dev.pipocket.app.WIDGET";
    private static final Class<?>[] KINDS={WidgetKinds.Pill.class,WidgetKinds.Inbox.class,WidgetKinds.Status.class,
        WidgetKinds.Limits.class,WidgetKinds.Calendar.class,WidgetKinds.Camp.class};
    private final Pocket app;
    private final SharedPreferences store;
    private final WidgetViews views;
    private final WidgetState state=new WidgetState();
    final CustomWidgets custom;
    private JSONObject page=new JSONObject(); // The last the page told.

    Widgets(Pocket app) {
        this.app=app;
        views=new WidgetViews(app,this::tap);
        custom=new CustomWidgets(app,this);
        store=app.getSharedPreferences("widgets",Context.MODE_PRIVATE);
        // Names and results outlive the process. Tasks don't.
        try {
            page=new JSONObject(store.getString("page","{}"));
            state.names(threads(page));
            JSONArray saved=new JSONArray(store.getString("results","[]"));
            for(int i=0;i<saved.length();i++) {
                JSONObject r=saved.getJSONObject(i);
                state.results.put(r.getString("session"),new WidgetState.Result(task(r),r.optBoolean("failed"),r.optLong("took")));
            }
        } catch(JSONException ignored) { /* Start without them. */ }
    }
    private static WidgetState.Task task(JSONObject t) {
        String title=t.optString("title");
        return new WidgetState.Task(title.isEmpty()?"New thread":title,t.optString("harness"),t.optString("parent"),t.optString("project"),t.optLong("time"));
    }
    private static Map<String,WidgetState.Task> threads(JSONObject page) {
        Map<String,WidgetState.Task> listed=new HashMap<>();
        JSONObject threads=page.optJSONObject("threads");
        if(threads!=null) for(Iterator<String> i=threads.keys();i.hasNext();) {
            String session=i.next();
            JSONObject thread=threads.optJSONObject(session);
            if(thread!=null) listed.put(session,task(thread));
        }
        return listed;
    }
    void name(String session,JSONObject thread) {state.name(session,task(thread));}
    String title(String session) {return state.title(session);}
    void begin(String session) {state.begin(session,SystemClock.elapsedRealtime());changed();}
    void ask(String session,JSONObject approval) {
        String title=approval.optString("title"),what=(title.isEmpty()?approval.optString("body"):title).trim().replaceAll("\\s+"," ");
        state.ask(session,what.length()>200?what.substring(0,200)+"…":what);
        draw();
    }
    void end(String session,boolean failed,boolean stopped,boolean visible) {
        state.end(session,failed,stopped,visible,SystemClock.elapsedRealtime());changed();
    }
    void lost() {state.lost();draw();}
    void seen() {state.seen();changed();}
    // What the page knows: see tellWidgets in widget.ts.
    void page(String json,boolean visible) {
        try {page=new JSONObject(json);} catch(JSONException e) {return;}
        store.edit().putString("page",json).apply();
        state.names(threads(page));state.open(page.optString("open"),visible);
        changed();
    }
    private void changed() {
        JSONArray saved=new JSONArray();
        try {
            for(var done:state.results.entrySet()) {
                WidgetState.Result r=done.getValue();
                saved.put(new JSONObject().put("session",done.getKey()).put("title",r.task.title).put("harness",r.task.harness)
                    .put("project",r.task.project).put("time",r.task.time).put("failed",r.failed).put("took",r.took));
            }
        } catch(JSONException ignored) { /* Names and values are never null. */ }
        store.edit().putString("results",saved.toString()).apply();
        draw();
    }

    // Anyone can start MainActivity. Only a tap that carries this key comes from a widget.
    private String key() {
        String key=store.getString("key","");
        if(key.isEmpty()) store.edit().putString("key",key=UUID.randomUUID().toString()).apply();
        return key;
    }
    /** What a tap asks the page to do, or null if the intent isn't one. */
    String tapped(Intent intent) {
        if(intent==null || !TAP.equals(intent.getAction()) || !key().equals(intent.getStringExtra("key"))) return null;
        try {return new JSONObject().put("action",intent.getStringExtra("do")).put("session",intent.getStringExtra("session")).toString();}
        catch(JSONException e) {return null;}
    }
    PendingIntent tap(int request,String action,String session) {
        Intent intent=new Intent(app,MainActivity.class).setAction(TAP).putExtra("key",key()).putExtra("do",action).putExtra("session",session);
        return PendingIntent.getActivity(app,request,intent,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** Whether any widget on the home screen shows limits or usage, so the page keeps them fresh. */
    boolean showUsage() {
        AppWidgetManager manager=app.getSystemService(AppWidgetManager.class);
        if(manager==null) return false;
        for(Class<?> kind:List.of(WidgetKinds.Limits.class,WidgetKinds.Calendar.class,WidgetKinds.Camp.class,
            WidgetKinds.CustomSmall.class,WidgetKinds.CustomWide.class,WidgetKinds.CustomLarge.class))
            if(manager.getAppWidgetIds(new ComponentName(app,kind)).length>0) return true;
        return false;
    }
    void draw() {
        AppWidgetManager manager=app.getSystemService(AppWidgetManager.class);
        if(manager==null) return; // Some devices have no widgets.
        custom.changed();
        WidgetViews.Data data=null;
        for(Class<?> kind:KINDS) for(int id:manager.getAppWidgetIds(new ComponentName(app,kind))) {
            if(data==null) data=data();
            Bundle size=manager.getAppWidgetOptions(id);
            // Upright, a widget has its least width and its greatest height.
            int width=size.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH),height=size.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT);
            manager.updateAppWidget(id,views(kind,id,data,width,height));
        }
    }
    // Each limits widget remembers its own agent, so two can show different ones.
    private int shownLimits(int id,WidgetViews.Data data) {
        String chosen=store.getString("limits:"+id,"");
        for(int i=0;i<data.limits.size();i++) if(data.limits.get(i).harness.equals(chosen)) return i;
        return data.first;
    }
    private PendingIntent next(int id) {
        Intent intent=new Intent(app,WidgetKinds.Limits.class).setAction(WidgetKinds.Limits.NEXT).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID,id);
        return PendingIntent.getBroadcast(app,id,intent,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
    }
    void nextLimits(int id) {
        WidgetViews.Data data=data();
        if(data.limits.isEmpty()) return;
        store.edit().putString("limits:"+id,data.limits.get((shownLimits(id,data)+1)%data.limits.size()).harness).apply();
        draw();
    }
    void forgetLimits(int id) {store.edit().remove("limits:"+id).apply();}
    private RemoteViews views(Class<?> kind,int id,WidgetViews.Data data,int width,int height) {
        if(kind==WidgetKinds.Inbox.class) return views.inbox(data,height>0?height:260);
        if(kind==WidgetKinds.Status.class) return views.status(data);
        if(kind==WidgetKinds.Limits.class) return views.limits(data,shownLimits(id,data),next(id));
        if(kind==WidgetKinds.Calendar.class) return views.calendar(data);
        if(kind==WidgetKinds.Camp.class) return views.camp(data,width>0?width:336,height>0?height:172);
        return views.pill(data);
    }
    WidgetViews.Data data() {
        WidgetViews.Data data=new WidgetViews.Data();
        long now=System.currentTimeMillis();
        data.rows=state.rows(app.runs());data.hint=page.optString("hint");
        JSONObject limits=page.optJSONObject("limits"),usage=page.optJSONObject("usage");
        JSONArray agents=limits==null?null:limits.optJSONArray("agents"),days=usage==null?null:usage.optJSONArray("days");
        if(agents!=null) {
            data.limits=new ArrayList<>();
            for(int i=0;i<agents.length();i++) {
                JSONObject agent=agents.optJSONObject(i);
                JSONArray windows=agent.optJSONArray("windows");
                String[] names=new String[windows==null?0:Math.min(2,windows.length())];
                int[] left=new int[names.length];
                for(int n=0;n<names.length;n++) {
                    JSONObject window=windows.optJSONObject(n);
                    names[n]=window.optString("name");
                    left[n]=WidgetUsage.left(window.optDouble("used",0),window.optLong("resets"),now);
                }
                if(agent.optString("harness").equals(limits.optString("first"))) data.first=i;
                data.limits.add(new WidgetViews.Limits(agent.optString("harness"),names,left));
            }
        }
        if(days!=null) {
            data.usageStart=Instant.ofEpochMilli(usage.optLong("start")).atZone(ZoneId.systemDefault()).toLocalDate();
            data.usage=new long[days.length()];
            for(int i=0;i<data.usage.length;i++) data.usage[i]=days.optLong(i);
        }
        JSONObject next=app.routines.next(now);
        if(next!=null) {data.routine=next.optString("id");data.routineName=next.optString("name");data.routineAt=next.optLong("nextAt");}
        return data;
    }
}

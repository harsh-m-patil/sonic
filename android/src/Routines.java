package dev.pipocket.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.*;
import android.net.Uri;
import android.os.Build;
import org.json.*;
import java.time.*;
import java.util.UUID;

// Saved routines, their run history and their alarms. Java owns them because
// they must fire while there is no WebView or runtime.
final class Routines {
    static final String DUE="dev.pipocket.app.ROUTINE_DUE";
    private static final int HISTORY=20;
    private final Context context;
    private final SharedPreferences store;
    private JSONArray routines;

    Routines(Context context) {
        this.context=context;
        store=context.getSharedPreferences("routines",Context.MODE_PRIVATE);
        try {routines=new JSONArray(store.getString("routines","[]"));}
        catch(JSONException e) {routines=new JSONArray();}
    }
    synchronized String json() {return routines.toString();}
    private void write() {store.edit().putString("routines",routines.toString()).apply();}
    synchronized JSONObject find(String id) {
        for(int i=0;i<routines.length();i++) {
            JSONObject r=routines.optJSONObject(i);
            if(r!=null && r.optString("id").equals(id)) return r;
        }
        return null;
    }
    /** The routine that runs next, or null. */
    synchronized JSONObject next(long now) {
        JSONObject next=null;
        for(int i=0;i<routines.length();i++) {
            JSONObject r=routines.optJSONObject(i);
            if(r==null || r.optBoolean("paused") || r.optLong("nextAt")<=now) continue;
            if(next==null || r.optLong("nextAt")<next.optLong("nextAt")) next=r;
        }
        return next;
    }
    private static long next(JSONObject r,long after) {
        return Schedule.next(r.optString("type"),r.optString("spec"),r.optLong("anchor"),after,ZoneId.systemDefault());
    }
    // The next three runs of a schedule being edited, or none if it isn't valid.
    synchronized String upcoming(String id,String type,String spec) {
        JSONArray times=new JSONArray();
        try {
            long now=System.currentTimeMillis(),anchor=anchor(find(id),type,spec,now);
            for(long at=now;times.length()<3;) {
                at=Schedule.next(type,spec,anchor,at,ZoneId.systemDefault());
                if(at==0) break;
                times.put(at);
            }
        } catch(IllegalArgumentException e) {return "[]";}
        return times.toString();
    }
    // An unchanged schedule keeps its beat. A new interval first runs one period after it is set.
    private static long anchor(JSONObject old,String type,String spec,long now) {
        if(old!=null && old.optString("type").equals(type) && old.optString("spec").equals(spec)) return old.optLong("anchor");
        return type.equals("interval")?now+Long.parseLong(spec.trim())*60000:now;
    }
    // Creates or replaces a routine. Returns what is wrong with it, or "".
    synchronized String save(String input,String runtime) {return save(input,runtime,false);}
    // `hold` saves it paused.
    private String save(String input,String runtime,boolean hold) {
        try {
            JSONObject in=new JSONObject(input),old=find(in.optString("id"));
            String name=in.optString("name").trim(),prompt=in.optString("prompt").trim();
            if(name.isEmpty() || name.length()>80) return "Name the routine, in up to 80 characters.";
            if(prompt.isEmpty() || prompt.length()>16000) return "Write a prompt of up to 16,000 characters.";
            if(!in.optString("cwd").startsWith("/")) return "Choose a project.";
            if(!in.optString("harness").matches("pi|cursor|opencode|claude|codex|antigravity")) return "Choose an agent.";
            if(!in.optString("approvals").matches("ask|edits|auto|full")) return "Choose what runs without asking.";
            if(!in.optString("unattended").matches("pause|deny")) return "Choose what happens when approval is needed.";
            int limit=in.optInt("maxPerDay",0);
            if(limit<1 || limit>96) return "Allow between 1 and 96 runs a day.";
            long now=System.currentTimeMillis();
            JSONObject r=new JSONObject();
            for(String key:new String[]{"cwd","harness","approvals","unattended","type","spec","level"})
                r.put(key,in.optString(key));
            r.put("id",old==null?UUID.randomUUID().toString():old.optString("id"));
            r.put("name",name).put("prompt",prompt).put("maxPerDay",limit).put("runtime",runtime);
            if(in.optJSONObject("model")!=null) r.put("model",in.getJSONObject("model"));
            long anchor=anchor(old,r.optString("type"),r.optString("spec"),now);
            r.put("anchor",anchor);
            long at=next(r,now);
            if(at==0) return r.optString("type").equals("once")?"Pick a time in the future.":"This schedule never runs.";
            r.put("paused",hold || old!=null && old.optBoolean("paused"));
            r.put("nextAt",r.optBoolean("paused")?0:at);
            r.put("failures",0).put("runs",old==null?new JSONArray():old.getJSONArray("runs"));
            if(old==null) routines.put(r);
            else for(int i=0;i<routines.length();i++) if(routines.getJSONObject(i)==old) routines.put(i,r);
            write();arm(r);
            return "";
        } catch(IllegalArgumentException e) {return e.getMessage();}
        catch(JSONException e) {return "Could not save this routine.";}
    }
    // What the user agrees to when they turn a routine on.
    private static final String[] REVIEWED={"name","prompt","cwd","harness","type","spec","approvals","unattended","maxPerDay"};
    static String reviewed(JSONObject r) {
        StringBuilder out=new StringBuilder();
        for(String key:REVIEWED) out.append(r.optString(key)).append('\0');
        return out.toString();
    }
    // An agent's save. `in` has only what it wants set, over `defaults` for a new routine.
    // Anything new to run is saved paused. Returns {error} or {id, review}.
    synchronized JSONObject propose(JSONObject in,JSONObject defaults,String runtime) throws JSONException {
        String id=in.optString("id");
        JSONObject old=find(id);
        if(!id.isEmpty() && old==null) return new JSONObject().put("error","There is no routine with that id.");
        JSONObject from=old!=null?old:defaults,r=new JSONObject(from.toString());
        for(String key:REVIEWED) if(in.has(key)) r.put(key,in.get(key));
        // Agents don't hand out more than edits. A routine the user gave more keeps it.
        if(in.has("approvals") && !in.optString("approvals").matches("ask|edits")
            && !in.optString("approvals").equals(from.optString("approvals")))
            return new JSONObject().put("error","Only the user can let a routine run with auto or full access, in Sonic’s routine editor.");
        if(!r.optString("harness").equals(from.optString("harness"))) {r.remove("model");r.remove("level");}
        if(r.optString("type").equals("once") && in.has("spec")) try {
            r.put("spec",Long.toString(LocalDateTime.parse(in.optString("spec")).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()));
        } catch(java.time.format.DateTimeParseException e) {
            return new JSONObject().put("error","Give the time as local YYYY-MM-DDTHH:MM.");
        }
        boolean changed=old==null || !reviewed(r).equals(reviewed(old)),off=in.optBoolean("paused");
        if(changed) {
            String problem=save(r.toString(),old==null?runtime:old.optString("runtime"),true);
            if(!problem.isEmpty()) return new JSONObject().put("error",problem);
            if(old==null) id=routines.getJSONObject(routines.length()-1).getString("id");
        } else if(off) pause(id,true);
        boolean review=!off && (changed || in.has("paused") && old.optBoolean("paused"));
        return new JSONObject().put("id",id).put("review",review);
    }
    // For an agent to read, with times as this phone shows them.
    synchronized String describe(String only) {
        JSONArray out=new JSONArray();
        try {
            for(int i=0;i<routines.length();i++) {
                JSONObject r=routines.getJSONObject(i);
                if(!only.isEmpty() && !r.optString("id").equals(only)) continue;
                JSONObject shown=new JSONObject().put("id",r.optString("id"));
                for(String key:REVIEWED) shown.put(key,r.get(key));
                if(r.optString("type").equals("once")) shown.put("spec",local(Long.parseLong(r.optString("spec"))));
                shown.put("paused",r.optBoolean("paused"));
                if(r.optLong("nextAt")>0) shown.put("next",local(r.optLong("nextAt")));
                JSONObject last=r.getJSONArray("runs").optJSONObject(0);
                if(last!=null) shown.put("lastRun",last.optString("status")+" at "+local(last.optLong("time")));
                out.put(shown);
            }
        } catch(JSONException ignored) { /* Saved routines are complete. */ }
        return out.toString();
    }
    private static String local(long at) {
        return LocalDateTime.ofInstant(Instant.ofEpochMilli(at),ZoneId.systemDefault()).withNano(0).toString();
    }
    synchronized void delete(String id) {
        for(int i=0;i<routines.length();i++) if(routines.optJSONObject(i).optString("id").equals(id)) {
            alarms().cancel(alarm(id));routines.remove(i);write();return;
        }
    }
    // Returns why it can't be resumed, or "".
    synchronized String pause(String id,boolean paused) {
        JSONObject r=find(id);
        if(r==null) return "This routine was deleted.";
        try {
            long at=0;
            if(!paused) {
                at=next(r,System.currentTimeMillis());
                if(at==0) return "Its time has passed. Edit it to pick a new one.";
                r.put("failures",0);
            }
            r.put("paused",paused).put("nextAt",at);
        } catch(JSONException | IllegalArgumentException e) {return "Could not update this routine.";}
        write();arm(r);
        return "";
    }
    // Moves on to the following time before a due run starts.
    synchronized void advance(JSONObject r) {
        try {r.put("nextAt",next(r,System.currentTimeMillis()));}
        catch(JSONException | IllegalArgumentException e) {r.remove("nextAt");}
        write();arm(r);
    }
    synchronized boolean running(JSONObject r) {
        JSONArray runs=r.optJSONArray("runs");
        for(int i=0;runs!=null && i<runs.length();i++) if(runs.optJSONObject(i).optString("status").equals("running")) return true;
        return false;
    }
    synchronized int startedToday(JSONObject r) {
        long midnight=LocalDate.now().atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli();
        int count=0;
        JSONArray runs=r.optJSONArray("runs");
        for(int i=0;runs!=null && i<runs.length();i++) {
            JSONObject run=runs.optJSONObject(i);
            if(!run.optString("session").isEmpty() && run.optLong("time")>=midnight) count++;
        }
        return count;
    }
    // Newest first. A skipped run has no session.
    synchronized void record(JSONObject r,String session,String status,String note) {
        try {
            JSONObject run=new JSONObject().put("session",session).put("status",status).put("time",System.currentTimeMillis());
            if(!note.isEmpty()) run.put("note",note);
            JSONArray old=r.getJSONArray("runs"),runs=new JSONArray().put(run);
            // Keep today's runs beyond the history limit, so the daily cap holds.
            long day=System.currentTimeMillis()-24*60*60*1000;
            for(int i=0;i<old.length();i++) {
                JSONObject past=old.getJSONObject(i);
                if(runs.length()<HISTORY || !past.optString("session").isEmpty() && past.optLong("time")>day) runs.put(past);
            }
            r.put("runs",runs);
        } catch(JSONException ignored) { /* Every routine has a runs array. */ }
        write();
    }
    // Ends a run as "done", "failed" or "stopped". Failures delay the next one.
    synchronized JSONObject finish(String id,String session,String status,String note) {
        JSONObject r=find(id);
        if(r==null) return null;
        try {
            JSONArray runs=r.getJSONArray("runs");
            for(int i=0;i<runs.length();i++) {
                JSONObject run=runs.getJSONObject(i);
                if(!run.optString("session").equals(session)) continue;
                run.put("status",status);
                if(!note.isEmpty()) run.put("note",note.length()>300?note.substring(0,300):note);
            }
            if(status.equals("done")) r.put("failures",0);
            else if(status.equals("failed")) {
                int failures=r.optInt("failures")+1;
                r.put("failures",failures);
                if(failures>=Schedule.MAX_FAILURES) r.put("paused",true).put("nextAt",0);
                else if(r.optLong("nextAt")>0) r.put("nextAt",next(r,System.currentTimeMillis()+Schedule.backoff(failures)));
            }
        } catch(JSONException | IllegalArgumentException ignored) { /* Saved routines are valid. */ }
        write();arm(r);
        return r;
    }
    // Runs that were cut off when the process died.
    synchronized void interrupted() {
        for(int i=0;i<routines.length();i++) {
            JSONObject r=routines.optJSONObject(i);
            JSONArray runs=r.optJSONArray("runs");
            for(int j=0;runs!=null && j<runs.length();j++) {
                JSONObject run=runs.optJSONObject(j);
                if(run.optString("status").equals("running"))
                    finish(r.optString("id"),run.optString("session"),"failed","Sonic was closed before it finished.");
            }
        }
    }
    // Sets every alarm again: after a restart, a reboot or a clock change.
    synchronized void rearm(boolean clockChanged) {
        for(int i=0;i<routines.length();i++) {
            JSONObject r=routines.optJSONObject(i);
            // A missed time stays due. Later ones are recomputed for the new clock.
            if(clockChanged && r.optLong("nextAt")>System.currentTimeMillis()) advance(r);
            else arm(r);
        }
    }
    private AlarmManager alarms() {return context.getSystemService(AlarmManager.class);}
    private PendingIntent alarm(String id) {
        Intent intent=new Intent(context,RoutineReceiver.class).setAction(DUE).setData(Uri.fromParts("routine",id,null));
        return PendingIntent.getBroadcast(context,0,intent,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
    }
    // Exact alarms wake a dozing phone, and let Sonic start its service from the background.
    private void arm(JSONObject r) {
        PendingIntent due=alarm(r.optString("id"));
        long at=r.optLong("nextAt");
        if(at<=0 || r.optBoolean("paused")) {alarms().cancel(due);return;}
        at=Math.max(at,System.currentTimeMillis()); // An overdue routine runs once, now.
        if(Build.VERSION.SDK_INT<31 || alarms().canScheduleExactAlarms())
            alarms().setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,at,due);
        else alarms().setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,at,due);
    }
}

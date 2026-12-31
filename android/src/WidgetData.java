package dev.pipocket.app;

import android.app.ActivityManager;
import android.content.*;
import android.os.*;
import org.json.*;
import java.util.*;

// What an agent's widget finds in window.sonic. The tool's description in renders.ts lists it for the agent.
final class WidgetData {
    private WidgetData() {}
    private static final String[] STATES={"idle","working","needs approval","finished","failed"},
        HEAT={"normal","light","moderate","severe","critical","emergency","shutdown"};

    /** Everything but the time, the theme and the size. */
    static JSONObject of(WidgetViews.Data data) throws JSONException {
        long now=System.currentTimeMillis(),running=SystemClock.elapsedRealtime();
        JSONArray agents=new JSONArray(),limits=new JSONArray();
        for(WidgetState.Row row:data.rows.subList(0,Math.min(10,data.rows.size())))
            agents.put(new JSONObject().put("session",row.session).put("state",STATES[row.mode]).put("title",row.task.title)
                .put("agent",WidgetViews.agent(row.task.harness)).put("project",row.task.project).put("note",row.note)
                .put("since",row.mode==WidgetState.WORKING?(now-(running-row.since))/1000*1000:JSONObject.NULL));
        for(WidgetViews.Limits plan:data.limits) {
            JSONArray windows=new JSONArray();
            for(int i=0;i<plan.left.length;i++) windows.put(new JSONObject().put("name",plan.names[i]).put("left",plan.left[i]));
            limits.put(new JSONObject().put("agent",WidgetViews.agent(plan.harness)).put("windows",windows));
        }
        JSONArray days=new JSONArray();
        for(long day:data.usage) days.put(day);
        return new JSONObject().put("agents",agents).put("limits",limits)
            .put("usage",new JSONObject().put("start",data.usageStart==null?JSONObject.NULL:data.usageStart.toString()).put("days",days))
            .put("routine",data.routineAt==0?JSONObject.NULL:new JSONObject().put("id",data.routine).put("name",data.routineName).put("at",data.routineAt));
    }
    // Made up, so checking a design doesn't show its agent your other threads.
    static JSONObject sample() throws JSONException {
        long now=System.currentTimeMillis();
        String[][] tasks={{"needs approval","Fix login on small screens","Claude","sonic","Needs your approval"},{"working","Add CSV export","Codex","ledger",""},
            {"finished","Explain the retry logic","OpenCode","sonic","Finished in 2:41"},{"idle","Tidy the settings page","Pi","sonic",""}};
        JSONArray agents=new JSONArray(),days=new JSONArray();
        for(int i=0;i<tasks.length;i++) agents.put(new JSONObject().put("session","sample-"+i).put("state",tasks[i][0]).put("title",tasks[i][1])
            .put("agent",tasks[i][2]).put("project",tasks[i][3]).put("note",tasks[i][4]).put("since",i==1?now-134000:JSONObject.NULL));
        for(int i=0;i<90;i++) days.put(i%6==0?0:(i*7919L%41+i)*52000);
        JSONArray windows=new JSONArray().put(new JSONObject().put("name","5 hours").put("left",62)).put(new JSONObject().put("name","7 days").put("left",71));
        return new JSONObject().put("agents",agents).put("limits",new JSONArray().put(new JSONObject().put("agent","Claude").put("windows",windows)))
            .put("usage",new JSONObject().put("start",java.time.LocalDate.now().minusDays(89).toString()).put("days",days))
            .put("routine",new JSONObject().put("id","sample").put("name","Morning triage").put("at",now+36000000));
    }
    // Android doesn't let apps read how busy the processor is.
    static JSONObject device(Context app) throws JSONException {
        ActivityManager.MemoryInfo memory=new ActivityManager.MemoryInfo();
        app.getSystemService(ActivityManager.class).getMemoryInfo(memory);
        StatFs disk=new StatFs(app.getFilesDir().getPath());
        JSONObject out=new JSONObject().put("model",Build.MODEL).put("android",Build.VERSION.RELEASE).put("cores",Runtime.getRuntime().availableProcessors())
            .put("uptime",SystemClock.elapsedRealtime()).put("memory",new JSONObject().put("total",memory.totalMem).put("free",memory.availMem))
            .put("storage",new JSONObject().put("total",disk.getTotalBytes()).put("free",disk.getAvailableBytes())).put("heat",JSONObject.NULL).put("battery",JSONObject.NULL);
        if(Build.VERSION.SDK_INT>=29) {
            int heat=app.getSystemService(PowerManager.class).getCurrentThermalStatus();
            if(heat>=0 && heat<HEAT.length) out.put("heat",HEAT[heat]);
        }
        Intent battery=app.registerReceiver(null,new IntentFilter(Intent.ACTION_BATTERY_CHANGED)); // The last one, at once.
        if(battery!=null && battery.getIntExtra(BatteryManager.EXTRA_SCALE,0)>0)
            out.put("battery",new JSONObject().put("level",battery.getIntExtra(BatteryManager.EXTRA_LEVEL,0)*100/battery.getIntExtra(BatteryManager.EXTRA_SCALE,100))
                .put("charging",battery.getIntExtra(BatteryManager.EXTRA_PLUGGED,0)!=0).put("celsius",battery.getIntExtra(BatteryManager.EXTRA_TEMPERATURE,0)/10.0));
        return out;
    }
}

package dev.pipocket.app;

import android.app.PendingIntent;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.SystemClock;
import android.text.format.DateUtils;
import android.view.View;
import android.widget.RemoteViews;
import java.time.*;
import java.time.temporal.WeekFields;
import java.util.*;
import java.util.function.Function;

// Lays out each home screen widget from what Widgets knows.
final class WidgetViews {
    interface Taps {PendingIntent tap(int request,String action,String session);}
    /** What there is to show. Limits and usage stay empty until the page has asked for them. */
    static final class Data {
        List<WidgetState.Row> rows=List.of();
        String hint="";
        List<Limits> limits=List.of();
        int first; // Of the limits, the ones to show unless you chose others.
        LocalDate usageStart;
        long[] usage={};
        String routine="",routineName="";
        long routineAt;
    }
    /** An agent's plan. Without names and numbers, it hasn't said. */
    static final class Limits {
        final String harness;final String[] names;final int[] left;
        Limits(String harness,String[] names,int[] left) {this.harness=harness;this.names=names;this.left=left;}
    }
    private static final int[] TONES={R.color.widget_dim,R.color.widget_working,R.color.widget_waiting,R.color.widget_finished,R.color.widget_failed};
    private static final int HEADER=48,ROW=54,ASK=50,NEXT=40,PADDING=12; // As in the Inbox widget's layouts, in dp.
    private final Context app;
    private final Taps taps;
    WidgetViews(Context app,Taps taps) {this.app=app;this.taps=taps;}

    private RemoteViews views(int layout) {return new RemoteViews(app.getPackageName(),layout);}
    private static void show(RemoteViews v,int id,boolean yes) {v.setViewVisibility(id,yes?View.VISIBLE:View.GONE);}
    // From Android 12 the home screen looks colors up itself, so they follow its theme.
    private void tint(RemoteViews v,int id,String method,int color) {
        if(Build.VERSION.SDK_INT>=31) v.setColor(id,method,color);
        else v.setInt(id,method,app.getColor(color));
    }
    private void picture(RemoteViews v,Function<Context,Bitmap> draw) {
        if(Build.VERSION.SDK_INT<31) {v.setImageViewBitmap(R.id.widget_art,draw.apply(app));return;}
        v.setIcon(R.id.widget_art,"setImageIcon",Icon.createWithBitmap(draw.apply(theme(false))),Icon.createWithBitmap(draw.apply(theme(true))));
    }
    private Context theme(boolean night) {
        Configuration config=new Configuration(app.getResources().getConfiguration());
        config.uiMode=config.uiMode & ~Configuration.UI_MODE_NIGHT_MASK | (night?Configuration.UI_MODE_NIGHT_YES:Configuration.UI_MODE_NIGHT_NO);
        return app.createConfigurationContext(config);
    }
    private static int logo(String harness) {
        switch(harness) {
            case "pi": return R.drawable.agent_pi;
            case "cursor": return R.drawable.agent_cursor;
            case "opencode": return R.drawable.agent_opencode;
            case "claude": return R.drawable.agent_claude;
            case "codex": return R.drawable.agent_codex;
            case "antigravity": return R.drawable.agent_antigravity;
            default: return R.drawable.widget_mark;
        }
    }
    private static String agent(String harness) {
        switch(harness) {
            case "pi": return "Pi";
            case "cursor": return "Cursor";
            case "opencode": return "OpenCode";
            case "claude": return "Claude";
            case "codex": return "Codex";
            case "antigravity": return "Antigravity";
            default: return "An agent";
        }
    }
    /** A task's name, and either its timer or a note in the color of its state. */
    private void task(RemoteViews v,WidgetState.Row row,String note,String more) {
        boolean working=row.mode==WidgetState.WORKING;
        v.setImageViewResource(R.id.widget_logo,logo(row.task.harness));
        v.setTextViewText(R.id.widget_title,row.task.title);
        show(v,R.id.widget_dot,row.mode!=WidgetState.QUIET);tint(v,R.id.widget_dot,"setColorFilter",TONES[row.mode]);
        show(v,R.id.widget_timer,working);show(v,R.id.widget_note,!working);
        if(working) v.setChronometer(R.id.widget_timer,row.since,"Working · %s"+more,true);
        else {v.setTextViewText(R.id.widget_note,note+more);tint(v,R.id.widget_note,"setTextColor",TONES[row.mode]);}
    }

    // One bar that starts a prompt, follows the task, asks for you and brings you its result.
    RemoteViews pill(Data data) {
        RemoteViews v=views(R.layout.widget_pill);
        int mode=data.rows.isEmpty()?WidgetState.QUIET:data.rows.get(0).mode;
        boolean quiet=mode==WidgetState.QUIET;
        String action=mode==WidgetState.WAITING?"Review":mode==WidgetState.FINISHED?"Changes":"",session=quiet?"":data.rows.get(0).session;
        // A widget keeps its views between updates, so its timer has to be stopped too.
        v.setChronometer(R.id.widget_timer,SystemClock.elapsedRealtime(),null,false);
        show(v,R.id.widget_hint,quiet);show(v,R.id.widget_task,!quiet);
        show(v,R.id.widget_mic,action.isEmpty());show(v,R.id.widget_action,!action.isEmpty());
        if(quiet) {
            show(v,R.id.widget_dot,false);v.setImageViewResource(R.id.widget_logo,R.drawable.widget_mark);
            if(!data.hint.isEmpty()) v.setTextViewText(R.id.widget_hint,data.hint);
        } else task(v,data.rows.get(0),data.rows.get(0).note,WidgetState.more(data.rows));
        v.setTextViewText(R.id.widget_action,action);
        v.setOnClickPendingIntent(R.id.widget_main,taps.tap(10,quiet?"new":"open",session));
        v.setOnClickPendingIntent(R.id.widget_mic,taps.tap(11,"dictate",""));
        v.setOnClickPendingIntent(R.id.widget_action,taps.tap(12,mode==WidgetState.FINISHED?"changes":"open",session));
        return v;
    }
    RemoteViews inbox(Data data,int height) {
        RemoteViews v=views(R.layout.widget_inbox);
        v.setTextViewText(R.id.widget_title,WidgetState.headline(data.rows));
        v.setOnClickPendingIntent(R.id.widget_title,taps.tap(20,"inbox",""));
        v.setOnClickPendingIntent(R.id.widget_plus,taps.tap(21,"new",""));
        v.removeAllViews(R.id.widget_rows);
        int room=height-HEADER-PADDING,shown=0;
        for(WidgetState.Row row:data.rows) {
            boolean asks=shown==0 && !row.ask.isEmpty() && room>=ROW+ASK; // Only the first, or nothing else would fit.
            if(room<ROW || shown==8) break;
            RemoteViews item=views(R.layout.widget_row);
            task(item,row,row.mode!=WidgetState.QUIET?row.note:row.task.time==0?"New":
                DateUtils.getRelativeTimeSpanString(row.task.time,System.currentTimeMillis(),DateUtils.DAY_IN_MILLIS).toString(),"");
            item.setTextViewText(R.id.widget_project,row.task.project.isEmpty()?agent(row.task.harness):row.task.project);
            PendingIntent open=taps.tap(30+shown,"open",row.session);
            item.setOnClickPendingIntent(R.id.widget_main,open);
            v.addView(R.id.widget_rows,item);
            room-=ROW;shown++;
            if(!asks) continue;
            RemoteViews ask=views(R.layout.widget_ask);
            ask.setTextViewText(R.id.widget_ask,row.ask);
            ask.setOnClickPendingIntent(R.id.widget_action,open);
            v.addView(R.id.widget_rows,ask);room-=ASK;
        }
        boolean next=data.routineAt>0 && room>=NEXT;
        show(v,R.id.widget_next,next);
        if(next) {
            int day=DateUtils.isToday(data.routineAt)?0:DateUtils.FORMAT_SHOW_WEEKDAY|DateUtils.FORMAT_ABBREV_WEEKDAY;
            v.setTextViewText(R.id.widget_next_text,data.routineName+" · "+DateUtils.formatDateTime(app,data.routineAt,DateUtils.FORMAT_SHOW_TIME|day));
            v.setOnClickPendingIntent(R.id.widget_next,taps.tap(22,"routine",data.routine));
        }
        return v;
    }
    RemoteViews status(Data data) {
        RemoteViews v=views(R.layout.widget_status);
        int mode=WidgetState.mode(data.rows),count=WidgetState.count(data.rows,mode);
        boolean quiet=mode==WidgetState.QUIET;
        tint(v,R.id.widget_dot,"setColorFilter",quiet?R.color.widget:TONES[mode]);
        show(v,R.id.widget_logo,quiet);show(v,R.id.widget_task,!quiet);
        v.setTextViewText(R.id.widget_title,String.valueOf(count));
        v.setTextViewText(R.id.widget_note,new String[]{"","working",count==1?"needs you":"need you","finished","failed"}[mode]);
        v.setContentDescription(android.R.id.background,WidgetState.headline(data.rows));
        // One thread that needs you is a tap away. Several are in the Inbox.
        v.setOnClickPendingIntent(android.R.id.background,taps.tap(40,!quiet && count==1?"open":"inbox",
            quiet?"":data.rows.stream().filter(row->row.mode==mode).findFirst().get().session));
        return v;
    }
    /** The limits at `shown`. `next` moves on to another agent's. */
    RemoteViews limits(Data data,int shown,PendingIntent next) {
        RemoteViews v=views(R.layout.widget_limits);
        int agents=data.limits.size();
        Limits plan=agents==0?new Limits("",new String[0],new int[0]):data.limits.get(shown);
        boolean known=plan.left.length>0;
        picture(v,theme->WidgetArt.rings(theme,plan.left,shown,agents));
        show(v,R.id.widget_logo,agents>0);show(v,R.id.widget_title,known);
        if(agents>0) v.setImageViewResource(R.id.widget_logo,logo(plan.harness));
        if(known) v.setTextViewText(R.id.widget_title,plan.left[0]+"%");
        String none=agents==0?"No plan limits yet":"No answer yet";
        v.setTextViewText(R.id.widget_note,known?"left, "+plan.names[0]:none);
        StringBuilder said=new StringBuilder(agents>0?agent(plan.harness):none);
        if(agents>0 && !known) said.append(", ").append(none);
        for(int i=0;i<plan.left.length;i++) said.append(", ").append(plan.left[i]).append("% left of ").append(plan.names[i]);
        if(agents>1) said.append(". Tap for the next agent.");
        v.setContentDescription(android.R.id.background,said);
        v.setOnClickPendingIntent(android.R.id.background,agents>1?next:taps.tap(50,"limits",""));
        return v;
    }
    RemoteViews calendar(Data data) {
        RemoteViews v=views(R.layout.widget_calendar);
        LocalDate today=LocalDate.now(),start=data.usageStart==null?today:data.usageStart;
        int[] levels=WidgetUsage.levels(start,data.usage,today,WeekFields.of(Locale.getDefault()).getFirstDayOfWeek());
        picture(v,theme->WidgetArt.calendar(theme,levels));
        v.setTextViewText(R.id.widget_title,data.usageStart==null?"–":WidgetUsage.tokens(WidgetUsage.on(today,start,data.usage)));
        v.setTextViewText(R.id.widget_note,data.usageStart==null?"No usage yet":"tokens today");
        v.setOnClickPendingIntent(android.R.id.background,taps.tap(60,"usage",""));
        return v;
    }
    RemoteViews camp(Data data,int width,int height) {
        RemoteViews v=views(R.layout.widget_camp);
        int mode=WidgetState.mode(data.rows),count=WidgetState.count(data.rows,mode);
        Limits plan=data.limits.isEmpty()?null:data.limits.get(data.first);
        boolean known=plan!=null && plan.left.length>0;
        int left=known?plan.left[0]:100;
        List<Integer> tents=new ArrayList<>();
        for(WidgetState.Row row:data.rows) if(row.mode!=WidgetState.QUIET) tents.add(row.mode);
        v.setImageViewBitmap(R.id.widget_art,WidgetArt.camp(width,height,left,tents));
        String session=mode==WidgetState.QUIET?"":data.rows.stream().filter(row->row.mode==mode).findFirst().get().session;
        String who=count==1 && mode!=WidgetState.QUIET?agent(data.rows.stream().filter(row->row.mode==mode).findFirst().get().task.harness):count+" agents";
        v.setTextViewText(R.id.widget_title,mode==WidgetState.QUIET?"All quiet":who+
            new String[]{"",count==1?" is working":" working",count==1?" needs you":" need you"," finished"," failed"}[mode]);
        show(v,R.id.widget_note,known);
        if(known) v.setTextViewText(R.id.widget_note,left+"% left, "+plan.names[0]);
        v.setOnClickPendingIntent(android.R.id.background,taps.tap(70,count==1 && mode!=WidgetState.QUIET?"open":"inbox",session));
        return v;
    }
}

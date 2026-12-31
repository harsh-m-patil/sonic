package dev.pipocket.app;

import android.appwidget.*;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

// The widgets on offer. Android asks here when one is added or resized, after a
// restart and every half hour, in case Sonic was ended while a task ran.
public final class WidgetKinds {
    private WidgetKinds() {}
    abstract static class Kind extends AppWidgetProvider {
        @Override public void onUpdate(Context context,AppWidgetManager manager,int[] ids) {
            ((Pocket)context.getApplicationContext()).widgets.draw();
        }
        @Override public void onAppWidgetOptionsChanged(Context context,AppWidgetManager manager,int id,Bundle options) {
            ((Pocket)context.getApplicationContext()).widgets.draw();
        }
    }
    public static final class Pill extends Kind {}
    public static final class Inbox extends Kind {}
    public static final class Status extends Kind {}
    public static final class Limits extends Kind {
        static final String NEXT="dev.pipocket.app.NEXT_LIMITS";
        // A tap shows the next agent, without opening Sonic.
        @Override public void onReceive(Context context,Intent intent) {
            if(NEXT.equals(intent.getAction()))
                ((Pocket)context.getApplicationContext()).widgets.nextLimits(intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID,0));
            else super.onReceive(context,intent);
        }
        @Override public void onDeleted(Context context,int[] ids) {
            for(int id:ids) ((Pocket)context.getApplicationContext()).widgets.forgetLimits(id);
        }
    }
    public static final class Calendar extends Kind {}
    public static final class Camp extends Kind {}
}

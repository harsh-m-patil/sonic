package dev.pipocket.app;

import java.time.*;
import java.util.*;

// Plan limits and tokens for the home screen widgets, as the page last saw them.
// Time has passed since, so both are read against the clock. Needs no Android.
final class WidgetUsage {
    static final int WEEKS=13,LEVELS=4;
    private WidgetUsage() {}
    /** Percent of a limit that is left. A window that has reset since is whole again. */
    static int left(double used,long resets,long now) {
        if(resets!=0 && resets<=now || used<=0) return 100;
        // Only a limit that is reached reads as 0%, and only an unused one as 100%.
        return used>=100?0:(int)Math.min(99,Math.max(1,Math.round(100-used)));
    }
    /** 4.2M, as Settings → Usage writes it. */
    static String tokens(long count) {
        String[] units={"B","M","K"};double[] sizes={1e9,1e6,1e3};
        for(int i=0;i<3;i++) if(count>=sizes[i]*.9995) {
            double value=count/sizes[i];
            return String.format(Locale.ROOT,value<99.95?"%.1f":"%.0f",value).replaceAll("\\.0$","")+units[i];
        }
        return String.valueOf(count);
    }
    static long on(LocalDate day,LocalDate start,long[] days) {
        long at=day.toEpochDay()-start.toEpochDay();
        return at<0 || at>=days.length?0:days[(int)at];
    }
    /** A column per week, today's last: 0 for a day without use, up to LEVELS, and -1 for days to come. */
    static int[] levels(LocalDate start,long[] days,LocalDate today,DayOfWeek firstDay) {
        int[] out=new int[WEEKS*7];
        LocalDate first=today.minusDays(Math.floorMod(today.getDayOfWeek().getValue()-firstDay.getValue(),7)+(WEEKS-1)*7L);
        long max=1;
        for(int i=0;i<out.length;i++) max=Math.max(max,on(first.plusDays(i),start,days));
        for(int i=0;i<out.length;i++) {
            LocalDate day=first.plusDays(i);
            long n=on(day,start,days);
            out[i]=day.isAfter(today)?-1:n==0?0:(int)Math.ceil((double)n/max*LEVELS);
        }
        return out;
    }
}

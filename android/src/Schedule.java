package dev.pipocket.app;

import java.time.*;

// When a routine runs next. Plain Java, so the tests run it on the host.
final class Schedule {
    static final int MIN_INTERVAL_MINUTES=15;
    // Failed runs in a row before a routine pauses itself.
    static final int MAX_FAILURES=5;
    private static final long MINUTE=60000;

    // The first time after `after`, or 0 when there is none. `spec` is epoch
    // milliseconds (once), minutes (interval) or five cron fields (cron).
    // Intervals keep the beat of `anchor`, so a late run doesn't shift them.
    static long next(String type,String spec,long anchor,long after,ZoneId zone) {
        switch(type) {
            case "once": {
                long at=number(spec,"Pick a date and time.");
                return at>after?at:0;
            }
            case "interval": {
                long minutes=number(spec,"Enter how often to run.");
                if(minutes<MIN_INTERVAL_MINUTES || minutes>527040)
                    throw new IllegalArgumentException("Repeat every "+MIN_INTERVAL_MINUTES+" minutes or more, up to a year.");
                long step=minutes*MINUTE;
                return after<anchor?anchor:anchor+((after-anchor)/step+1)*step;
            }
            case "cron": return cron(spec,after,zone);
            default: throw new IllegalArgumentException("Choose a schedule.");
        }
    }
    // Wait longer after each failure: 15 minutes, 30, 1 hour, up to a day.
    static long backoff(int failures) {
        if(failures<=0) return 0;
        return Math.min(15*MINUTE<<Math.min(failures-1,10),24*60*MINUTE);
    }
    private static long number(String text,String problem) {
        try {return Long.parseLong(text.trim());}
        catch(NumberFormatException e) {throw new IllegalArgumentException(problem);}
    }
    private static long cron(String spec,long after,ZoneId zone) {
        String[] fields=spec.trim().split("\\s+");
        if(fields.length!=5) throw new IllegalArgumentException("Cron needs five fields: minute hour day month weekday.");
        long minutes=field(fields[0],0,59),hours=field(fields[1],0,23),days=field(fields[2],1,31),
            months=field(fields[3],1,12),weekdays=field(fields[4],0,7);
        if((weekdays&1L<<7)!=0) weekdays|=1; // Both 0 and 7 are Sunday.
        // As in cron: with both a day and a weekday given, either one matches.
        boolean anyDay=fields[2].startsWith("*"),anyWeekday=fields[4].startsWith("*");
        LocalDate date=Instant.ofEpochMilli(after).atZone(zone).toLocalDate();
        // Far enough to reach 29 February across a skipped leap year.
        for(int i=0;i<366*9;i++,date=date.plusDays(1)) {
            if((months&1L<<date.getMonthValue())==0) continue;
            boolean day=(days&1L<<date.getDayOfMonth())!=0,
                weekday=(weekdays&1L<<date.getDayOfWeek().getValue()%7)!=0;
            if(anyDay || anyWeekday?!(day && weekday):!(day || weekday)) continue;
            for(int hour=0;hour<24;hour++) {
                if((hours&1L<<hour)==0) continue;
                for(int minute=0;minute<60;minute++) {
                    if((minutes&1L<<minute)==0) continue;
                    long at=ZonedDateTime.of(date,LocalTime.of(hour,minute),zone).toInstant().toEpochMilli();
                    if(at>after) return at;
                }
            }
        }
        return 0;
    }
    // One cron field as a bit set: *, 5, 1-5, */15, 8-18/2 and lists of those.
    private static long field(String text,int min,int max) {
        String problem="Unsupported cron field: "+text;
        long bits=0;
        for(String part:text.split(",",-1)) {
            String[] step=part.split("/",-1);
            if(step.length>2) throw new IllegalArgumentException(problem);
            long every=step.length==2?number(step[1],problem):1;
            long from=min,to=max;
            if(!step[0].equals("*")) {
                String[] range=step[0].split("-",-1);
                if(range.length>2) throw new IllegalArgumentException(problem);
                from=number(range[0],problem);
                to=range.length==2?number(range[1],problem):step.length==2?max:from;
            }
            if(every<1 || from<min || to>max || from>to) throw new IllegalArgumentException(problem);
            for(long i=from;i<=to;i+=every) bits|=1L<<i;
        }
        return bits;
    }
}

package dev.pipocket.app;

import java.util.*;

// What the home screen widgets say. Nothing here needs Android, so a test can run it.
// Pocket reports what runs; the page adds names, and says which thread is open.
final class WidgetState {
    static final int QUIET=0,WORKING=1,WAITING=2,FINISHED=3,FAILED=4;
    static final class Task {
        final String title,harness,parent,project;final long time;
        Task(String title,String harness,String parent,String project,long time) {
            this.title=title;this.harness=harness;this.parent=parent;this.project=project;this.time=time;
        }
    }
    static final class Result {
        final Task task;final boolean failed;final long took;
        Result(Task task,boolean failed,long took) {this.task=task;this.failed=failed;this.took=took;}
    }
    /** A thread, and what it is doing. `since` is when a working one began. */
    static final class Row {
        final int mode;final String session;final Task task;
        long since;
        String note="",ask="";
        Row(int mode,String session,Task task) {this.mode=mode;this.session=session;this.task=task;}
    }
    private static final Task UNNAMED=new Task("New thread","","","",0);
    private final Map<String,Task> tasks=new HashMap<>();
    private final Map<String,String> asks=new HashMap<>();
    private final LinkedHashMap<String,Long> started=new LinkedHashMap<>(); // Oldest first.
    final LinkedHashMap<String,Result> results=new LinkedHashMap<>(); // Not opened yet, oldest first.
    private Map<String,Task> listed=Map.of(); // By the page, when it last told.
    private String open=""; // The thread it shows.

    void name(String session,Task task) {tasks.put(session,task);}
    String title(String session) {return tasks.getOrDefault(session,UNNAMED).title;}
    /** Everything the page lists. A result whose thread has left the list, by being archived, goes too. */
    void names(Map<String,Task> threads) {
        // One it never listed is new to it: a routine that ran while the page was closed.
        results.keySet().removeIf(session->listed.containsKey(session) && !threads.containsKey(session));
        listed=threads;
        tasks.keySet().retainAll(started.keySet());
        tasks.putAll(threads);
    }
    void open(String session,boolean visible) {open=session;if(visible) seen();}
    /** Sonic is on screen, so its open thread has been read. */
    void seen() {results.remove(open);}
    void begin(String session,long now) {started.putIfAbsent(session,now);results.remove(session);}
    void ask(String session,String what) {asks.put(session,what);}
    void end(String session,boolean failed,boolean stopped,boolean visible,long now) {
        Long since=started.remove(session);
        Task task=tasks.getOrDefault(session,UNNAMED);
        asks.remove(session);
        // A subagent reports to its parent, not to you.
        if(since==null || stopped || !task.parent.isEmpty() || visible && session.equals(open)) return;
        results.remove(session);results.put(session,new Result(task,failed,now-since));
    }
    void lost() {started.clear();asks.clear();}
    // Whether a notification shows all of a request, just as it is. Anything long is read in Sonic before it is
    // allowed, and so is text with characters that hide or reorder what is around them.
    static boolean readable(String text) {
        if(text.isEmpty() || text.length()>300 || text.split("\n",-1).length>6) return false;
        return text.codePoints().allMatch(c->c=='\n' || !Character.isISOControl(c) && Character.getType(c)!=Character.FORMAT
            && Character.getType(c)!=Character.LINE_SEPARATOR && Character.getType(c)!=Character.PARAGRAPH_SEPARATOR);
    }

    /** What matters most first: approvals, work, results, then your latest threads.
        `runs` is Pocket's: each live session, and whether it waits for approval. */
    List<Row> rows(Map<String,Boolean> runs) {
        List<Row> rows=new ArrayList<>(),working=new ArrayList<>(),done=new ArrayList<>(),rest=new ArrayList<>();
        for(var run:started.entrySet()) {
            String session=run.getKey();
            Task task=tasks.getOrDefault(session,UNNAMED);
            if(Boolean.TRUE.equals(runs.get(session))) {
                Row row=new Row(WAITING,session,task);
                row.note="Needs your approval";row.ask=asks.getOrDefault(session,"");rows.add(row);
            } else if(!started.containsKey(task.parent)) { // Otherwise it is part of its parent's work.
                Row row=new Row(WORKING,session,task);
                row.since=run.getValue();working.add(0,row);
            }
        }
        for(var entry:results.entrySet()) {
            Result result=entry.getValue();
            Row row=new Row(result.failed?FAILED:FINISHED,entry.getKey(),result.task);
            row.note=(result.failed?"Failed after ":"Finished in ")+clock(result.took);done.add(0,row);
        }
        for(var entry:listed.entrySet())
            if(entry.getValue().parent.isEmpty() && !started.containsKey(entry.getKey()) && !results.containsKey(entry.getKey()))
                rest.add(new Row(QUIET,entry.getKey(),entry.getValue()));
        rest.sort(Comparator.comparingLong(row->-row.task.time));
        rows.addAll(working);rows.addAll(done);rows.addAll(rest);
        return rows;
    }
    /** The state all of them add up to. A failure counts before results that went well. */
    static int mode(List<Row> rows) {
        int first=rows.isEmpty()?QUIET:rows.get(0).mode;
        return first==FINISHED && count(rows,FAILED)>0?FAILED:first;
    }
    static int count(List<Row> rows,int mode) {return (int)rows.stream().filter(row->row.mode==mode).count();}
    /** How many more there are like the first: results count together. */
    static String more(List<Row> rows) {
        int first=rows.get(0).mode,like=count(rows,first)+(first==FINISHED?count(rows,FAILED):first==FAILED?count(rows,FINISHED):0);
        return like<2?"":" · "+(like-1)+" more";
    }
    static String headline(List<Row> rows) {
        int mode=mode(rows),count=count(rows,mode);
        return mode==QUIET?"Nothing running":count+(mode==WORKING?" working":mode==FINISHED?" finished":mode==FAILED?" failed":count==1?" needs approval":" need approval");
    }
    /** 2:14 or 1:02:14. */
    static String clock(long ms) {
        long s=Math.max(0,ms)/1000;
        return s<3600?String.format(Locale.ROOT,"%d:%02d",s/60,s%60):String.format(Locale.ROOT,"%d:%02d:%02d",s/3600,s/60%60,s%60);
    }
}

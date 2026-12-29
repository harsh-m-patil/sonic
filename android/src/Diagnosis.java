package dev.pipocket.app;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.text.SimpleDateFormat;
import java.util.*;
import java.util.regex.*;

// A short event log the user can preview and share. It only ever holds our own
// fixed messages and recognised parts of error output, never the output itself:
// that can contain prompts, code, paths and keys. No Android APIs, so tests run it.
final class Diagnosis {
    private static final int LINES=200;
    private static final Pattern FRAME=Pattern.compile("^\\s*at ((?:async |new )?[A-Za-z_$][\\w$.<>]*) \\(.*?(\\d+):(\\d+)\\)+$");
    private static final Pattern NAME=Pattern.compile("^(?:Uncaught )?((?:[a-z]+\\.)*(?:[A-Z][A-Za-z]{0,60})?(?:Error|Exception))\\b");
    private static final Pattern CODE=Pattern.compile("\\b(ERR_[A-Z0-9_]+|SQLITE_[A-Z_]+|E(?:ACCES|ADDRINUSE|AGAIN|AI_AGAIN|CONNREFUSED|CONNRESET|EXIST|IO|MFILE|NOENT|NOMEM|NOSPC|NOTDIR|NOTFOUND|PERM|PIPE|ROFS|TIMEDOUT))\\b");
    private static final String[] PHRASES={"heap out of memory","Segmentation fault","CANNOT LINK EXECUTABLE","Illegal instruction"};

    // The safe part of one line of error output, or null if nothing is recognised.
    static String keep(String line) {
        Matcher frame=FRAME.matcher(line);
        if(frame.matches()) return "at "+frame.group(1)+" :"+frame.group(2)+":"+frame.group(3);
        Set<String> found=new LinkedHashSet<>();
        Matcher name=NAME.matcher(line);
        if(name.find()) found.add(name.group(1));
        Matcher code=CODE.matcher(line);
        while(code.find() && found.size()<4) found.add(code.group(1));
        for(String phrase:PHRASES) if(line.contains(phrase)) found.add(phrase);
        return found.isEmpty()?null:String.join(" ",found);
    }
    // Our failure messages are fixed text, some followed by an exception's own words.
    static String reason(String message) {
        int detail=message.indexOf(": ");
        return detail<0?message:message.substring(0,detail);
    }
    // Drains a child's error output. Long lines are cut, so one can't exhaust memory.
    static void drain(InputStream source,File log) {
        try(Reader reader=new BufferedReader(new InputStreamReader(source,StandardCharsets.UTF_8))) {
            StringBuilder line=new StringBuilder();
            String last=null;
            for(int c=reader.read();;c=reader.read()) {
                if(c!='\n' && c>=0) {
                    if(line.length()<1000) line.append((char)c);
                    continue;
                }
                String safe=keep(line.toString());
                if(safe!=null && !safe.equals(last)) add(log,last=safe);
                line.setLength(0);
                if(c<0) return;
            }
        } catch(IOException ignored) { /* The process is gone. */ }
    }
    static synchronized void add(File log,String event) {
        try {
            List<String> lines=new ArrayList<>(read(log));
            lines.add(new SimpleDateFormat("MM-dd HH:mm:ss",Locale.ROOT).format(new Date())+" "+event);
            Files.write(log.toPath(),lines.subList(Math.max(0,lines.size()-LINES),lines.size()),StandardCharsets.UTF_8);
        } catch(IOException ignored) { /* Diagnostics must never break the app. */ }
    }
    static synchronized List<String> read(File log) {
        try {return log.exists()?Files.readAllLines(log.toPath(),StandardCharsets.UTF_8):List.of();}
        catch(IOException e) {return List.of();}
    }
}

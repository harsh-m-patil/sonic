package dev.pipocket.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.media.*;
import android.os.Process;
import org.json.*;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;

// Speech recognition on this phone. One thread records, another recognizes, so slow recognition
// never loses audio. The page gets the words as they change and decides when to stop. Recordings
// stay in memory and are dropped as they are read.
final class Dictation {
    static final int PERMISSION=12;
    private static final int RATE=16000,STEP=RATE/10,MOST_STEPS=3,LONGEST=10*60*10; // Steps of 100 ms; 10 minutes.
    private static final short[] END={};
    private static final class Take {
        final int epoch;final String model,language;
        final BlockingQueue<short[]> audio=new LinkedBlockingQueue<>();
        volatile boolean stopped,discarded;
        Take(int epoch,String model,String language) {this.epoch=epoch;this.model=model;this.language=language;}
    }
    private final MainActivity activity;
    private final SpeechModels models;
    // Owns the loaded model. Kept for a minute, since one dictation often follows another.
    private final ScheduledExecutorService recognizer=Executors.newSingleThreadScheduledExecutor(work->new Thread(work,"Speech recognition"));
    private long loaded;
    private String loadedModel="";
    private ScheduledFuture<?> unloading;
    private Take take; // Main thread only.
    private volatile boolean downloading;

    Dictation(MainActivity activity) {
        this.activity=activity;
        try {
            models=new SpeechModels(activity.getAssets().open("speech-models.txt"),
                activity.getFilesDir().toPath().resolve("speech"),SpeechModels.SOURCE);
        } catch(IOException e) {throw new IllegalStateException(e);}
    }
    String models() {return models.json();}

    private void emit(JSONObject event) {
        activity.runOnUiThread(()->activity.emit(event.toString()));
    }
    private static JSONObject event(String kind,Object... fields) {
        try {
            JSONObject event=new JSONObject().put("kind",kind);
            for(int i=0;i<fields.length;i+=2) event.put((String)fields[i],fields[i+1]);
            return event;
        } catch(JSONException e) {throw new IllegalStateException(e);}
    }

    // Main thread, like stop, discard and permission.
    void start(int epoch,String model,String language) {
        discard();
        take=new Take(epoch,model,language);
        if(!models.ready(model)) {fail(take,"missing","");return;}
        if(activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED) record(take);
        else activity.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},PERMISSION);
    }
    void permission(boolean granted) {
        if(take==null) return;
        if(granted) record(take);else fail(take,"mic","");
    }
    /** Ends the recording. The words follow when the rest of it has been read. */
    void stop() {if(take!=null) take.stopped=true;}
    void discard() {
        if(take!=null) take.discarded=take.stopped=true;
        take=null;
    }
    void close() {
        discard();models.cancel();
        recognizer.execute(this::unload);recognizer.shutdown();
    }
    private void fail(Take take,String reason,String detail) {
        if(take.discarded) return;
        take.discarded=take.stopped=true;
        emit(event("dictation","epoch",take.epoch,"state","failed","reason",reason,"detail",detail));
    }

    private void record(Take take) {
        AudioRecord mic=null;
        try {
            // Two seconds, in case this thread is held up.
            int size=Math.max(AudioRecord.getMinBufferSize(RATE,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT),RATE*4);
            mic=new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION,RATE,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT,size);
            if(mic.getState()==AudioRecord.STATE_INITIALIZED) mic.startRecording();
            if(mic.getRecordingState()!=AudioRecord.RECORDSTATE_RECORDING) throw new IllegalStateException("Not recording");
        } catch(IllegalArgumentException | IllegalStateException | SecurityException e) {
            if(mic!=null) mic.release();
            fail(take,"busy","");return;
        }
        AudioRecord open=mic;
        emit(event("dictation","epoch",take.epoch,"state","listening"));
        new Thread(()->listen(take,open),"Speech recording").start();
        recognizer.execute(()->recognize(take));
    }
    private void listen(Take take,AudioRecord mic) {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO);
        try {
            for(int step=0;step<LONGEST && !take.stopped;step++) {
                short[] sound=new short[STEP];
                int count=0;
                while(count<STEP) {
                    int read=mic.read(sound,count,STEP-count);
                    if(read<=0) {take.stopped=true;break;}
                    count+=read;
                }
                if(count<STEP) sound=java.util.Arrays.copyOf(sound,count);
                if(count==0) break;
                take.audio.add(sound);
                double sum=0;
                for(short sample:sound) sum+=sample*(double)sample;
                // From about -55 dB, a quiet room, to -15 dB, close speech.
                double loud=20*Math.log10(Math.max(1,Math.sqrt(sum/count))/32768);
                if(!take.discarded) emit(event("dictation","epoch",take.epoch,"state","level",
                    "loud",Math.round(Math.max(0,Math.min(1,(loud+55)/40))*100)/100.0));
            }
        } finally {
            mic.release();
            take.audio.add(END);
        }
    }

    private void unload() {
        if(loaded!=0) Speech.unload(loaded);
        loaded=0;loadedModel="";
    }
    private void recognize(Take take) {
        if(take.discarded) return;
        if(unloading!=null) unloading.cancel(false);
        long session=0;
        try {
            if(!loadedModel.equals(take.model)) {
                unload();
                loaded=Speech.load(models.file(take.model),models.vad());
                loadedModel=take.model;
            }
            session=Speech.open(loaded,take.language);
            Transcript text=new Transcript();
            short[] batch=new short[STEP*MOST_STEPS];
            double heard=0;
            for(boolean ended=false;!ended && !take.discarded;) {
                int count=0;
                short[] next=take.audio.take();
                while(next!=null) {
                    if(next==END) {ended=true;break;}
                    System.arraycopy(next,0,batch,count,next.length);
                    count+=next.length;
                    next=count+STEP<=batch.length?take.audio.poll():null;
                }
                if(count==0) continue;
                heard+=count/(double)RATE;
                text.add(Speech.push(session,batch,count));
                if(!ended && !take.discarded) emit(event("dictation","epoch",take.epoch,"state","words",
                    "text",text.settled(),"tail",text.open(),"quiet",Math.max(0,heard-text.lastWord())));
            }
            if(take.discarded) return;
            text.add(Speech.finish(session));
            emit(event("dictation","epoch",take.epoch,"state","done","text",text.whole()));
        } catch(InterruptedException e) {Thread.currentThread().interrupt();}
        catch(IllegalStateException | JSONException e) {
            android.util.Log.e("Sonic","Speech recognition",e);
            fail(take,"broken",String.valueOf(e.getMessage()));
        } catch(LinkageError e) {
            android.util.Log.e("Sonic","Speech recognition",e);
            fail(take,"unsupported","");
        } finally {
            if(session!=0) Speech.close(session);
            if(loaded!=0) unloading=recognizer.isShutdown()?null:recognizer.schedule(this::unload,60,TimeUnit.SECONDS);
        }
    }

    // The events of tinyasr.h, as text.
    private static final class Transcript {
        private final StringBuilder settled=new StringBuilder();
        private String open="";
        private double lastWord;
        private static void append(StringBuilder text,JSONArray words) throws JSONException {
            for(int i=0;i<words.length();i++) {
                JSONObject word=words.getJSONObject(i);
                String value=word.getString("text");
                if(text.length()>0 && !word.optBoolean("join")) text.append(' ');
                text.append(value);
            }
        }
        private void reached(JSONArray words) throws JSONException {
            if(words.length()>0) lastWord=Math.max(lastWord,words.getJSONObject(words.length()-1).getDouble("end"));
        }
        void add(byte[] json) throws JSONException {
            JSONArray events=new JSONArray(new String(json,StandardCharsets.UTF_8));
            for(int i=0;i<events.length();i++) {
                JSONObject event=events.getJSONObject(i);
                String type=event.getString("type");
                if(type.equals("commit") || type.equals("replace")) {
                    if(type.equals("replace")) settled.setLength(0);
                    append(settled,event.getJSONArray("words"));reached(event.getJSONArray("words"));
                    open="";
                } else if(type.equals("partial")) {
                    // Starts from what is settled, so a word that joins the last one still does.
                    StringBuilder next=new StringBuilder(settled.length()>0?settled.substring(settled.length()-1):"");
                    int from=next.length();
                    for(String part:new String[]{"open","tail"}) {
                        append(next,event.getJSONArray(part));reached(event.getJSONArray(part));
                    }
                    open=next.substring(from);
                }
            }
        }
        String settled() {return settled.toString();}
        String open() {return open;}
        double lastWord() {return lastWord;}
        // TinyASR writes "..." where a sentence was cut off. In a draft that is only in the way.
        String whole() {return (settled+open).trim().replaceFirst("\\s*(\\.\\.\\.|…)$","");}
    }

    void download(String model) {
        if(downloading) return;
        downloading=true;models.prepare();
        new Thread(()->{
            String error="";
            boolean cancelled=false;
            try {
                models.download(model,percent->emit(event("speech_model","id",model,"percent",percent)));
                // A model that is in use may just have been replaced.
                recognizer.execute(()->{if(loadedModel.equals(model)) unload();});
            } catch(SpeechModels.Cancelled e) {cancelled=true;}
            catch(SpeechModels.Problem e) {error=e.getMessage();}
            catch(IOException | RuntimeException e) {
                android.util.Log.e("Sonic","Speech model",e);
                error="Check your connection and try again.";
            }
            downloading=false;
            emit(event("speech_model","id",model,"done",true,"cancelled",cancelled,"error",error));
        },"Speech model").start();
    }
    void cancelDownload() {models.cancel();}
    void delete(String model) {
        recognizer.execute(()->{
            String error="";
            // The page asks first, but doesn't know of a download from before it was reloaded.
            if(downloading) error="Wait for the download to finish before deleting.";
            else try {
                if(loadedModel.equals(model)) unload();
                models.delete(model);
            } catch(IOException | RuntimeException e) {error="Could not delete it. Try again.";}
            emit(event("speech_model","id",model,"done",true,"error",error));
        });
    }
}

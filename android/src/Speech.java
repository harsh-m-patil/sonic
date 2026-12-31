package dev.pipocket.app;

// TinyASR, through android/native/speech.c. Use a model and its sessions from one thread.
// load and open throw IllegalStateException with the reason. push and finish return the events
// described in tinyasr.h, as UTF-8 JSON.
final class Speech {
    static {System.loadLibrary("sonicspeech");}
    private Speech() {}
    static native long load(String model,String vad);
    static native void unload(long models);
    static native long open(long models,String language);
    static native byte[] push(long session,short[] audio,int count);
    static native byte[] finish(long session);
    static native void close(long session);
}

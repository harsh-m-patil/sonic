package dev.pipocket.app;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.zip.GZIPInputStream;

// The speech models: which exist (assets/speech-models.txt), which are on this phone, and getting
// or deleting them. A model appears under its own name only once its checksum matched.
// No Android classes, so tests/speech.test.cjs can run it.
final class SpeechModels {
    static final String SOURCE="https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models/";
    private static final String VAD="silero_vad.onnx"; // Finds the speech. Every model needs it.
    interface Progress {void at(int percent);}
    /** Its message is for the user. */
    static final class Problem extends IOException {Problem(String message) {super(message);}}
    static final class Cancelled extends IOException {Cancelled() {super("Cancelled");}}
    private static final class Model {
        String id,sha;long bytes;List<String> languages;
        String file() {return id.equals(VAD)?VAD:id+".tzf";}
    }
    private final Map<String,Model> models=new LinkedHashMap<>();
    private final Path folder;
    private final String source;
    private volatile boolean cancelled;

    SpeechModels(InputStream list,Path folder,String source) throws IOException {
        this.folder=folder;this.source=source;
        for(String line:new String(list.readAllBytes(),StandardCharsets.UTF_8).split("\n")) {
            if(line.isEmpty() || line.startsWith("#")) continue;
            String[] f=line.split(" ");
            Model model=new Model();
            model.id=f[0];model.bytes=Long.parseLong(f[1]);model.sha=f[2];
            model.languages=Arrays.asList(f).subList(3,f.length);
            models.put(model.id,model);
        }
    }
    private Path path(Model model) {return folder.resolve(model.file());}
    private boolean has(Model model) {return Files.isRegularFile(path(model));}
    private Model model(String id) {
        Model model=models.get(id);
        if(model==null || id.equals(VAD)) throw new IllegalArgumentException("Unknown model "+id);
        return model;
    }
    boolean ready(String id) {return models.containsKey(id) && has(model(id)) && has(models.get(VAD));}
    String file(String id) {return path(model(id)).toString();}
    String vad() {return path(models.get(VAD)).toString();}

    /** What the page lists. `extra` is what the first download adds. */
    String json() {
        StringBuilder out=new StringBuilder("{\"extra\":").append(has(models.get(VAD))?0:models.get(VAD).bytes).append(",\"models\":[");
        String comma="";
        for(Model model:models.values()) {
            if(model.id.equals(VAD)) continue;
            // Ids and codes come from our own list and need no escaping.
            out.append(comma).append("{\"id\":\"").append(model.id).append("\",\"bytes\":").append(model.bytes)
                .append(",\"ready\":").append(ready(model.id)).append(",\"languages\":[\"")
                .append(String.join("\",\"",model.languages)).append("\"]}");
            comma=",";
        }
        return out.append("]}").toString();
    }
    void delete(String id) throws IOException {
        Files.deleteIfExists(path(model(id)));
        for(Model other:models.values()) if(!other.id.equals(VAD) && has(other)) return;
        Files.deleteIfExists(path(models.get(VAD)));
    }
    void cancel() {cancelled=true;}
    /** Call before download, so a cancel that comes first still counts. */
    void prepare() {cancelled=false;}

    /** Gets a model and what it needs. Asking for one that is here replaces it, since it may be damaged. */
    void download(String id,Progress progress) throws IOException {
        Model model=model(id),vad=models.get(VAD);
        List<Model> wanted=new ArrayList<>();
        if(!has(vad) || has(model)) wanted.add(vad);
        wanted.add(model);
        long total=0,done=0;
        for(Model next:wanted) total+=next.bytes;
        Files.createDirectories(folder);
        // Unpacked beside the old copy.
        if(folder.toFile().getUsableSpace()<total*3) throw new Problem("Not enough storage. Free up "+(total*3/1000000)+" MB and try again.");
        for(Model next:wanted) {fetch(next,done,total,progress);done+=next.bytes;}
    }
    private void fetch(Model model,long before,long total,Progress progress) throws IOException {
        Path part=folder.resolve(model.file()+".part");
        URLConnection link=new URL(source+model.file()+".gz").openConnection();
        link.setConnectTimeout(20000);link.setReadTimeout(30000);
        link.setRequestProperty("Accept-Encoding","identity"); // The file is already compressed.
        try {
            if(link instanceof HttpURLConnection && ((HttpURLConnection)link).getResponseCode()!=200)
                throw new Problem("The download server answered "+((HttpURLConnection)link).getResponseCode()+". Try again later.");
            MessageDigest digest=MessageDigest.getInstance("SHA-256");
            try(InputStream raw=link.getInputStream();OutputStream out=Files.newOutputStream(part)) {
                InputStream counted=new FilterInputStream(raw) {
                    long read;int shown=-1;
                    @Override public int read() throws IOException {
                        byte[] one=new byte[1];
                        return read(one,0,1)<0?-1:one[0] & 255;
                    }
                    @Override public int read(byte[] data,int at,int most) throws IOException {
                        if(cancelled) throw new Cancelled();
                        int count=super.read(data,at,most);
                        if(count<0) return count;
                        digest.update(data,at,count);read+=count;
                        if(read>model.bytes) throw new Problem("The download was damaged. Try again.");
                        int percent=(int)((before+read)*100/total);
                        if(percent!=shown) progress.at(shown=percent);
                        return count;
                    }
                };
                byte[] buffer=new byte[1<<16];
                InputStream plain=new GZIPInputStream(counted,buffer.length);
                long size=0;
                for(int count;(count=plain.read(buffer))>=0;) {
                    size+=count;
                    if(size>model.bytes*4) throw new Problem("The download was damaged. Try again.");
                    out.write(buffer,0,count);
                }
                while(counted.read(buffer,0,buffer.length)>=0) {} // The checksum covers the whole file.
            }
            StringBuilder sha=new StringBuilder();
            for(byte b:digest.digest()) sha.append(String.format("%02x",b));
            if(!sha.toString().equals(model.sha)) throw new Problem("The download was damaged. Try again.");
            Files.move(part,path(model),StandardCopyOption.REPLACE_EXISTING);
        } catch(NoSuchAlgorithmException e) {throw new IOException(e);}
        catch(java.util.zip.ZipException | EOFException e) {throw new Problem("The download was damaged. Try again.");}
        finally {
            Files.deleteIfExists(part);
            if(link instanceof HttpURLConnection) ((HttpURLConnection)link).disconnect();
        }
    }
}

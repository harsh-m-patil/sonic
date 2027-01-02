package dev.pipocket.app;

import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.security.*;
import java.util.function.IntConsumer;

// Downloads a release's APK. It gets its name, its checksum, only once that matched; until then an
// interrupted download goes on where it stopped. No Android classes, so tests/update.test.cjs can run it.
final class UpdateFile {
    /** Its message is for the user. */
    static final class Problem extends IOException {Problem(String message) {super(message);}}
    private static final int MOST=300_000_000;
    final Path folder;

    UpdateFile(Path folder) {this.folder=folder;}
    static boolean valid(String source,String url,String sha,long bytes) {
        return url.startsWith(source) && url.substring(source.length()).matches("v?[0-9][\\w.-]*/Sonic\\.apk") &&
            sha.matches("[0-9a-f]{64}") && bytes>0 && bytes<=MOST;
    }
    Path path(String sha) {return folder.resolve(sha+".apk");}
    boolean ready(String sha) {return Files.isRegularFile(path(sha));}
    /** Leaves only the files of this release, or none. */
    void clear(String keep) {
        File[] files=folder.toFile().listFiles();
        if(files!=null) for(File file:files) if(keep.isEmpty() || !file.getName().startsWith(keep)) file.delete();
    }
    void download(String url,String sha,long bytes,IntConsumer progress) throws IOException {
        if(ready(sha)) return;
        Files.createDirectories(folder);clear(sha);
        // Android copies it once more to install it.
        if(folder.toFile().getUsableSpace()<bytes*3) throw new Problem("Not enough storage. Free up "+(bytes*3/1000000)+" MB and try again.");
        Path part=folder.resolve(sha+".part");
        long have=Files.exists(part)?Files.size(part):0;
        if(have>bytes) {Files.delete(part);have=0;}
        if(have<bytes) fetch(url,part,have,bytes,progress);
        if(!sha.equals(checksum(part))) {
            Files.deleteIfExists(part);throw new Problem("The download was damaged. Try again.");
        }
        Files.move(part,path(sha),StandardCopyOption.REPLACE_EXISTING);
    }
    private static void fetch(String url,Path part,long have,long bytes,IntConsumer progress) throws IOException {
        HttpURLConnection link=(HttpURLConnection)new URL(url).openConnection();
        link.setConnectTimeout(20000);link.setReadTimeout(30000);
        link.setRequestProperty("User-Agent","Sonic");link.setRequestProperty("Accept-Encoding","identity");
        if(have>0) link.setRequestProperty("Range","bytes="+have+"-");
        try {
            int status=link.getResponseCode();
            if(status!=200 && status!=206) throw new Problem("GitHub answered "+status+". Try again later.");
            boolean resumed=status==206 && have>0 && String.valueOf(link.getHeaderField("Content-Range")).startsWith("bytes "+have+"-");
            if(status==206 && !resumed) throw new Problem("The download was damaged. Try again.");
            long size=resumed?have:0;int shown=-1;
            try(InputStream in=link.getInputStream();OutputStream out=resumed?Files.newOutputStream(part,StandardOpenOption.APPEND):Files.newOutputStream(part)) {
                byte[] buffer=new byte[1<<16];
                for(int count;(count=in.read(buffer))>=0;) {
                    size+=count;
                    if(size>bytes) break; // The checksum won't match.
                    out.write(buffer,0,count);
                    int percent=(int)(size*100/bytes);
                    if(percent!=shown) progress.accept(shown=percent);
                }
            }
            if(size<bytes) throw new IOException("Cut short");
        } finally {link.disconnect();}
    }
    private static String checksum(Path file) throws IOException {
        try(InputStream in=Files.newInputStream(file)) {
            MessageDigest digest=MessageDigest.getInstance("SHA-256");
            byte[] buffer=new byte[1<<16];
            for(int count;(count=in.read(buffer))>=0;) digest.update(buffer,0,count);
            StringBuilder sha=new StringBuilder();
            for(byte b:digest.digest()) sha.append(String.format("%02x",b));
            return sha.toString();
        } catch(NoSuchAlgorithmException e) {throw new IOException(e);}
    }
}

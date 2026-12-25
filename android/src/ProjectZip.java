package dev.pipocket.app;

import java.io.*;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.zip.*;

// Source snapshots, not full backups. Never restore Git config/hooks, permissions
// or links from an archive. Count actual inflated bytes, including skipped files.
final class ProjectZip {
    private int entries=10000;
    private long bytes=128L*1024*1024;
    private final byte[] buffer=new byte[32768];
    private boolean include(String name) throws IOException {
        if(--entries<0 || name.length()>1024 || name.contains("\\") || name.startsWith("/") || name.isEmpty())
            throw new IOException("Invalid or oversized archive");
        String[] parts=name.split("/");
        if(parts.length>64) throw new IOException("Too many folders");
        boolean keep=true;
        for(String part:parts) {
            if(part.isEmpty() || part.equals(".") || part.equals("..")) throw new IOException("Invalid filename");
            if(part.equalsIgnoreCase(".git") || part.equals("node_modules")) keep=false;
        }
        return keep;
    }
    private void copy(InputStream in,OutputStream out) throws IOException {
        int n;
        while((n=in.read(buffer))!=-1) {
            bytes-=n;
            if(bytes<0) throw new IOException("Archive too large");
            if(out!=null) out.write(buffer,0,n);
        }
    }
    // staging must be a new, empty directory outside Projects.
    void read(InputStream in,Path staging) throws IOException {
        boolean files=false;
        try(ZipInputStream zip=new ZipInputStream(new BufferedInputStream(in))) {
            ZipEntry entry;
            while((entry=zip.getNextEntry())!=null) {
                String name=entry.getName();
                if(!include(name)) {copy(zip,null);continue;}
                Path dest=staging.resolve(name).normalize();
                if(!dest.startsWith(staging)) throw new IOException("Invalid path");
                if(entry.isDirectory()) {Files.createDirectories(dest);copy(zip,null);continue;}
                Files.createDirectories(dest.getParent());
                try(OutputStream file=Files.newOutputStream(dest,StandardOpenOption.CREATE_NEW)) {copy(zip,file);}
                files=true;
            }
        }
        if(!files) throw new IOException("No project files");
    }
    void write(Path project,OutputStream out) throws IOException {
        try(ZipOutputStream zip=new ZipOutputStream(new BufferedOutputStream(out))) {
            Files.walkFileTree(project,new SimpleFileVisitor<Path>() {
                @Override public FileVisitResult preVisitDirectory(Path dir,BasicFileAttributes attr) throws IOException {
                    if(!dir.equals(project)) {
                        String name=project.relativize(dir)+"/";
                        if(!include(name)) return FileVisitResult.SKIP_SUBTREE;
                        zip.putNextEntry(new ZipEntry(name));zip.closeEntry();
                    }
                    return FileVisitResult.CONTINUE;
                }
                @Override public FileVisitResult visitFile(Path file,BasicFileAttributes attr) throws IOException {
                    String name=project.relativize(file).toString();
                    if(!attr.isRegularFile() || !include(name)) return FileVisitResult.CONTINUE;
                    if(!file.toRealPath().startsWith(project)) throw new IOException("File moved");
                    zip.putNextEntry(new ZipEntry(name));
                    try(InputStream in=Files.newInputStream(file,LinkOption.NOFOLLOW_LINKS)) {copy(in,zip);}
                    zip.closeEntry();
                    return FileVisitResult.CONTINUE;
                }
            });
        }
    }
}

package dev.pipocket.app;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.zip.*;

// Shared by the Android launcher and the APK smoke test. Only the Android
// package manager installs executable code; the cache holds data and links.
final class EmbeddedRuntime {
    private static void unpack(InputStream source,Path staging) throws IOException {
        try(ZipInputStream zip=new ZipInputStream(new BufferedInputStream(source,65536))) {
            ZipEntry entry;
            byte[] buffer=new byte[32768];
            while((entry=zip.getNextEntry())!=null) {
                if(entry.isDirectory()) continue;
                Path dest=staging.resolve(entry.getName()).normalize();
                if(!dest.startsWith(staging)) throw new IOException("Invalid runtime path");
                Files.createDirectories(dest.getParent());
                try(OutputStream file=new BufferedOutputStream(Files.newOutputStream(dest,StandardOpenOption.CREATE_NEW))) {
                    int n;
                    while((n=zip.read(buffer))!=-1) file.write(buffer,0,n);
                }
            }
        }
    }
    static synchronized Path install(File cache,File nativeDir,String id,InputStream source) throws IOException {
        if(!id.matches("[a-f0-9]{64}")) throw new IOException("Invalid runtime version");
        Path libs=nativeDir.toPath();
        Path dir=cache.toPath().resolve("sonic-"+id+"-"+Integer.toHexString(libs.hashCode()));
        if(!Files.exists(dir,LinkOption.NOFOLLOW_LINKS)) {
            // Never publish a partial install. Android invalidates codeCacheDir on update.
            Path staging=Files.createTempDirectory(cache.toPath(),"install-");
            unpack(source,staging);
            Properties links=new Properties();
            try(InputStream input=Files.newInputStream(staging.resolve("links.properties"))) {links.load(input);}
            Files.createDirectories(staging.resolve("bin"));Files.createDirectories(staging.resolve("lib"));
            for(String alias:links.stringPropertyNames()) {
                String name=links.getProperty(alias);
                if(!alias.matches("(bin|lib)/[a-zA-Z0-9_+.-]+") || !name.matches("libsonic_[0-9]+\\.so"))
                    throw new IOException("Invalid runtime link");
                Path target=libs.resolve(name);
                if(!Files.isRegularFile(target)) throw new IOException("Missing native tool: "+name+". Reinstall the ARM64 APK.");
                Files.createSymbolicLink(staging.resolve(alias),target);
            }
            Files.move(staging,dir,StandardCopyOption.ATOMIC_MOVE);
        }
        Path node=dir.resolve("bin/node");
        if(!Files.isExecutable(node) || !node.toRealPath().getParent().equals(libs.toRealPath()))
            throw new IOException("Android could not load the bundled Node runtime.");
        return dir;
    }
    static ProcessBuilder process(Path runtime,File home,File tmp,String program,String... args) throws IOException {
        List<String> command=new ArrayList<>(List.of(runtime+"/bin/node","--no-warnings","-e",program));
        Collections.addAll(command,args);
        return tool(runtime,home,tmp,command.toArray(new String[0]));
    }
    static ProcessBuilder tool(Path runtime,File home,File tmp,String... command) throws IOException {
        Files.createDirectories(home.toPath());Files.createDirectories(tmp.toPath());
        String bin=runtime+"/bin", cert=runtime+"/cert.pem";
        ProcessBuilder process=new ProcessBuilder(command);
        process.directory(home);
        Map<String,String> env=process.environment();
        env.clear();
        env.put("HOME",home.toString());env.put("TMPDIR",tmp.toString());env.put("LANG","C.UTF-8");
        env.put("ANDROID_ROOT","/system");env.put("ANDROID_DATA","/data");
        env.put("PREFIX",runtime.toString());env.put("LD_LIBRARY_PATH",runtime+"/lib");
        env.put("PATH",bin+":/system/bin");env.put("SHELL",bin+"/bash");env.put("BASH_ENV",runtime+"/bash-env");
        env.put("GIT_EXEC_PATH",bin);env.put("GIT_CONFIG_NOSYSTEM","1");env.put("GIT_TERMINAL_PROMPT","0");
        env.put("GIT_SSL_CAINFO",cert);env.put("SSL_CERT_FILE",cert);env.put("CURL_CA_BUNDLE",cert);
        env.put("NODE_EXTRA_CA_CERTS",cert);env.put("npm_config_script_shell",bin+"/bash");
        env.put("npm_config_prefix",home+"/.npm-global");env.put("npm_config_ignore_scripts","true");
        env.put("SONIC_EMBEDDED","1");env.put("SONIC_RUNTIME",runtime.toString());env.put("PI_OFFLINE","1");
        return process;
    }
}

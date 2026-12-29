package dev.pipocket.app;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.zip.*;
import static java.nio.charset.StandardCharsets.UTF_8;

// Host-side test on ARM64 Android. Exercise the APK's files and the same
// installer/environment as Pocket, not binaries or node_modules on PATH.
public final class Smoke {
    private static void run(ProcessBuilder builder) throws Exception {
        Process child=builder.inheritIO().start();
        if(child.waitFor()!=0) throw new IOException("Runtime check failed");
    }
    private static void archives(Path base) throws Exception {
        Path source=Files.createDirectory(base.resolve("sample"));
        Files.writeString(source.resolve("main.js"),"test");
        Files.createDirectories(source.resolve(".git/hooks"));
        Files.createSymbolicLink(source.resolve("escape"),base);
        ByteArrayOutputStream out=new ByteArrayOutputStream();
        new ProjectZip().write(source,out);
        Path copy=Files.createDirectory(base.resolve("copy"));
        new ProjectZip().read(new ByteArrayInputStream(out.toByteArray()),copy);
        if(!Files.readString(copy.resolve("main.js")).equals("test") || Files.exists(copy.resolve("escape")) || Files.exists(copy.resolve(".git")))
            throw new AssertionError("Unexpected snapshot");
        for(String name:new String[]{"../outside","/absolute","child/../../outside","bad\\\\name","main.js"}) {
            out.reset();
            try(ZipOutputStream zip=new ZipOutputStream(out)) {zip.putNextEntry(new ZipEntry(name));zip.write(1);}
            try {new ProjectZip().read(new ByteArrayInputStream(out.toByteArray()),copy);throw new AssertionError("Accepted "+name);}
            catch(IOException expected) {}
        }
        System.out.println("ZIP export, import and invalid path checks OK");
    }
    public static void main(String[] args) throws Exception {
        Path base=Path.of(args[1]).toAbsolutePath();
        archives(base);
        File home=base.resolve("home").toFile(),tmp=base.resolve("tmp").toFile();
        Path libs=Files.createDirectory(base.resolve("native"));
        Path runtime;
        try(ZipFile apk=new ZipFile(args[0])) {
            for(ZipEntry entry:Collections.list(apk.entries())) {
                if(entry.getName().matches("lib/arm64-v8a/libsonic_[0-9]+\\.so")) {
                    Path file=libs.resolve(Path.of(entry.getName()).getFileName());
                    try(InputStream in=apk.getInputStream(entry)) {Files.copy(in,file);}
                    if(!file.toFile().setExecutable(true)) throw new IOException("Can't run "+file);
                }
            }
            String id=new String(apk.getInputStream(apk.getEntry("assets/runtime.id")).readAllBytes(),UTF_8);
            runtime=EmbeddedRuntime.install(base.toFile(),libs.toFile(),id,apk.getInputStream(apk.getEntry("assets/runtime.zip")));
            if(!runtime.equals(EmbeddedRuntime.install(base.toFile(),libs.toFile(),id,InputStream.nullInputStream())))
                throw new IOException("Cache not reused");
            Path assets=Files.createDirectories(base.resolve("android/assets"));
            for(ZipEntry entry:Collections.list(apk.entries())) { // The tests read the bridge sources.
                if(!entry.getName().matches("assets/([^/]+\\.cjs|fuzzy\\.js|runtime-files\\.txt)")) continue;
                try(InputStream in=apk.getInputStream(entry)) {Files.copy(in,base.resolve("android").resolve(entry.getName()));}
            }
        }
        String check="""
            const fs=require('node:fs'), cp=require('node:child_process');
            const maps=fs.readFileSync('/proc/self/maps','utf8');
            if(maps.includes('/com.termux/files/usr/lib/')) throw Error('Loaded libraries from Termux');
            new (require('node:sqlite').DatabaseSync)(':memory:').close();
            console.log('Node',process.version,'SQLite OK');
            cp.execFileSync('bash',['-ec',`bash --version | head -1; git --version; rg --version; fd --version; curl --version; npm --version
              printf 'Hello' > test.txt; test "$(cat test.txt)" = Hello
              git init --template= .; git add test.txt; git status --short
              test -x "$GIT_EXEC_PATH/git-remote-https"`],{stdio:'inherit'});
            """;
        run(EmbeddedRuntime.process(runtime,home,tmp,check));
        Path test=Files.createDirectory(base.resolve("tests")).resolve("bridge.test.cjs");
        Files.copy(Path.of("tests/bridge.test.cjs"),test);
        ProcessBuilder tests=EmbeddedRuntime.process(runtime,home,tmp,"");
        tests.command(tests.command().get(0),"--test","--test-name-pattern=^embedded:",test.toString());
        run(tests);
    }
}

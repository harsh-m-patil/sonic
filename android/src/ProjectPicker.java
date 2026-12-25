package dev.pipocket.app;

import android.app.*;
import android.content.*;
import android.net.Uri;
import android.widget.Toast;
import java.io.*;
import java.nio.file.*;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

// Only user-selected content URIs cross the Android document boundary.
final class ProjectPicker {
    static final int PICK=11;
    private final MainActivity activity;
    private String id,source;
    ProjectPicker(MainActivity activity) {this.activity=activity;}
    private void toast(String message) {Toast.makeText(activity,message,Toast.LENGTH_LONG).show();}
    private void reply(String request,String cwd,String error) {
        activity.emit("{\"kind\":\"createProject\",\"id\":"+JSONObject.quote(request)+",\"cwd\":"+JSONObject.quote(cwd)+",\"error\":"+JSONObject.quote(error)+"}");
    }
    void pick(String request,String value) {
        boolean importing=request!=null;
        if(source!=null || ((Pocket)activity.getApplication()).running()) {
            String problem="Wait for active tasks and transfers to finish first.";
            if(importing) reply(request,"",problem);else toast(problem);
            return;
        }
        if(importing && (!value.matches("[\\p{L}\\p{N}_][\\p{L}\\p{M}\\p{N} _.-]{0,79}") || value.endsWith(".") || value.endsWith(" "))) {
            reply(request,"","Choose a project name starting with a letter, number or underscore.");return;
        }
        id=request;source=value;
        Intent intent=new Intent(importing?Intent.ACTION_OPEN_DOCUMENT:Intent.ACTION_CREATE_DOCUMENT)
            .setType("application/zip").addCategory(Intent.CATEGORY_OPENABLE);
        if(!importing) intent.putExtra(Intent.EXTRA_TITLE,new File(value).getName()+".zip");
        try {activity.startActivityForResult(intent,PICK);}
        catch(ActivityNotFoundException | SecurityException e) {finish("","No file picker available.");}
    }
    private void finish(String path,String error) {
        if(id!=null) reply(id,path,error);else toast(error.isEmpty()?"Project ZIP saved.":error);
        id=source=null;
    }
    void result(int code,Intent data) {
        if(source==null) return;
        Uri uri=data!=null?data.getData():null;
        if(code!=Activity.RESULT_OK || uri==null || !"content".equals(uri.getScheme())) {finish("","Transfer cancelled.");return;}
        new Thread(()->{
            try {
                Path home=activity.getFilesDir().toPath().toRealPath().resolve("home"),root=home.resolve("Projects");
                if(!root.toRealPath().equals(root)) throw new IOException();
                Path project=id==null?new File(source).toPath().toRealPath():root.resolve(source);
                if(project.equals(root) || !project.startsWith(root)) throw new IOException();
                if(id!=null) {
                    if(Files.exists(project,LinkOption.NOFOLLOW_LINKS)) throw new FileAlreadyExistsException(source);
                    load(uri,project,home);
                } else {
                    if(!Files.isDirectory(project)) throw new IOException();
                    try(OutputStream out=activity.getContentResolver().openOutputStream(uri,"wt")) {
                        if(out==null) throw new IOException();
                        new ProjectZip().write(project,out);
                    }
                }
                activity.runOnUiThread(()->finish(project.toString(),""));
            } catch(IOException | InterruptedException | RuntimeException e) {
                String msg=e instanceof FileAlreadyExistsException?"Project name or ZIP entry already exists.":
                    "ZIP transfer failed. Check storage, filenames and the 128 MiB / 10,000 entry limit.";
                activity.runOnUiThread(()->finish("",msg));
            }
        },"Project ZIP").start();
    }
    private void load(Uri uri,Path project,Path home) throws IOException,InterruptedException {
        File cache=activity.getCacheDir();
        // Incomplete transfers stay in disposable cache, never in a user's project.
        Path stage=Files.createTempDirectory(cache.toPath(),"import-");
        try(InputStream in=activity.getContentResolver().openInputStream(uri)) {
            if(in==null) throw new IOException();
            new ProjectZip().read(in,stage);
        }
        Path runtime=((Pocket)activity.getApplication()).runtime;
        ProcessBuilder init=EmbeddedRuntime.tool(runtime,home.toFile(),cache,runtime+"/bin/git","init","-q","--template=",".");
        init.environment().put("GIT_CONFIG_GLOBAL","/dev/null");
        Process git=init.directory(stage.toFile()).start();
        if(!git.waitFor(10,TimeUnit.SECONDS)) {git.destroyForcibly();throw new IOException();}
        if(git.exitValue()!=0) throw new IOException();
        Files.move(stage,project); // no REPLACE_EXISTING
    }
}

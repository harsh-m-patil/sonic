package dev.pipocket.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.*;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.RectF;
import android.os.*;
import android.util.Base64;
import android.view.View;
import android.widget.RemoteViews;
import org.json.*;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.function.Consumer;

// Widgets that agents make. Each design is a page with a name; publishing the name again
// replaces it wherever it is on the home screen. Main thread only, but for list().
final class CustomWidgets {
    private static final int DESIGNS=30,WAIT=2000;
    private final Pocket app;
    private final Widgets widgets;
    private final SharedPreferences store;
    private final File pages;
    private final Handler main=new Handler(Looper.getMainLooper());
    // Each picture takes a WebView, so they are drawn one after another.
    private final LinkedHashSet<Integer> waiting=new LinkedHashSet<>();
    private final Map<Integer,String> drawn=new HashMap<>(); // What each one showed, to skip drawing it again.
    private final List<Runnable> idle=new ArrayList<>();
    private boolean drawing;
    private boolean soon;
    private final Runnable update=()->{soon=false;queue(false);};

    CustomWidgets(Pocket app,Widgets widgets) {
        this.app=app;this.widgets=widgets;
        store=app.getSharedPreferences("custom_widgets",Context.MODE_PRIVATE);
        pages=new File(app.getFilesDir(),"widgets");
    }
    /** [{name, title, size, placed}], newest first. */
    String list() {
        JSONArray out=new JSONArray();
        try {
            JSONObject all=designs();
            List<String> names=new ArrayList<>();
            all.keys().forEachRemaining(names::add);
            names.sort(Comparator.comparingLong(name->-all.optJSONObject(name).optLong("time")));
            for(String name:names) out.put(new JSONObject(all.getJSONObject(name).toString()).put("name",name).put("placed",placed(name).size()));
        } catch(JSONException ignored) { /* Names and values are never null. */ }
        return out.toString();
    }
    private JSONObject designs() {
        try {return new JSONObject(store.getString("designs","{}"));} catch(JSONException e) {return new JSONObject();}
    }
    private static Class<?> kind(String size) {
        return size.equals("small")?WidgetKinds.CustomSmall.class:size.equals("large")?WidgetKinds.CustomLarge.class:WidgetKinds.CustomWide.class;
    }
    private static int[] size(String size) {return size.equals("small")?new int[]{160,172}:size.equals("large")?new int[]{336,372}:new int[]{336,172};}
    private int[] ids(String size) {
        AppWidgetManager manager=app.getSystemService(AppWidgetManager.class);
        return manager==null?new int[0]:manager.getAppWidgetIds(new ComponentName(app,kind(size)));
    }
    private List<Integer> placed(String name) {
        List<Integer> out=new ArrayList<>();
        for(String size:new String[]{"small","wide","large"}) for(int id:ids(size)) if(store.getString("place:"+id,"").equals(name)) out.add(id);
        return out;
    }

    // Draws the design first, so one that doesn't work never replaces one that does.
    void publish(JSONObject request,Consumer<JSONObject> reply) {
        String id=request.optString("id"),name=request.optString("name"),html=request.optString("html");
        JSONObject all=designs(),old=all.optJSONObject(name);
        String size=request.optString("size",old==null?"":old.optString("size")),title=request.optString("title",old==null?"":old.optString("title"));
        String problem=!name.matches("[a-z0-9][a-z0-9-]{0,39}")?"Name the widget with up to 40 lowercase letters, digits and dashes.":
            html.isEmpty()?"The page is empty.":title.trim().isEmpty()?"A new widget needs a title.":
            !size.matches("small|wide|large")?"A new widget needs a size: small, wide or large.":
            old==null && all.length()>=DESIGNS?"There are already "+DESIGNS+" widgets. Ask the user to delete one in Settings → Widgets.":"";
        if(!problem.isEmpty()) {answer(reply,id,problem,null,null);return;}
        int[] at=size(size);
        boolean light=request.optString("theme").equals("light");
        String data;
        try {data=data(WidgetData.sample(),light,at[0],at[1]);} catch(JSONException e) {answer(reply,id,"Could not prepare the data.",null,null);return;}
        new WidgetPage(app,html,data,light,at[0],at[1],result->{
            String error=result.error;
            if(error.isEmpty()) try {save(name,title,size,html);} catch(IOException | JSONException e) {error="Could not save the widget.";}
            if(!error.isEmpty()) {answer(reply,id,error,result,null);return;}
            // A design that changed size no longer fits where it was.
            if(old!=null && !old.optString("size").equals(size)) for(int place:placed(name)) store.edit().remove("place:"+place).apply();
            List<Integer> places=placed(name);
            boolean asked=old==null && app.visible() && pin(name);
            for(int place:places) drawn.remove(place);
            queue(false);app.customWidgetsChanged();
            answer(reply,id,"",result,!places.isEmpty()?"placed":asked?"asked":"saved");
        });
    }
    private void answer(Consumer<JSONObject> reply,String id,String error,WidgetPage.Result result,String state) {
        try {
            JSONObject out=new JSONObject().put("type","html_previewed").put("id",id);
            if(!error.isEmpty()) out.put("error",error+(result!=null && result.console.length()>0?"\nConsole:\n"+result.console.join("\n"):""));
            else {
                ByteArrayOutputStream image=new ByteArrayOutputStream();
                Bitmap flat=Bitmap.createBitmap(result.picture.getWidth(),result.picture.getHeight(),Bitmap.Config.ARGB_8888);
                android.graphics.Canvas canvas=new android.graphics.Canvas(flat);canvas.drawColor(0xff7d7580);canvas.drawBitmap(result.picture,0,0,null); // JPEG has no transparency.
                flat.compress(Bitmap.CompressFormat.JPEG,85,image);
                out.put("width",result.width).put("height",result.height).put("pageWidth",result.pageWidth).put("pageHeight",result.pageHeight).put("taps",result.taps.size())
                    .put("console",result.console).put("state",state).put("image",Base64.encodeToString(image.toByteArray(),Base64.NO_WRAP));
            }
            reply.accept(out);
        } catch(JSONException ignored) { /* Names and values are never null. */ }
    }
    private void save(String name,String title,String size,String html) throws IOException,JSONException {
        if(!pages.isDirectory() && !pages.mkdirs()) throw new IOException("No folder");
        File temp=new File(pages,name+".tmp");
        Files.writeString(temp.toPath(),html);
        Files.move(temp.toPath(),page(name).toPath(),StandardCopyOption.REPLACE_EXISTING,StandardCopyOption.ATOMIC_MOVE);
        String shown=title.trim();
        JSONObject all=designs().put(name,new JSONObject().put("title",shown.length()>60?shown.substring(0,60):shown).put("size",size).put("time",System.currentTimeMillis()));
        store.edit().putString("designs",all.toString()).apply();
    }
    private File page(String name) {return new File(pages,name+".html");}
    /** Has Android ask whether to add it. False if this home screen can't, or Sonic isn't in front. */
    boolean pin(String name) {
        JSONObject design=designs().optJSONObject(name);
        AppWidgetManager manager=app.getSystemService(AppWidgetManager.class);
        if(design==null || manager==null || !manager.isRequestPinAppWidgetSupported()) return false;
        Class<?> kind=kind(design.optString("size"));
        Intent added=new Intent(app,kind).setAction(WidgetKinds.Custom.ADDED).putExtra("name",name);
        // Android fills in the id of the new widget, so this one can't be immutable.
        PendingIntent told=PendingIntent.getBroadcast(app,name.hashCode(),added,PendingIntent.FLAG_UPDATE_CURRENT|(Build.VERSION.SDK_INT>=31?PendingIntent.FLAG_MUTABLE:0));
        try {return manager.requestPinAppWidget(new ComponentName(app,kind),null,told);}
        catch(IllegalStateException e) {return false;}
    }
    void added(int id,String name) {
        if(id==0 || !designs().has(name)) return;
        store.edit().putString("place:"+id,name).apply();
        drawn.remove(id);queue(false);app.customWidgetsChanged();
    }
    void removed(int[] ids) {
        for(int id:ids) {store.edit().remove("place:"+id).apply();drawn.remove(id);waiting.remove(id);}
        app.customWidgetsChanged();
    }
    void delete(String name) {
        JSONObject all=designs();
        if(all.remove(name)==null) return;
        List<Integer> places=placed(name);
        store.edit().putString("designs",all.toString()).apply();
        page(name).delete();
        for(int id:places) drawn.remove(id);
        queue(false);app.customWidgetsChanged();
    }

    /** Something widgets show may have changed. Waits a moment, as changes come in groups. */
    void changed() {if(!soon) {soon=true;main.postDelayed(update,WAIT);}}
    /** Draws every one again, for the time and the phone's own numbers. `then` runs once they are done. */
    void refresh(Runnable then) {idle.add(then);queue(true);}
    void refresh(int id,Runnable then) {idle.add(then);drawn.remove(id);waiting.add(id);next();}
    private void queue(boolean all) {
        for(String size:new String[]{"small","wide","large"}) for(int id:ids(size)) {
            if(all) drawn.remove(id);
            waiting.add(id);
        }
        next();
    }
    private void next() {
        if(drawing) return;
        while(!waiting.isEmpty()) {
            int id=waiting.iterator().next();
            waiting.remove(id);
            if(draw(id)) return;
        }
        List<Runnable> done=new ArrayList<>(idle);
        idle.clear();
        done.forEach(Runnable::run);
    }
    // One added from the home screen's own list has no design yet: the newest that isn't out there.
    private String design(int id,String size) {
        String name=store.getString("place:"+id,"");
        if(!name.isEmpty()) return name;
        try {
            JSONArray all=new JSONArray(list());
            for(int pass=0;pass<2;pass++) for(int i=0;i<all.length();i++) {
                JSONObject design=all.getJSONObject(i);
                if(!design.optString("size").equals(size) || pass==0 && design.optInt("placed")>0) continue;
                name=design.getString("name");
                store.edit().putString("place:"+id,name).apply();
                return name;
            }
        } catch(JSONException ignored) { /* None, then. */ }
        return "";
    }
    /** True if a picture is on its way, which calls next() when it is done. */
    private boolean draw(int id) {
        AppWidgetManager manager=app.getSystemService(AppWidgetManager.class);
        String size="";
        for(String one:new String[]{"small","wide","large"}) for(int known:ids(one)) if(known==id) size=one;
        if(size.isEmpty()) return false;
        String name=design(id,size);
        JSONObject design=designs().optJSONObject(name);
        if(design==null) {
            note(manager,id,name.isEmpty()?"Ask an agent in Sonic to make you a widget.":"This widget was deleted.");
            return false;
        }
        Bundle options=manager.getAppWidgetOptions(id);
        int[] usual=size(size);
        int w=options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH),h=options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT);
        int width=w>0?w:usual[0],height=h>0?h:usual[1];
        boolean light=(app.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)!=Configuration.UI_MODE_NIGHT_YES;
        String html,data,showing;
        try {
            JSONObject facts=WidgetData.of(widgets.data());
            showing=design.optLong("time")+" "+width+" "+height+" "+light+" "+facts;
            if(showing.equals(drawn.get(id))) return false;
            data=data(facts,light,width,height);
            html=Files.readString(page(name).toPath());
        } catch(IOException | JSONException e) {note(manager,id,"Couldn’t read this widget.");return false;}
        drawing=true;
        new WidgetPage(app,html,data,light,width,height,result->{
            drawing=false;
            // On an error the last picture stays, and the next update tries again.
            if(result.error.isEmpty()) {
                try {manager.updateAppWidget(id,views(id,design.optString("title"),result));drawn.put(id,showing);}
                catch(RuntimeException e) {android.util.Log.w("Sonic","Widget "+name,e);} // Too large for this home screen.
            }
            next();
        });
        return true;
    }
    private String data(JSONObject facts,boolean light,int width,int height) throws JSONException {
        return facts.put("device",WidgetData.device(app)).put("now",System.currentTimeMillis()).put("theme",light?"light":"dark").put("width",width).put("height",height).toString();
    }
    private void note(AppWidgetManager manager,int id,String text) {
        RemoteViews v=new RemoteViews(app.getPackageName(),R.layout.widget_custom);
        v.setTextViewText(R.id.widget_note,text);
        v.setViewVisibility(R.id.widget_note,View.VISIBLE);v.setViewVisibility(R.id.widget_art,View.GONE);
        v.removeAllViews(R.id.widget_taps);
        v.setOnClickPendingIntent(android.R.id.background,widgets.tap(1000+id*20,"new",""));
        manager.updateAppWidget(id,v);
    }
    private RemoteViews views(int id,String title,WidgetPage.Result page) {
        RemoteViews v=new RemoteViews(app.getPackageName(),R.layout.widget_custom);
        v.setImageViewBitmap(R.id.widget_art,page.picture);
        v.setViewVisibility(R.id.widget_note,View.GONE);v.setViewVisibility(R.id.widget_art,View.VISIBLE);
        v.setContentDescription(android.R.id.background,title);
        v.setOnClickPendingIntent(android.R.id.background,again(id));
        v.removeAllViews(R.id.widget_taps);
        float density=app.getResources().getDisplayMetrics().density;
        for(int i=0;i<page.taps.size();i++) {
            PendingIntent does=does(id,i+1,page.taps.get(i));
            if(does==null) continue;
            // Each is a full-size box, padded so that only the place to tap is left.
            RectF at=new RectF(page.taps.get(i).at);
            RemoteViews box=new RemoteViews(app.getPackageName(),R.layout.widget_tap);
            box.setViewPadding(R.id.widget_box,Math.round(at.left*density),Math.round(at.top*density),
                Math.round((page.width-at.right)*density),Math.round((page.height-at.bottom)*density));
            box.setOnClickPendingIntent(R.id.widget_tap,does);
            v.addView(R.id.widget_taps,box);
        }
        return v;
    }
    private PendingIntent again(int id) {
        Class<?> kind=WidgetKinds.CustomSmall.class;
        for(String size:new String[]{"small","wide","large"}) for(int known:ids(size)) if(known==id) kind=kind(size);
        Intent intent=new Intent(app,kind).setAction(WidgetKinds.Custom.REFRESH).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID,id);
        return PendingIntent.getBroadcast(app,id,intent,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
    }
    // The page can only go places and fill in a draft. It can't send, approve or run anything.
    private PendingIntent does(int id,int at,WidgetPage.Tap tap) {
        int request=1000+id*20+at;
        if(!tap.prompt.isEmpty()) return widgets.tap(request,"draft",tap.prompt.length()>2000?tap.prompt.substring(0,2000):tap.prompt);
        if(tap.action.equals("refresh")) return again(id);
        if(tap.action.matches("new|dictate|inbox|usage|limits")) return widgets.tap(request,tap.action,"");
        if(tap.action.matches("(open|routine):[\\w-]{1,80}")) {
            String[] parts=tap.action.split(":",2);
            return widgets.tap(request,parts[0],parts[1]);
        }
        return null;
    }
}

package dev.pipocket.app;

import android.content.Context;
import android.graphics.*;
import android.os.*;
import android.view.View;
import android.webkit.*;
import org.json.*;
import java.util.*;
import java.util.function.Consumer;

// Draws a page an agent wrote as a picture for the home screen, in the same sandbox as its other
// pages: no network, and nothing of Sonic's but the data it is given. Answers once, on the main thread.
final class WidgetPage extends WebChromeClient {
    /** Somewhere to tap, in CSS pixels. `action` is what the page wrote, so check it. */
    static final class Tap {
        final String action,prompt;final RectF at;
        Tap(String action,String prompt,RectF at) {this.action=action;this.prompt=prompt;this.at=at;}
    }
    static final class Result {
        String error="";
        Bitmap picture;
        int width,height,pageWidth,pageHeight;
        final List<Tap> taps=new ArrayList<>();
        final JSONArray console=new JSONArray();
    }
    static final int TAPS=12;
    private static final int PIXELS=1500000; // A home screen refuses updates with very large pictures.
    private static final String FIND="Array.from(document.querySelectorAll('[data-tap],[data-prompt]')).slice(0,"+TAPS+").map(n=>{const r=n.getBoundingClientRect();"+
        "return [n.dataset.tap||'',n.dataset.prompt||'',r.left,r.top,r.right,r.bottom]})";
    private final Handler main=new Handler(Looper.getMainLooper());
    private final Consumer<Result> reply;
    private final Result result=new Result();
    private final float density;
    private final int width,height;
    private WebView view;
    private boolean done;

    WidgetPage(Context context,String html,String data,boolean light,int width,int height,Consumer<Result> reply) {
        this.reply=reply;this.width=result.width=width;this.height=result.height=height;
        density=context.getResources().getDisplayMetrics().density;
        main.postDelayed(()->fail("The page did not finish drawing. Look for an endless loop."),9000);
        // Inside a script element, "</script>" would end it.
        String start="<style>html{background:"+(light?"#fff":"#202020")+"}body{padding:16px;height:100vh;overflow:hidden}</style>"+
            "<script>window.sonic="+data.replace("<","\\u003c").replace("\u2028","\\u2028").replace("\u2029","\\u2029")+"</script>";
        try {
            view=Render.view(context,start+html,light?"light":"dark",this,()->main.postDelayed(this::measure,700),()->fail("The page crashed the browser."));
            view.setBackgroundColor(Color.TRANSPARENT);
            int w=Math.round(width*density),h=Math.round(height*density);
            view.measure(View.MeasureSpec.makeMeasureSpec(w,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(h,View.MeasureSpec.EXACTLY));
            view.layout(0,0,w,h);
        } catch(RuntimeException e) {fail("Android's WebView is unavailable.");}
    }
    private void measure() {
        if(view==null) return;
        view.evaluateJavascript("({size:sonicFrame.measure(),taps:"+FIND+"})",value->{
            if(view==null) return;
            try {
                JSONObject page=new JSONObject(value),size=page.getJSONObject("size");
                result.pageWidth=size.getInt("pageWidth");result.pageHeight=size.getInt("height");
                JSONArray taps=page.getJSONArray("taps");
                for(int i=0;i<taps.length() && i<TAPS;i++) {
                    JSONArray t=taps.getJSONArray(i);
                    RectF at=new RectF((float)t.getDouble(2),(float)t.getDouble(3),(float)t.getDouble(4),(float)t.getDouble(5));
                    if(at.intersect(0,0,width,height)) result.taps.add(new Tap(t.getString(0),t.getString(1),at));
                }
                capture();
            } catch(JSONException e) {fail("Could not measure the page.");}
        });
    }
    private void capture() {
        try {
            float w=width*density,h=height*density,scale=(float)Math.min(1,Math.sqrt(PIXELS/(w*h)));
            Bitmap drawn=Bitmap.createBitmap(Math.max(1,Math.round(w*scale)),Math.max(1,Math.round(h*scale)),Bitmap.Config.ARGB_8888);
            Canvas canvas=new Canvas(drawn);canvas.scale(scale,scale);view.draw(canvas);
            result.picture=WidgetArt.rounded(drawn,28*density*scale);
            finish();
        } catch(RuntimeException | OutOfMemoryError e) {fail("Could not capture the page.");}
    }
    private void fail(String error) {if(!done) {result.error=error;finish();}}
    private void finish() {
        if(done) return;
        done=true;
        main.removeCallbacksAndMessages(null);
        WebView old=view;view=null;
        if(old!=null) main.post(old::destroy); // Not from inside one of its own callbacks.
        reply.accept(result);
    }
    @Override public boolean onConsoleMessage(ConsoleMessage message) {
        if(result.console.length()<20) {
            String text=message.message();
            result.console.put(message.messageLevel().name().toLowerCase(Locale.ROOT)+": "+(text.length()>400?text.substring(0,400)+"…":text));
        }
        return true;
    }
}

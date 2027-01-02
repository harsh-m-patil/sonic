package dev.pipocket.app;

import android.content.Context;
import android.graphics.*;
import android.net.Uri;
import android.os.*;
import android.util.Base64;
import android.view.View;
import android.webkit.*;
import org.json.*;
import java.io.*;
import java.util.Collections;
import java.util.function.Consumer;

// Pages written by agents. They run in frame.html, whose policy gives them an origin of their
// own and no network. Only a preview of a website has the network, in a view of its own.
// The views here have no JavascriptInterface.
final class Render {
    private Render() {}
    static final String FRAME="https://render.invalid/frame.html";
    private static final String POLICY="sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; "+
        "style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'";

    static WebResourceResponse blocked() {
        return new WebResourceResponse("text/plain","UTF-8",403,"Blocked",Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));
    }
    static WebResourceResponse frame(Context context) {
        try {
            return new WebResourceResponse("text/html","UTF-8",200,"OK",
                Collections.singletonMap("Content-Security-Policy",POLICY),context.getAssets().open("frame.html"));
        } catch(IOException e) {return blocked();}
    }
    static int background(String theme) {return "light".equals(theme)?0xfff6f7f9:0xff141414;}
    // A view that shows one page. `shown` runs once the page has been written.
    static WebView view(Context context,String html,String theme,WebChromeClient chrome,Runnable shown,Runnable crashed) {
        WebView view=new WebView(context);
        WebSettings settings=view.getSettings();
        settings.setJavaScriptEnabled(true);settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        view.setBackgroundColor(background(theme));
        view.setWebChromeClient(chrome);
        view.setWebViewClient(new WebViewClient() {
            private boolean started;
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest request) {return true;}
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest request) {
                return request.isForMainFrame() && FRAME.equals(request.getUrl().toString())?frame(context):blocked();
            }
            @Override public void onPageFinished(WebView v,String url) {
                if(started || !FRAME.equals(url)) return; // Writing the page finishes it again.
                started=true;
                String text=JSONObject.quote(html).replace("\u2028","\\u2028").replace("\u2029","\\u2029");
                v.evaluateJavascript("sonicFrame.show("+text+",'"+("light".equals(theme)?"light":"dark")+"')",ignored->shown.run());
            }
            @Override public boolean onRenderProcessGone(WebView v,RenderProcessGoneDetail detail) {crashed.run();return false;}
        });
        view.loadUrl(FRAME);
        return view;
    }

    private static boolean local(Uri address) {return "localhost".equals(address.getHost()) || "127.0.0.1".equals(address.getHost());}
    // A view that loads a website. `loaded` runs each time a page finishes, so after redirects too.
    private static WebView site(Context context,String url,WebChromeClient chrome,Runnable loaded,Consumer<String> note,Consumer<String> failed) {
        WebView view=new WebView(context);
        WebSettings settings=view.getSettings();
        settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Lays the page out as a phone's browser would, by its viewport tag.
        settings.setUseWideViewPort(true);settings.setLoadWithOverviewMode(true);
        view.setWebChromeClient(chrome);
        view.setWebViewClient(new WebViewClient() {
            private boolean arrived;
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest request) {
                Uri to=request.getUrl();
                boolean secure="https".equals(to.getScheme()),here=local(to);
                // Going outside from this phone was never approved.
                if(local(Uri.parse(url)) && !here && request.isForMainFrame()) {
                    failed.accept("The local page redirects to "+to+". Preview that address instead.");
                    return true;
                }
                if(secure || here && "http".equals(to.getScheme())) return false;
                if(!arrived && request.isForMainFrame()) failed.accept("The site redirects to an address that is not https.");
                return true;
            }
            @Override public void onPageFinished(WebView v,String page) {arrived=true;loaded.run();}
            @Override public void onReceivedError(WebView v,WebResourceRequest request,WebResourceError error) {
                if(request.isForMainFrame()) failed.accept("Could not load the page: "+error.getDescription());
            }
            @Override public void onReceivedHttpError(WebView v,WebResourceRequest request,WebResourceResponse response) {
                if(request.isForMainFrame()) note.accept("error: The server answered "+response.getStatusCode()+".");
            }
            @Override public void onReceivedSslError(WebView v,SslErrorHandler handler,android.net.http.SslError error) {
                handler.cancel();failed.accept("The site's certificate is not trusted.");
            }
            @Override public boolean onRenderProcessGone(WebView v,RenderProcessGoneDetail detail) {failed.accept("The page crashed the browser.");return false;}
        });
        view.loadUrl(url);
        return view;
    }

    // Draws a page offscreen for html_preview and answers once, on the main thread.
    static void preview(Context context,JSONObject request,Consumer<JSONObject> reply) {new Preview(context,request,reply);}
    private static final class Preview extends WebChromeClient {
        private static final int LINES=20, MAX_HEIGHT=2000, MAX_WIDTH=800;
        private final Handler main=new Handler(Looper.getMainLooper());
        private final JSONArray lines=new JSONArray();
        private final Consumer<JSONObject> reply;
        private final String id;
        private final float density;
        private final int width; // CSS pixels.
        private final boolean live; // A website, not a page of the agent's.
        private final Runnable settled=this::measure;
        private WebView view;
        private boolean done,measuring;

        Preview(Context context,JSONObject request,Consumer<JSONObject> reply) {
            this.reply=reply;id=request.optString("id");
            var metrics=context.getResources().getDisplayMetrics();
            density=metrics.density;
            int asked=request.optInt("width");
            width=asked>0?Math.max(240,Math.min(1200,asked)):Math.round(Math.min(metrics.widthPixels,metrics.heightPixels)/density);
            String url=request.optString("url");
            live=!url.isEmpty();
            main.postDelayed(()->fail("The page did not finish drawing. Look for an endless loop."),live?25000:12000);
            try {
                if(live) {
                    view=site(context,url,this,()->{
                        main.removeCallbacks(settled);main.postDelayed(settled,2000);
                    },this::log,this::fail);
                    // A page that keeps loading is drawn as it is.
                    main.postDelayed(()->{
                        if(measuring) return;
                        log("warning: Still loading after 15 seconds.");measure();
                    },15000);
                } else view=view(context,request.optString("html"),request.optString("theme"),this,
                    ()->main.postDelayed(settled,900),()->fail("The page crashed the browser."));
                layout(740);
            } catch(RuntimeException e) {fail("Android's WebView is unavailable.");}
        }
        private void layout(int height) {
            int w=Math.round(width*density),h=Math.round(height*density);
            view.measure(View.MeasureSpec.makeMeasureSpec(w,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(h,View.MeasureSpec.EXACTLY));
            view.layout(0,0,w,h);
        }
        private void measure() {
            if(view==null || measuring) return;
            measuring=true;
            String script=live?"({height:document.documentElement.scrollHeight,pageWidth:document.documentElement.scrollWidth})":"sonicFrame.measure()";
            view.evaluateJavascript(script,value->{
                if(view==null) return;
                try {
                    JSONObject size=new JSONObject(value);
                    int height=Math.max(1,Math.min(MAX_HEIGHT,size.getInt("height")));
                    layout(height);
                    main.postDelayed(()->capture(size,height),500); // Let it paint at its full height.
                } catch(JSONException e) {fail("Could not measure the page.");}
            });
        }
        private void capture(JSONObject size,int height) {
            if(view==null) return;
            try {
                float scale=Math.min(1,MAX_WIDTH/(width*density));
                Bitmap bitmap=Bitmap.createBitmap(Math.max(1,Math.round(width*density*scale)),Math.max(1,Math.round(height*density*scale)),Bitmap.Config.ARGB_8888);
                Canvas canvas=new Canvas(bitmap);canvas.scale(scale,scale);view.draw(canvas);
                ByteArrayOutputStream out=new ByteArrayOutputStream();
                bitmap.compress(Bitmap.CompressFormat.JPEG,85,out);bitmap.recycle();
                finish(new JSONObject().put("width",width).put("height",size.getInt("height")).put("pageWidth",size.getInt("pageWidth"))
                    .put("image",Base64.encodeToString(out.toByteArray(),Base64.NO_WRAP)));
            } catch(JSONException | RuntimeException | OutOfMemoryError e) {fail("Could not capture the page.");}
        }
        private void fail(String error) {
            try {finish(new JSONObject().put("error",error));} catch(JSONException ignored) { /* Never null. */ }
        }
        private void finish(JSONObject result) throws JSONException {
            if(done) return;
            done=true;
            main.removeCallbacksAndMessages(null);
            WebView old=view;view=null;
            // Not from inside one of its own callbacks.
            if(old!=null) main.post(old::destroy);
            reply.accept(result.put("type","html_previewed").put("id",id).put("console",lines));
        }
        private void log(String line) {
            if(lines.length()<LINES) lines.put(line.length()>400?line.substring(0,400)+"…":line);
        }
        @Override public boolean onConsoleMessage(ConsoleMessage message) {
            log(message.messageLevel().name().toLowerCase(java.util.Locale.ROOT)+": "+message.message());
            return true;
        }
        // Nobody is there to answer a dialog.
        @Override public boolean onJsAlert(WebView v,String url,String message,JsResult result) {result.cancel();return true;}
        @Override public boolean onJsConfirm(WebView v,String url,String message,JsResult result) {result.cancel();return true;}
        @Override public boolean onJsPrompt(WebView v,String url,String message,String value,JsPromptResult result) {result.cancel();return true;}
    }
}

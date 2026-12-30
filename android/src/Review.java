package dev.pipocket.app;

import android.app.*;
import android.graphics.*;
import android.content.Context;
import android.content.res.Configuration;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.nio.charset.StandardCharsets;
import java.io.IOException;
import java.io.ByteArrayInputStream;
import org.json.JSONObject;
import java.util.*;

// Previews of HTML and diagrams, kept apart from the app's own WebView.
final class Review extends Dialog {
    private static final int INK=R.color.ink, ACCENT=R.color.accent, BG=R.color.background;
    private Context palette;
    private final TextView name;
    private final Button done;
    private final LinearLayout root;
    private int dp(int n) {return Math.round(n*getContext().getResources().getDisplayMetrics().density);}
    Review(MainActivity activity,String title) {
        super(activity,R.style.PocketTheme);
        setOwnerActivity(activity);
        root=new LinearLayout(getContext()) {
            @Override protected void onConfigurationChanged(Configuration config) {
                super.onConfigurationChanged(config);applyPalette(activity);
            }
        };
        root.setOrientation(LinearLayout.VERTICAL);root.setFitsSystemWindows(true);
        LinearLayout bar=new LinearLayout(getContext());bar.setGravity(Gravity.CENTER_VERTICAL);bar.setMinimumHeight(dp(56));
        name=new TextView(getContext());name.setText(title);name.setTextSize(16);
        name.setTypeface(Typeface.create("sans-serif-medium",Typeface.NORMAL));
        name.setPadding(dp(20),dp(12),dp(8),dp(12));name.setMaxLines(3);name.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
        bar.addView(name,new LinearLayout.LayoutParams(0,-2,1));
        done=new Button(getContext(),null,android.R.attr.borderlessButtonStyle);
        done.setAllCaps(false);done.setText("Done");done.setOnClickListener(v->dismiss());
        bar.addView(done);root.addView(bar);setContentView(root);applyPalette(activity);
    }
    private void applyPalette(MainActivity activity) {
        palette=activity.styleWindow(getWindow());
        root.setBackgroundColor(palette.getColor(BG));name.setTextColor(palette.getColor(INK));
        done.setTextColor(palette.getColor(ACCENT));
    }
    void html(String source) {
        // Never put untrusted HTML into the privileged application WebView.
        WebView preview=new WebView(getContext());
        WebSettings settings=preview.getSettings();
        settings.setJavaScriptEnabled(false);settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);settings.setBuiltInZoomControls(true);settings.setDisplayZoomControls(false);
        final String documentUrl="https://artifact.invalid/preview.html";
        String policy="<meta charset=utf-8><meta http-equiv=Content-Security-Policy content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'\"><meta name=viewport content=\"width=device-width, initial-scale=1\">";
        final byte[] document=(policy+source).getBytes(StandardCharsets.UTF_8);
        preview.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request) {return true;}
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request) {
                // Serve only the top-level document; never fetch artifact URLs.
                if(request.isForMainFrame() && documentUrl.equals(request.getUrl().toString()))
                    return new WebResourceResponse("text/html","UTF-8",new ByteArrayInputStream(document));
                return new WebResourceResponse("text/plain","UTF-8",403,"Blocked",Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));
            }
        });
        root.addView(preview,new LinearLayout.LayoutParams(-1,0,1));
        setOnDismissListener(d->{root.removeView(preview);preview.destroy();});
        show();
        preview.loadUrl(documentUrl);
    }
    void render(String html,String theme) {
        WebView view=Render.view(getContext(),html,theme,null,()->{},this::dismiss);
        view.getSettings().setBuiltInZoomControls(true);view.getSettings().setDisplayZoomControls(false);
        root.addView(view,new LinearLayout.LayoutParams(-1,0,1));
        setOnDismissListener(d->{view.stopLoading();root.removeView(view);view.destroy();});
        show();
    }
    void diagram(String source,boolean dark) {
        // JS is needed by Mermaid, but NEVER add a JavascriptInterface here.
        // Android exposes interfaces to every frame of a WebView. The main one
        // needs a key for its own (MainActivity.Native); this one has none.
        final String origin="https://diagram.invalid/";
        WebView preview=new WebView(getContext());
        WebSettings settings=preview.getSettings();
        settings.setJavaScriptEnabled(true);settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setBuiltInZoomControls(true);settings.setDisplayZoomControls(false);
        preview.setBackgroundColor(palette.getColor(BG));
        preview.setWebViewClient(new WebViewClient(){
            private boolean started;
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request) {return true;}
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request) {
                String url=request.getUrl().toString();
                for(String asset:new String[]{"diagram.html","diagram.js","vendor/mermaid.js"}) {
                    if(!url.equals(origin+asset)) continue;
                    try {return new WebResourceResponse(asset.endsWith("js")?"application/javascript":"text/html","UTF-8",getContext().getAssets().open(asset));}
                    catch(IOException ignored) {break;}
                }
                return new WebResourceResponse("text/plain","UTF-8",null);
            }
            @Override public void onPageFinished(WebView view,String url) {
                if(started || !url.equals(origin+"diagram.html")) return;
                started=true;
                String text=JSONObject.quote(source).replace("\u2028","\\u2028").replace("\u2029","\\u2029");
                view.evaluateJavascript("window.renderDiagram("+text+","+dark+")",null);
            }
        });
        root.addView(preview,new LinearLayout.LayoutParams(-1,0,1));
        setOnDismissListener(d->{preview.stopLoading();root.removeView(preview);preview.destroy();});
        show();preview.loadUrl(origin+"diagram.html");
    }
}

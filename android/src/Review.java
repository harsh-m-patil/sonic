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
import java.util.regex.*;

// Native file review. A ListView recycles rows even for large patches.
final class Review extends Dialog {
    private static final int INK=R.color.ink, DIM=R.color.dim, ACCENT=R.color.accent, BG=R.color.background;
    private Context palette;
    private final TextView name;
    private final Button done;
    private BaseAdapter adapter;
    private static final Pattern HUNK=Pattern.compile("^@@ -(\\d+)(?:,\\d+)? \\+(\\d+)");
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
        if(adapter!=null) adapter.notifyDataSetChanged();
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
    void diagram(String source,boolean dark) {
        // JS is needed by Mermaid, but NEVER add a JavascriptInterface here.
        // Android exposes interfaces to every frame, so an iframe in the main
        // app WebView would not be a safe isolation boundary.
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
    void source(String source,String language,boolean dark) {
        // Same isolation model as diagram previews: local assets only, no JavaScript bridge.
        if(source==null) return;
        final String origin="https://source.invalid/";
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
                for(String asset:new String[]{"source.html","source.js","syntax.js","style.css","fonts/GeistMono.ttf","vendor/highlight.js"}) {
                    if(!url.equals(origin+asset)) continue;
                    String mime=asset.endsWith(".js")?"application/javascript":asset.endsWith(".css")?"text/css":
                        asset.endsWith(".ttf")?"font/ttf":"text/html";
                    String encoding=asset.endsWith(".ttf")?null:"UTF-8";
                    try {return new WebResourceResponse(mime,encoding,getContext().getAssets().open(asset));}
                    catch(IOException ignored) {break;}
                }
                return new WebResourceResponse("text/plain","UTF-8",null);
            }
            @Override public void onPageFinished(WebView view,String url) {
                if(started || !url.equals(origin+"source.html")) return;
                started=true;
                String text=JSONObject.quote(source).replace("\u2028","\\u2028").replace("\u2029","\\u2029");
                String lang=JSONObject.quote(language==null?"":language);
                view.evaluateJavascript("window.renderSource("+text+","+lang+","+dark+")",null);
            }
        });
        root.addView(preview,new LinearLayout.LayoutParams(-1,0,1));
        setOnDismissListener(d->{preview.stopLoading();root.removeView(preview);preview.destroy();});
        show();preview.loadUrl(origin+"source.html");
    }
    private static class Line {
        final String text;final int color,background;
        Line(String text,int color,int background) {this.text=text;this.color=color;this.background=background;}
    }
    private void section(List<Line> rows,String label,String patch) {
        if(patch.isEmpty()) return;
        rows.add(new Line(label,INK,R.color.panel));
        int before=0,after=0;boolean inHunk=false;
        for(String line:patch.split("\n",5001)) {
            if(rows.size()>5000) {rows.add(new Line("… Preview truncated",DIM,BG));break;}
            Matcher hunk=HUNK.matcher(line);
            if(hunk.find()) {
                before=Integer.parseInt(hunk.group(1));after=Integer.parseInt(hunk.group(2));inHunk=true;
                rows.add(new Line(line,DIM,R.color.panel));continue;
            }
            if(line.startsWith("diff --git ")) inHunk=false;
            if(!inHunk || line.isEmpty() || "+- ".indexOf(line.charAt(0))<0) {rows.add(new Line(line,DIM,BG));continue;}
            boolean plus=line.startsWith("+"),minus=line.startsWith("-");
            String number=Integer.toString(minus?before:after);
            if(!plus) before++;
            if(!minus) after++;
            rows.add(new Line("     ".substring(Math.min(5,number.length()))+number+"  "+line,
                plus?ACCENT:minus?R.color.error:INK,plus?R.color.added:minus?R.color.removed:BG));
        }
    }
    void diff(String work,String index) {
        List<Line> rows=new ArrayList<>();
        section(rows,"Working tree",work);section(rows,"Staged",index);
        if(rows.isEmpty()) rows.add(new Line("No changes left in this file.",DIM,BG));
        ListView list=new ListView(getContext());list.setDivider(null);
        adapter=new BaseAdapter(){
            public int getCount(){return rows.size();}
            public Line getItem(int position){return rows.get(position);}
            public long getItemId(int position){return position;}
            public View getView(int position,View recycled,ViewGroup parent) {
                TextView view=(TextView)recycled;
                if(view==null) {
                    view=new TextView(getContext());view.setTextSize(13);view.setTextDirection(View.TEXT_DIRECTION_LTR);
                }
                Line row=getItem(position);
                boolean heading=row.background==R.color.panel && row.color==INK;
                view.setTypeface(heading?Typeface.DEFAULT_BOLD:Typeface.MONOSPACE);
                int v=dp(heading?10:3);view.setPadding(dp(12),v,dp(12),v);
                view.setText(row.text);view.setTextColor(palette.getColor(row.color));view.setBackgroundColor(palette.getColor(row.background));
                return view;
            }
        };
        list.setAdapter(adapter);
        root.addView(list,new LinearLayout.LayoutParams(-1,0,1));show();
    }
}

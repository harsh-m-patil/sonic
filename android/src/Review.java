package dev.pipocket.app;

import android.app.*;
import android.graphics.*;
import android.util.Base64;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.*;

// Native file review. A ListView recycles rows even for large patches.
final class Review extends Dialog {
    private static final int INK=0xfff5f4ed, DIM=0xffb7b5ac, CLAY=0xffec9b7f, BG=0xff262624;
    private static final Pattern HUNK=Pattern.compile("^@@ -(\\d+)(?:,\\d+)? \\+(\\d+)");
    private final LinearLayout root;
    private int dp(int n) {return Math.round(n*getContext().getResources().getDisplayMetrics().density);}
    Review(Activity activity,String title) {
        super(activity,R.style.PocketTheme);
        setOwnerActivity(activity);
        root=new LinearLayout(getContext());root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);root.setFitsSystemWindows(true);
        LinearLayout bar=new LinearLayout(getContext());bar.setGravity(Gravity.CENTER_VERTICAL);
        TextView name=new TextView(getContext());name.setText(title);name.setTextSize(17);name.setTextColor(INK);
        name.setPadding(dp(16),dp(10),dp(6),dp(10));name.setMaxLines(3);name.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
        bar.addView(name,new LinearLayout.LayoutParams(0,-2,1));
        Button done=new Button(getContext(),null,android.R.attr.borderlessButtonStyle);
        done.setAllCaps(false);done.setText("Done");done.setTextColor(CLAY);done.setOnClickListener(v->dismiss());
        bar.addView(done);root.addView(bar);setContentView(root);
    }
    void html(String source) {
        // Never put untrusted HTML into the privileged application WebView.
        WebView preview=new WebView(getContext());
        WebSettings settings=preview.getSettings();
        settings.setJavaScriptEnabled(false);settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);settings.setBuiltInZoomControls(true);settings.setDisplayZoomControls(false);
        preview.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request) {return true;}
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request) {
                return new WebResourceResponse("text/plain","UTF-8",null);
            }
        });
        String policy="<meta charset=utf-8><meta http-equiv=Content-Security-Policy content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'\"><meta name=viewport content=\"width=device-width, initial-scale=1\">";
        root.addView(preview,new LinearLayout.LayoutParams(-1,0,1));
        setOnDismissListener(d->{root.removeView(preview);preview.destroy();});
        show();
        preview.loadData(Base64.encodeToString((policy+source).getBytes(StandardCharsets.UTF_8),Base64.NO_WRAP),"text/html","base64");
    }
    private static class Line {
        final String text;final int color,background;
        Line(String text,int color,int background) {this.text=text;this.color=color;this.background=background;}
    }
    private void section(List<Line> rows,String label,String patch) {
        if(patch.isEmpty()) return;
        rows.add(new Line(label,CLAY,0xff363431));
        int before=0,after=0;boolean inHunk=false;
        for(String line:patch.split("\n",5001)) {
            if(rows.size()>5000) {rows.add(new Line("… Preview truncated",DIM,BG));break;}
            Matcher hunk=HUNK.matcher(line);
            if(hunk.find()) {
                before=Integer.parseInt(hunk.group(1));after=Integer.parseInt(hunk.group(2));inHunk=true;
                rows.add(new Line(line,0xffc5bded,0xff363340));continue;
            }
            if(line.startsWith("diff --git ")) inHunk=false;
            if(!inHunk || line.isEmpty() || "+- ".indexOf(line.charAt(0))<0) {rows.add(new Line(line,DIM,BG));continue;}
            boolean plus=line.startsWith("+"),minus=line.startsWith("-");
            String number=Integer.toString(minus?before:after);
            if(!plus) before++;
            if(!minus) after++;
            rows.add(new Line("     ".substring(Math.min(5,number.length()))+number+"  "+line,
                plus?0xffbcd8ff:minus?0xffffb5ad:INK,plus?0xff293344:minus?0xff472e2b:BG));
        }
    }
    void diff(String work,String index) {
        List<Line> rows=new ArrayList<>();
        section(rows,"Working tree",work);section(rows,"Staged",index);
        if(rows.isEmpty()) rows.add(new Line("No changes left in this file.",DIM,BG));
        ListView list=new ListView(getContext());list.setDivider(null);
        list.setAdapter(new BaseAdapter(){
            public int getCount(){return rows.size();}
            public Line getItem(int position){return rows.get(position);}
            public long getItemId(int position){return position;}
            public View getView(int position,View recycled,ViewGroup parent) {
                TextView view=(TextView)recycled;
                if(view==null) {
                    view=new TextView(getContext());view.setTypeface(Typeface.MONOSPACE);view.setTextSize(13);
                    view.setTextDirection(View.TEXT_DIRECTION_LTR);view.setPadding(dp(9),dp(3),dp(9),dp(3));
                }
                Line row=getItem(position);view.setText(row.text);view.setTextColor(row.color);view.setBackgroundColor(row.background);
                return view;
            }
        });
        root.addView(list,new LinearLayout.LayoutParams(-1,0,1));show();
    }
}

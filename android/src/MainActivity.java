package dev.pipocket.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Typeface;
import android.widget.ScrollView;
import android.widget.TextView;
import android.content.*;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import android.speech.RecognizerIntent;
import android.view.*;
import android.webkit.*;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import android.net.http.SslError;

public final class MainActivity extends Activity {
    private static final String ROOT="https://pocket.invalid/";
    private static final String PERMISSION="com.termux.permission.RUN_COMMAND";
    private WebView web;
    private FrameLayout host;
    private SharedPreferences preferences;
    private Pocket pocket;
    ProviderLogin providers;
    private final ImageInput images=new ImageInput(this);
    private final ProjectPicker archives=new ProjectPicker(this);
    private static final int DICTATE=10;
    private int dictationEpoch;
    private Dictation dictation;
    private boolean imeVisible;
    boolean visible;
    private String widgetTap; // Waits here until the page is ready for it.
    private final java.util.ArrayDeque<Uri> shared=new java.util.ArrayDeque<>(); // Pictures from another app, until the page asks.
    private boolean keyboardWanted;
    volatile boolean terminalInput; // Read on the WebView's input thread.

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        pocket=(Pocket)getApplication();
        if(saved==null) heed(getIntent());
        providers=new ProviderLogin(this,pocket);
        preferences=getPreferences(MODE_PRIVATE);
        dictation=new Dictation(this);
        host=new FrameLayout(this);
        web=new ComposerView(this);
        host.addView(web,new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.MATCH_PARENT));
        applyAppearance();
        if(Build.VERSION.SDK_INT>=30) {
            host.setOnApplyWindowInsetsListener((view,insets)->{
                // Back may dismiss the IME without moving focus in the WebView.
                boolean showing=insets.isVisible(WindowInsets.Type.ime());
                if(imeVisible && !showing && web!=null) web.evaluateJavascript("window.imeDismissed?.()",null);
                imeVisible=showing;
                if(Build.VERSION.SDK_INT<35) return view.onApplyWindowInsets(insets);
                // Resize the entire WebView, not its internal document padding, for the IME.
                android.graphics.Insets i=insets.getInsets(WindowInsets.Type.systemBars() |
                    WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(i.left,i.top,i.right,i.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(host);
        WebSettings flags=web.getSettings();
        flags.setJavaScriptEnabled(true);
        flags.setDomStorageEnabled(true);
        flags.setAllowFileAccess(false);
        flags.setAllowContentAccess(false);
        // The interceptor below turns away everything but GitHub's pictures.
        flags.setBlockNetworkLoads(false);
        flags.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage msg) {
                android.util.Log.println(msg.messageLevel()==ConsoleMessage.MessageLevel.ERROR?
                    android.util.Log.ERROR:android.util.Log.WARN,"Sonic",msg.message()+" @"+msg.sourceId()+":"+msg.lineNumber());
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public void onReceivedError(WebView view,WebResourceRequest request,WebResourceError error) {
                if(request.isForMainFrame()) problem("Could not load the Sonic interface.");
            }
            @Override public void onReceivedSslError(WebView view,SslErrorHandler handler,SslError error) {
                String url=error.getUrl();
                if(url!=null && url.startsWith(ROOT)) handler.proceed();
                else handler.cancel();
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest r) {return true;}
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest r) {
                String url=r.getUrl().toString();
                if(url.equals(Render.FRAME)) return Render.frame(MainActivity.this);
                for(String asset:new String[]{"index.html","device.js","effect.js","visuals.js","vendor/words.js","vendor/ghostty.js","syntax.js","markdown.js","tool-output.js","operations.js","review.js","github.js","pull-files.js","attachments.js","inbox.js","projects.js","login.js","routines.js","harness.js","effort.js","fuzzy.js","suggest.js","settings.js","usage.js","terminal.js","editor.js","changes.js","pickup.js","files.js","vendor/diffs.js","onboarding.js","toast.js","dictation.js","turns.js","commit.js","copies.js","updates.js","widget.js","app.js","context.js","style.css","onboarding.css","terminal.css","editor.css","files.css","code-themes.css","fonts/Geist.ttf","fonts/GeistMono.ttf"}) {
                    if(!url.equals(ROOT+asset)) continue;
                    String mime=asset.endsWith(".js")?"application/javascript":asset.endsWith(".css")?"text/css":asset.endsWith(".ttf")?"font/ttf":"text/html";
                    String encoding=asset.endsWith(".ttf")?null:"UTF-8";
                    try {return new WebResourceResponse(mime,encoding,getAssets().open(asset));}
                    catch(IOException e) {
                        android.util.Log.e("Sonic","Missing asset "+asset,e);
                        break;
                    }
                }
                String scheme=r.getUrl().getScheme(),host=r.getUrl().getHost();
                if(!"http".equals(scheme) && !"https".equals(scheme)) return null;
                if("https".equals(scheme) && host!=null && ("github.com".equals(host) || host.endsWith(".githubusercontent.com"))) return null;
                return new WebResourceResponse("text/plain","UTF-8",403,"Blocked",null,new ByteArrayInputStream(new byte[0]));
            }
        });
        web.addJavascriptInterface(new Native(),"Native");
        loadInterface();
    }
    // Reopening Sonic from Recents repeats the intent that first started it. That isn't a tap.
    private void heed(Intent intent) {
        if((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)!=0) return;
        String tap=Intent.ACTION_SEND.equals(intent.getAction()) || Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())?
            shared(intent):pocket.widgets.tapped(intent);
        if(tap!=null) synchronized(this) {widgetTap=tap;}
    }
    // What another app shared. Any app can send this, so it only ever becomes a draft, and only
    // content that was granted with it is read: a file path could point into Sonic's own storage.
    private String shared(Intent intent) {
        try {
            CharSequence text=intent.getCharSequenceExtra(Intent.EXTRA_TEXT),subject=intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
            String words=text==null?"":text.toString().trim();
            if(subject!=null && !words.contains(subject)) words=(subject+"\n"+words).trim();
            if(words.length()>60000) words=words.substring(0,60000);
            java.util.List<Uri> files=new java.util.ArrayList<>();
            if(Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
                java.util.List<Uri> many=intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if(many!=null) files.addAll(many);
            } else files.add(intent.getParcelableExtra(Intent.EXTRA_STREAM));
            synchronized(shared) {
                shared.clear();
                String type=intent.getType();
                if(type!=null && type.startsWith("image/"))
                    for(Uri file:files) if(file!=null && "content".equals(file.getScheme()) && shared.size()<3) shared.add(file);
                if(words.isEmpty() && shared.isEmpty()) return null;
                return new JSONObject().put("action","share").put("text",words).put("images",shared.size()).toString();
            }
        } catch(org.json.JSONException | RuntimeException e) {return null;} // Another app's extras can be anything.
    }
    // Comes before onResume, where the page looks for the tap.
    @Override protected void onNewIntent(Intent intent) {super.onNewIntent(intent);heed(intent);}
    private synchronized String takeTap() {String tap=widgetTap;widgetTap=null;return tap;}
    // Android only shows the keyboard for the window in front, and a tap on the widget is still bringing it there.
    private void showKeyboard() {
        keyboardWanted=web!=null && !web.hasWindowFocus();
        if(web==null || keyboardWanted) return;
        web.requestFocus();
        web.post(()->{if(web!=null) getSystemService(android.view.inputmethod.InputMethodManager.class).showSoftInput(web,0);});
    }
    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if(focused && keyboardWanted) showKeyboard();
    }
    private void loadInterface() {
        try(InputStream in=getAssets().open("index.html")) {
            web.loadDataWithBaseURL(ROOT,new String(in.readAllBytes(),StandardCharsets.UTF_8),"text/html","UTF-8",null);
        } catch(IOException e) {
            android.util.Log.e("Sonic","Could not open index.html",e);
            problem("Sonic could not load its interface. Try reinstalling the app.");
        }
    }
    private static boolean dark(Context context) {
        return (context.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)==Configuration.UI_MODE_NIGHT_YES;
    }
    // Resolve manual overrides against the same resources as Android's system theme.
    Context styleWindow(Window window) {
        String mode=preferences.getString("appearance","system");
        Context palette=this;
        if(!mode.equals("system")) {
            Configuration config=new Configuration(getResources().getConfiguration());
            config.uiMode=(config.uiMode & ~Configuration.UI_MODE_NIGHT_MASK) |
                (mode.equals("dark")?Configuration.UI_MODE_NIGHT_YES:Configuration.UI_MODE_NIGHT_NO);
            palette=createConfigurationContext(config);
        }
        int bg=palette.getColor(R.color.background);
        window.setStatusBarColor(bg);window.setNavigationBarColor(bg);
        View decor=window.getDecorView();
        int light=View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        decor.setSystemUiVisibility((decor.getSystemUiVisibility() & ~light) | (dark(palette)?0:light));
        return palette;
    }
    private void applyAppearance() {
        int bg=styleWindow(getWindow()).getColor(R.color.background);
        host.setBackgroundColor(bg);web.setBackgroundColor(bg);
    }
    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        applyAppearance();
        web.evaluateJavascript("window.systemThemeChanged?.()",null);
    }
    void emit(String line) {
        if(web==null) return;
        String safe=JSONObject.quote(line).replace("\u2028","\\u2028").replace("\u2029","\\u2029");
        web.evaluateJavascript("window.receive(JSON.parse("+safe+"))",null);
    }
    // The page returns the thread epoch, or -1 if its composer cannot take an image.
    void keyboardImage(Uri uri,Runnable done) {
        if(web==null) {done.run();return;}
        web.evaluateJavascript("window.keyboardImage?.() ?? -1",result->{
            int epoch;
            try {epoch=Integer.parseInt(result);} catch(NumberFormatException e) {epoch=-1;}
            if(epoch<0) done.run();
            else images.load(epoch,uri,done);
        });
    }
    private void problem(String reason) {emit("{\"kind\":\"offline\",\"error\":"+JSONObject.quote(reason)+"}");}
    private boolean bundledRuntime() {return pocket.embedded() && !"termux".equals(preferences.getString("runtime","bundled"));}
    private void startLink() {
        if(web==null) return;
        if(bundledRuntime()) {pocket.connect(this);return;}
        if(getPackageManager().getLaunchIntentForPackage("com.termux")==null) {
            problem("Install and open Termux from F-Droid or GitHub first.");return;
        }
        if(checkSelfPermission(PERMISSION)!=PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{PERMISSION},7);return;
        }
        pocket.connect(this);
    }
    @Override public void onRequestPermissionsResult(int id,String[] names,int[] grants) {
        super.onRequestPermissionsResult(id,names,grants);
        boolean granted=grants.length>0 && grants[0]==PackageManager.PERMISSION_GRANTED;
        if(id==9) emit("{\"kind\":\"termux_access\",\"ok\":"+granted+"}");
        if(id==Dictation.PERMISSION) dictation.permission(granted);
        if(id!=7) return;
        if(granted) startLink();
        else problem("Allow ‘Run commands in Termux’ in App info → Permissions → Additional permissions.");
    }
    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if(request==ImageInput.PICK) images.result(result,data);
        if(request==ProjectPicker.PICK) archives.result(result,data);
        if(request==DICTATE) {
            var words=result==RESULT_OK && data!=null ? data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS) : null;
            String text=words==null || words.isEmpty() ? "" : words.get(0);
            images.reply(dictationEpoch,"text",text);
        }
    }
    private void showReport() {
        String report=pocket.report();
        TextView text=new TextView(this);
        int pad=(int)(20*getResources().getDisplayMetrics().density);
        text.setPadding(pad,pad/2,pad,0);text.setTextSize(12);text.setTypeface(Typeface.MONOSPACE);
        text.setTextIsSelectable(true);text.setText(report);
        ScrollView scroll=new ScrollView(this);scroll.addView(text);
        new AlertDialog.Builder(this).setTitle("Diagnostic report").setView(scroll)
            .setPositiveButton("Share",(dialog,which)->startActivity(Intent.createChooser(
                new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,report),"Share report")))
            .setNeutralButton("Copy",(dialog,which)->getSystemService(ClipboardManager.class)
                .setPrimaryClip(ClipData.newPlainText("Sonic diagnostic report",report)))
            .setNegativeButton("Close",null).show();
    }
    // Android offers this to every frame of the WebView, and agents' pages run in frames. So it
    // does nothing without a key, which device.js claims before the page can add any frame.
    public final class Native {
        private final Device device=new Device();
        private final java.util.Map<String,java.lang.reflect.Method> methods=new java.util.HashMap<>();
        private final String key=java.util.UUID.randomUUID().toString();
        private boolean claimed;
        Native() {
            for(var method:Device.class.getDeclaredMethods())
                if(method.isAnnotationPresent(JavascriptInterface.class)) methods.put(method.getName(),method);
        }
        @JavascriptInterface public synchronized String claim() {
            if(claimed) return "";
            claimed=true;return key;
        }
        @JavascriptInterface public String names(String proof) {
            return key.equals(proof)?new org.json.JSONArray(methods.keySet()).toString():"[]";
        }
        @JavascriptInterface public String call(String proof,String name,String json) {
            var method=key.equals(proof)?methods.get(name):null;
            if(method==null) return "{}";
            try {
                var values=new org.json.JSONArray(json);
                Class<?>[] types=method.getParameterTypes();
                Object[] args=new Object[types.length];
                for(int i=0;i<types.length;i++)
                    args[i]=types[i]==int.class?(Object)values.getInt(i):types[i]==boolean.class?(Object)values.getBoolean(i):
                        values.isNull(i)?null:values.getString(i);
                Object value=method.invoke(device,args);
                return value==null?"{}":new JSONObject().put("value",value).toString();
            } catch(org.json.JSONException | ReflectiveOperationException e) {
                android.util.Log.e("Sonic","Device."+name,e);
                return "{}";
            }
        }
    }
    public final class Device {
        @JavascriptInterface public String appearance() {return preferences.getString("appearance","system");}
        @JavascriptInterface public boolean systemDark() {return dark(MainActivity.this);}
        @JavascriptInterface public void setAppearance(String mode) {
            if(!"system".equals(mode) && !"light".equals(mode) && !"dark".equals(mode)) return;
            preferences.edit().putString("appearance",mode).apply();
            runOnUiThread(()->{if(web!=null) applyAppearance();});
        }
        // Let Android handle recording and consent. Only return text to the draft.
        @JavascriptInterface public void dictate(int epoch) {
            runOnUiThread(()->{
                dictationEpoch=epoch;
                Intent voice=new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS,1);
                try {startActivityForResult(voice,DICTATE);}
                catch(ActivityNotFoundException | SecurityException e) {
                    images.reply(epoch,"error","Voice input is unavailable. Try your keyboard’s microphone.");
                }
            });
        }
        // The same on this phone, without Android's speech window. See Dictation and dictation.ts.
        @JavascriptInterface public String speechModels() {return dictation.models();}
        @JavascriptInterface public void downloadSpeech(String model) {if(model!=null) dictation.download(model);}
        @JavascriptInterface public void cancelSpeechDownload() {dictation.cancelDownload();}
        @JavascriptInterface public void deleteSpeech(String model) {if(model!=null) dictation.delete(model);}
        @JavascriptInterface public void startDictation(int epoch,String model,String language) {
            if(model!=null && language!=null) runOnUiThread(()->{if(web!=null) dictation.start(epoch,model,language);});
        }
        @JavascriptInterface public void stopDictation() {runOnUiThread(()->dictation.stop());}
        @JavascriptInterface public void discardDictation() {runOnUiThread(()->dictation.discard());}
        // Set before the terminal takes focus, so the keyboard opens in the right mode.
        @JavascriptInterface public void terminalInput(boolean on) {terminalInput=on;}
        @JavascriptInterface public void pickImage(int epoch) {runOnUiThread(()->images.pick(epoch));}
        @JavascriptInterface public void paste(int epoch) {runOnUiThread(()->images.paste(epoch));}
        // The next picture shared from another app. The page asks once per picture it was told of.
        @JavascriptInterface public void sharedImage(int epoch) {
            runOnUiThread(()->{
                Uri file;
                synchronized(shared) {file=shared.poll();}
                images.load(epoch,file,()->{});
            });
        }
        @JavascriptInterface public boolean embedded() {return pocket.embedded();}
        @JavascriptInterface public String runtime() {return bundledRuntime()?"bundled":"termux";}
        @JavascriptInterface public void setRuntime(String mode) {
            if(!embedded() || mode==null) return;
            if(!"bundled".equals(mode) && !"termux".equals(mode)) return;
            preferences.edit().putString("runtime",mode).apply();
        }
        @JavascriptInterface public String provider() {return bundledRuntime()?ProviderKeys.provider(MainActivity.this):"";}
        @JavascriptInterface public void importZip(String id,String name) {
            if(bundledRuntime() && id!=null && name!=null) runOnUiThread(()->archives.pick(id,name));
        }
        @JavascriptInterface public void exportZip(String cwd) {
            if(bundledRuntime() && cwd!=null) runOnUiThread(()->archives.pick(null,cwd));
        }
        @JavascriptInterface public void manageProvider(String id) {
            if(bundledRuntime() && id!=null) runOnUiThread(()->{if(web!=null) providers.open(id);});
        }
        @JavascriptInterface public void providerAction(String id,String action,String item,String value) {
            if(!bundledRuntime() || id==null || action==null || item==null || value==null) return;
            runOnUiThread(()->{if(web!=null) providers.action(id,action,item,value);});
        }
        @JavascriptInterface public boolean keepAwake() {return pocket.keepAwake();}
        @JavascriptInterface public void setKeepAwake(boolean on) {runOnUiThread(()->pocket.keepAwake(on));}
        @JavascriptInterface public void diagnostics() {runOnUiThread(()->{if(web!=null) showReport();});}
        @JavascriptInterface public String routines() {return pocket.routines.json();}
        @JavascriptInterface public String routineTimes(String id,String type,String spec) {return pocket.routines.upcoming(id,type,spec);}
        @JavascriptInterface public String saveRoutine(String routine) {
            String problem=pocket.routines.save(routine,bundledRuntime()?"bundled":"termux");
            if(problem.isEmpty()) runOnUiThread(()->pocket.routinesChanged());
            return problem;
        }
        @JavascriptInterface public String pauseRoutine(String id,boolean paused) {
            String problem=pocket.routines.pause(id,paused);
            if(problem.isEmpty()) runOnUiThread(()->pocket.routinesChanged());
            return problem;
        }
        @JavascriptInterface public void deleteRoutine(String id) {
            pocket.routines.delete(id);runOnUiThread(()->pocket.routinesChanged());
        }
        @JavascriptInterface public void runRoutine(String id) {runOnUiThread(()->pocket.routineDue(id,true));}
        @JavascriptInterface public void connect() {runOnUiThread(()->startLink());}
        @JavascriptInterface public void disconnect() {runOnUiThread(()->pocket.offline(""));}
        // The home screen widgets: what the page tells them, and the tap that brought you here.
        @JavascriptInterface public void widgets(String state) {
            if(state!=null) runOnUiThread(()->pocket.widgets.page(state,visible));
        }
        @JavascriptInterface public boolean widgetsShowUsage() {return pocket.widgets.showUsage();}
        @JavascriptInterface public String customWidgets() {return pocket.widgets.custom.list();}
        @JavascriptInterface public void addWidget(String name) {
            if(name!=null) runOnUiThread(()->{if(!pocket.widgets.custom.pin(name))
                Toast.makeText(MainActivity.this,"Hold your home screen, then choose Widgets and Sonic.",Toast.LENGTH_LONG).show();});
        }
        @JavascriptInterface public void deleteWidget(String name) {if(name!=null) runOnUiThread(()->pocket.widgets.custom.delete(name));}
        @JavascriptInterface public String widgetTap() {return takeTap();}
        @JavascriptInterface public String updateState() {return pocket.updater.state();}
        @JavascriptInterface public void downloadUpdate(String url,String sha,int bytes,boolean quiet) {
            if(url!=null && sha!=null) pocket.updater.download(url,sha,bytes,quiet);
        }
        @JavascriptInterface public void installUpdate() {runOnUiThread(()->pocket.updater.install(MainActivity.this));}
        @JavascriptInterface public void keyboard() {runOnUiThread(()->showKeyboard());}
        @JavascriptInterface public void notifications() {
            runOnUiThread(()->{
                if(Build.VERSION.SDK_INT>=33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS},8);
            });
        }
        // What setup still needs: Termux itself, then permission to use it.
        @JavascriptInterface public String termuxState() {
            if(getPackageManager().getLaunchIntentForPackage("com.termux")==null) return "missing";
            return checkSelfPermission(PERMISSION)==PackageManager.PERMISSION_GRANTED?"allowed":"installed";
        }
        @JavascriptInterface public void allowTermux() {
            runOnUiThread(()->requestPermissions(new String[]{PERMISSION},9));
        }
        // Installs what Sonic needs in Termux, once Termux accepts commands from other apps.
        @JavascriptInterface public void setupTermux() {runOnUiThread(()->{if(web!=null) pocket.termuxSetup(MainActivity.this);});}
        // Opens an agent's own sign-in in a Termux session. The page can't choose the command.
        @JavascriptInterface public void termuxSignIn(String agent) {
            String command="claude".equals(agent)?"claude auth login":"pi".equals(agent) || "opencode".equals(agent)?agent:null;
            if(command!=null) runOnUiThread(()->{
                if(!bundledRuntime() && pocket.termuxSession(command)) termux();
                else Toast.makeText(MainActivity.this,"Could not open Termux.",Toast.LENGTH_LONG).show();
            });
        }
        @JavascriptInterface public void termux() {
            runOnUiThread(()->{
                Intent intent=getPackageManager().getLaunchIntentForPackage("com.termux");
                if(intent!=null) startActivity(intent);else problem("Termux not found.");
            });
        }
        @JavascriptInterface public void settings() {
            runOnUiThread(()->startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+getPackageName()))));
        }
        @JavascriptInterface public void copy(String value) {
            runOnUiThread(()->getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText(getString(R.string.app_name),value)));
        }
        @JavascriptInterface public void openUrl(String address) {
            runOnUiThread(()->Browser.open(MainActivity.this,address));
        }
        @JavascriptInterface public void send(String line) {runOnUiThread(()->{if(web!=null) pocket.send(line);});}
        @JavascriptInterface public void html(String title,String source) {
            runOnUiThread(()->{if(web!=null) new Review(MainActivity.this,title).html(source);});
        }
        @JavascriptInterface public void render(String title,String html,String theme) {
            if(html!=null) runOnUiThread(()->{if(web!=null) new Review(MainActivity.this,title).render(html,theme);});
        }
        @JavascriptInterface public void diagram(String source,boolean dark) {
            if(source==null || source.length()>32000) return;
            runOnUiThread(()->{if(web!=null) new Review(MainActivity.this,"Mermaid diagram").diagram(source,dark);});
        }
    }
    @Override protected void onStart() {super.onStart();visible=true;pocket.visible(true);}
    // Setup continues when the user comes back from Termux, the browser or a permission dialog.
    @Override protected void onResume() {
        super.onResume();
        pocket.updater.resumed(this);
        if(web!=null) web.evaluateJavascript("window.resumed?.()",null);
    }
    // Out of sight, the microphone goes off. What was said still reaches the draft.
    @Override protected void onStop() {visible=keyboardWanted=false;dictation.stop();pocket.visible(false);super.onStop();}
    @Override public void onBackPressed() {
        web.evaluateJavascript("window.goBack && window.goBack()",result->{if(!"true".equals(result)) moveTaskToBack(true);});
    }
    @Override protected void onDestroy() {
        providers.close();dictation.close();pocket.detach(this);web.destroy();web=null;super.onDestroy();
    }
}

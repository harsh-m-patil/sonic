package dev.pipocket.app;

import android.app.AlertDialog;
import android.content.*;
import android.net.Uri;
import android.os.Build;
import android.text.InputType;
import android.view.*;
import android.view.inputmethod.EditorInfo;
import android.widget.*;
import java.util.*;
import org.json.*;

// Renderer for Pi's AuthInteraction. Browser callbacks and device polling stay
// with Pi. No login URLs, user codes or answers go through the WebView.
final class ProviderLogin {
    private final MainActivity activity;
    private final Pocket pocket;
    private AlertDialog dialog;
    private String flow,provider,title;
    private JSONObject browser;
    private JSONArray catalog;
    private String active;
    private final android.os.Handler timer=new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable timeout=()->{close();toast("Sign-in timed out. Please try again.");};
    private void finishWaiting() {
        timer.removeCallbacks(timeout);pocket.signingIn(false);
    }

    ProviderLogin(MainActivity activity,Pocket pocket) {this.activity=activity;this.pocket=pocket;}
    private void toast(String text) {Toast.makeText(activity,text,Toast.LENGTH_LONG).show();}
    private void show(AlertDialog.Builder builder) {
        if(dialog!=null) dialog.dismiss();
        dialog=builder.create();
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        dialog.setOnCancelListener(d->close());dialog.show();
    }
    private AlertDialog.Builder page(String heading) {
        return new AlertDialog.Builder(activity).setTitle(heading).setNegativeButton("Cancel",(d,w)->close());
    }
    private JSONObject request(String action) {
        try {return new JSONObject().put("action",action).put("flow",flow);}
        catch(JSONException e) {throw new IllegalStateException(e);}
    }
    void close() {
        finishWaiting();
        if(flow!=null) pocket.providerRequest(request("cancel"));
        flow=null;browser=null;catalog=null;
        if(dialog!=null) dialog.dismiss();dialog=null;
    }
    void open() {
        close();flow=UUID.randomUUID().toString();
        if(pocket.providerRequest(request("catalog"))) {
            show(page("Providers").setMessage("Loading sign-in options…"));return;
        }
        flow=null;
        if(ProviderKeys.provider(activity).isEmpty()) {toast("Start Sonic before connecting a provider.");return;}
        // Recovery path when a reset Keystore prevents the bridge from starting.
        show(page("Reset saved accounts?").setMessage("If Sonic cannot unlock your accounts, remove all saved sign-ins on this phone and reconnect. Projects will not be removed.")
            .setPositiveButton("Reset accounts",(d,w)->new Thread(()->{
                boolean ok=ProviderKeys.clear(activity);
                activity.runOnUiThread(()->{if(!activity.isDestroyed()) {if(ok) restart();else toast("Could not reset accounts.");}});
            },"Reset accounts").start()));
    }
    private void restart() {
        close();
        if(!pocket.running()) {pocket.offline("");pocket.connect(activity);}
    }
    private void menu(String heading,List<String> labels,List<Runnable> actions) {
        show(page(heading).setItems(labels.toArray(new String[0]),(d,i)->actions.get(i).run()));
    }
    private void catalog(boolean apiKeys) throws JSONException {
        List<String> labels=new ArrayList<>();List<Runnable> actions=new ArrayList<>();
        if(!apiKeys) {
            for(int i=0;i<catalog.length();i++) {
                JSONObject item=catalog.getJSONObject(i);
                if(!item.has("connected")) continue;
                labels.add((active.equals(item.getString("id"))?"✓ Active: ":"Connected: ")+item.getString("name"));
                actions.add(()->account(item));
            }
        }
        String type=apiKeys?"apiKey":"oauth";
        for(int i=0;i<catalog.length();i++) {
            JSONObject item=catalog.getJSONObject(i);
            if(!item.has(type)) continue;
            String label=item.getString(type);
            if(!apiKeys && item.getString("id").equals("openai-codex")) label="OpenAI Codex via ChatGPT";
            if(apiKeys && !label.toLowerCase(Locale.ROOT).contains(item.optString("name").toLowerCase(Locale.ROOT)))
                label=item.getString("name")+" · "+label;
            labels.add(label);actions.add(()->{
                Runnable login=()->begin(item,"login",apiKeys?"api_key":"oauth");
                if(!item.has("connected")) {login.run();return;}
                show(page("Reconnect "+item.optString("name")+"?")
                    .setMessage("Signing in again replaces the saved connection for this provider. Other providers are kept.")
                    .setPositiveButton("Continue",(d,w)->login.run()));
            });
        }
        if(!apiKeys) {
            labels.add("Use an API key instead…");actions.add(()->{
                try {catalog(true);} catch(JSONException e) {close();}
            });
        }
        menu(apiKeys?"API key providers":"Connect a provider",labels,actions);
    }
    private void account(JSONObject item) {
        String name=item.optString("name");
        AlertDialog.Builder builder=page(name).setMessage((item.optString("connected").equals("oauth")?"Signed in with an account.":"Using an API key.")+
            " Switching providers changes where future tasks are sent. Signing out removes this connection from Sonic only.")
            .setNeutralButton("Sign out",(d,w)->begin(item,"logout",""));
        if(!active.equals(item.optString("id"))) builder.setPositiveButton("Use provider",(d,w)->begin(item,"use",""));
        else builder.setPositiveButton("Back",(d,w)->open());
        show(builder);
    }
    private void begin(JSONObject item,String action,String method) {
        if(pocket.running()) {close();toast("Wait for running tasks to finish.");return;}
        flow=UUID.randomUUID().toString();provider=item.optString("id");title=item.optString("name");browser=null;
        try {
            if(!pocket.providerRequest(request(action).put("provider",provider).put("method",method))) {close();return;}
            show(page(title).setMessage("Connecting…"));
        } catch(JSONException e) {close();}
    }
    private void answer(String id,String value) {
        try {
            pocket.providerRequest(request("answer").put("id",id).put("value",value));
            show(page(title).setMessage("Working…"));
        } catch(JSONException e) {close();}
    }
    private void visit(String url) {
        Uri uri=Uri.parse(url);
        if(!"https".equals(uri.getScheme()) || uri.getHost()==null || uri.getUserInfo()!=null) {toast("Invalid sign-in address.");return;}
        try {activity.startActivity(new Intent(Intent.ACTION_VIEW,uri).addCategory(Intent.CATEGORY_BROWSABLE));}
        catch(ActivityNotFoundException | SecurityException e) {toast("No browser available.");}
    }
    private void browserLink(AlertDialog.Builder builder,String label,String url) {
        builder.setNeutralButton(label,null);show(builder);
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(v->visit(url));
    }
    private void event(JSONObject event) {
        String type=event.optString("type");
        if(type.equals("auth_url") || type.equals("device_code")) {
            pocket.signingIn(true);
            timer.removeCallbacks(timeout);timer.postDelayed(timeout,15*60*1000L);
        }
        if(type.equals("auth_url")) {
            browser=event;
            browserLink(page(title).setMessage(event.optString("instructions","Sign in and return to Sonic.")),"Open browser",event.optString("url"));
            if(activity.visible) visit(event.optString("url"));
        } else if(type.equals("device_code")) {
            String code=event.optString("userCode"),uri=event.optString("verificationUri");
            AlertDialog.Builder builder=page(title).setMessage("Enter this code on "+Uri.parse(uri).getHost()+" and return to Sonic:\n\n"+code+"\n\nOnly approve a request you started. Waiting for authorization…");
            if(event.optBoolean("copyCodeOnConfirm",true)) builder.setPositiveButton("Copy code",null);
            browserLink(builder,"Open browser",uri);
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
                activity.getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Device code",code));
                toast("Code copied");
            });
        } else show(page(title).setMessage(event.optString("message","Signing in…")));
    }
    private void prompt(String id,JSONObject step) throws JSONException {
        String type=step.getString("type"),message=step.getString("message");
        if(type.equals("select")) {
            List<String> labels=new ArrayList<>();List<Runnable> actions=new ArrayList<>();
            JSONArray choices=step.getJSONArray("options");
            for(int i=0;i<choices.length();i++) {
                JSONObject choice=choices.getJSONObject(i);
                labels.add(choice.getString("label"));actions.add(()->answer(id,choice.optString("id")));
            }
            menu(message,labels,actions);return;
        }
        boolean manual=type.equals("manual_code"),secret=type.equals("secret");
        EditText input=new EditText(activity);
        input.setHint(step.optString("placeholder",manual?"Paste code or redirect URL":""));
        input.setSingleLine(true);input.setSaveEnabled(false);
        input.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS|
            (manual || secret?InputType.TYPE_TEXT_VARIATION_PASSWORD:InputType.TYPE_TEXT_VARIATION_NORMAL));
        input.setImeOptions(EditorInfo.IME_ACTION_DONE|EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING|EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        if(Build.VERSION.SDK_INT>=30) input.setImportantForContentCapture(View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS);
        if(secret) message+="\n\nAPI requests may be billed separately from your subscription.";
        AlertDialog.Builder builder=page(title).setMessage(message).setView(input).setPositiveButton("Continue",null);
        String link=secret?keyPage(provider):manual && browser!=null?browser.optString("url"):null;
        if(link!=null) browserLink(builder,manual?"Open browser":"Get key",link);else show(builder);
        dialog.setOnDismissListener(d->input.getText().clear());
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            String value=input.getText().toString().trim();
            if((manual || secret) && value.isEmpty()) {input.setError("Enter a value to continue.");return;}
            if(value.length()>16384) {input.setError("Value too long.");return;}
            answer(id,value);
        });
    }
    // Optional shortcuts only. Login methods and provider choices come from Pi.
    private static String keyPage(String id) {
        switch(id) {
            case "openai":return "https://platform.openai.com/api-keys";
            case "anthropic":return "https://platform.claude.com/settings/keys";
            case "google":return "https://aistudio.google.com/apikey";
            case "openrouter":return "https://openrouter.ai/settings/keys";
            case "cerebras":return "https://cloud.cerebras.ai/platform/api-keys";
            case "deepseek":return "https://platform.deepseek.com/api_keys";
            case "fireworks":return "https://fireworks.ai/account/api-keys";
            case "groq":return "https://console.groq.com/keys";
            case "huggingface":return "https://huggingface.co/settings/tokens";
            case "mistral":return "https://console.mistral.ai/api-keys";
            case "together":return "https://api.together.ai/settings/api-keys";
            case "xai":return "https://console.x.ai/";
            default:return null;
        }
    }
    void receive(JSONObject data) {
        if(flow==null || !flow.equals(data.optString("flow")) || activity.isDestroyed()) return;
        try {
            switch(data.getString("action")) {
                case "catalog":catalog=data.getJSONArray("providers");active=data.optString("active");catalog(false);break;
                case "notify":event(data.getJSONObject("event"));break;
                case "prompt":prompt(data.getString("id"),data.getJSONObject("prompt"));break;
                case "done":
                    String selected=ProviderKeys.provider(activity);
                    toast(selected.isEmpty()?"Signed out":"Active provider: "+selected);
                    restart();break;
                case "error":
                    finishWaiting();
                    show(page("Couldn’t connect").setMessage("Check your connection and try again. If browser login is unavailable, try a device code where offered.").setPositiveButton("Try again",(d,w)->open()));break;
            }
        } catch(JSONException e) {close();toast("Could not display the provider response.");}
    }
}

package dev.pipocket.app;

import android.content.*;
import android.net.Uri;
import android.os.*;
import android.view.WindowManager;
import android.widget.Toast;
import java.util.UUID;
import org.json.*;

// Sonic renders the prompts. Only Pi supplies browser targets. Credential
// snapshots and storage acknowledgments never cross the WebView boundary.
final class ProviderLogin {
    private final MainActivity activity;
    private final Pocket pocket;
    private final Handler timer=new Handler(Looper.getMainLooper());
    private String sheet,flow,url,question,provider;
    private boolean recovery;
    private final Runnable timeout=()->{cancel();error("timeout");};
    ProviderLogin(MainActivity activity,Pocket pocket) {this.activity=activity;this.pocket=pocket;}
    private JSONObject request(String action) throws JSONException {
        return new JSONObject().put("action",action).put("flow",flow);
    }
    private void emit(JSONObject event) throws JSONException {
        if(sheet!=null) activity.emit(event.put("kind","provider").put("flow",sheet).toString());
    }
    private void error(String reason) {
        try {emit(new JSONObject().put("action","error").put("reason",reason));}
        catch(JSONException ignored) {close();}
    }
    private void finish() {
        timer.removeCallbacks(timeout);pocket.signingIn(false);
        flow=url=question=provider=null;
    }
    private void cancel() {
        try {if(flow!=null) pocket.providerRequest(request("cancel"));}
        catch(JSONException ignored) {}
        finish();
    }
    void close() {
        if(sheet==null) return;
        cancel();sheet=null;recovery=false;
        activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }
    void open(String id) {
        close();sheet=id;
        activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        flow=UUID.randomUUID().toString();
        try {
            if(!pocket.running() && pocket.providerRequest(request("catalog"))) return;
            finish();
            recovery=!pocket.running() && !ProviderKeys.provider(activity).isEmpty();
            if(recovery) emit(new JSONObject().put("action","recovery"));else error("startup");
        } catch(JSONException e) {error("startup");}
    }
    private void restart() {
        close();
        if(!pocket.running()) {pocket.offline("");pocket.connect(activity);}
    }
    void action(String id,String action,String item,String value) {
        if(sheet==null || !sheet.equals(id)) return;
        if(action.equals("cancel")) {close();return;}
        if(pocket.running()) {error("busy");return;}
        try {
            switch(action) {
                case "reset":
                    if(!recovery) return;
                    recovery=false;
                    new Thread(()->{
                        boolean ok=ProviderKeys.clear(activity);
                        activity.runOnUiThread(()->{
                            if(!id.equals(sheet)) return;
                            if(ok) restart();else error("storage");
                        });
                    },"Reset accounts").start();return;
                case "login":case "logout":case "use":
                    if(recovery) return;
                    cancel();flow=UUID.randomUUID().toString();provider=item;
                    if(pocket.providerRequest(request(action).put("provider",item).put("method",value))) return;
                    break;
                case "answer":
                    if(!item.equals(question) || value.length()>16384) return;
                    question=null;
                    if(pocket.providerRequest(request(action).put("id",item).put("value",value))) return;
                    break;
                case "visit":if(url!=null) visit(url);return;
                default:return;
            }
        } catch(JSONException ignored) {}
        cancel();error("startup");
    }
    private void visit(String address) {
        Uri uri=Uri.parse(address);
        if(!"https".equals(uri.getScheme()) || uri.getHost()==null || uri.getUserInfo()!=null) return;
        try {activity.startActivity(new Intent(Intent.ACTION_VIEW,uri).addCategory(Intent.CATEGORY_BROWSABLE));}
        catch(ActivityNotFoundException | SecurityException e) {Toast.makeText(activity,"No browser available.",Toast.LENGTH_LONG).show();}
    }
    void receive(JSONObject data) {
        if(flow==null || !flow.equals(data.optString("flow")) || activity.isDestroyed()) return;
        try {
            switch(data.getString("action")) {
                case "done":emit(data);restart();return;
                case "catalog":case "error":finish();emit(data);return;
                case "prompt":
                    question=data.getString("id");
                    if(data.getJSONObject("prompt").getString("type").equals("secret")) url=keyPage(provider);
                    emit(data.put("link",url!=null));return;
                case "notify":
                    JSONObject event=data.getJSONObject("event");
                    String type=event.getString("type");
                    if(type.equals("auth_url") || type.equals("device_code")) {
                        pocket.signingIn(true);
                        timer.removeCallbacks(timeout);timer.postDelayed(timeout,15*60*1000L);
                        String field=type.equals("auth_url")?"url":"verificationUri";
                        url=event.getString(field);event.remove(field);
                        event.put("host",Uri.parse(url).getHost());
                        emit(data);
                        if(type.equals("auth_url") && activity.visible) visit(url);
                    } else emit(data);
                    return;
            }
        } catch(JSONException e) {cancel();error("response");}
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
}

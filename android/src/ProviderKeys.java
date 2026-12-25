package dev.pipocket.app;

import android.app.AlertDialog;
import android.content.*;
import android.net.Uri;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.text.InputType;
import android.util.Base64;
import android.view.*;
import android.view.inputmethod.EditorInfo;
import android.widget.*;
import java.io.IOException;
import java.security.*;
import java.util.Arrays;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;
import static java.nio.charset.StandardCharsets.UTF_8;

final class ProviderKeys {
    private static final String STORE="AndroidKeyStore", ALIAS="dev.pipocket.app.provider.v1";
    private static final String CIPHER="AES/GCM/NoPadding", ENTRY="credential";

    // Only Pi providers with a built-in model catalog and single-key authentication.
    private static final class Choice {
        final String id,name,page;
        Choice(String id,String name,String page) {this.id=id;this.name=name;this.page=page;}
        @Override public String toString() {return name;}
    }
    private static final Choice[] CHOICES={
        new Choice("openai","OpenAI","https://platform.openai.com/api-keys"),
        new Choice("anthropic","Anthropic (Claude)","https://platform.claude.com/settings/keys"),
        new Choice("google","Google Gemini","https://aistudio.google.com/apikey"),
        new Choice("openrouter","OpenRouter","https://openrouter.ai/settings/keys"),
        new Choice("cerebras","Cerebras","https://cloud.cerebras.ai/platform/api-keys"),
        new Choice("deepseek","DeepSeek","https://platform.deepseek.com/api_keys"),
        new Choice("fireworks","Fireworks AI","https://fireworks.ai/account/api-keys"),
        new Choice("groq","Groq","https://console.groq.com/keys"),
        new Choice("huggingface","Hugging Face","https://huggingface.co/settings/tokens"),
        new Choice("mistral","Mistral AI","https://console.mistral.ai/api-keys"),
        new Choice("together","Together AI","https://api.together.ai/settings/api-keys"),
        new Choice("xai","xAI","https://console.x.ai/")
    };

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("provider_keys",Context.MODE_PRIVATE);
    }
    private static int index(String record) {
        for(int i=0;i<CHOICES.length;i++) if(record.startsWith(CHOICES[i].id+":")) return i;
        return -1;
    }
    static String provider(Context context) {
        int i=index(prefs(context).getString(ENTRY,""));
        return i<0 ? "" : CHOICES[i].id;
    }
    private static KeyStore store() throws GeneralSecurityException,IOException {
        KeyStore store=KeyStore.getInstance(STORE);
        store.load(null);
        return store;
    }
    private static SecretKey wrappingKey(boolean create) throws GeneralSecurityException,IOException {
        Key key=store().getKey(ALIAS,null);
        if(key!=null) return (SecretKey)key;
        if(!create) throw new InvalidKeyException();
        KeyGenerator generator=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,STORE);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build());
        return generator.generateKey();
    }
    private static String encode(byte[] bytes) {return Base64.encodeToString(bytes,Base64.NO_WRAP);}

    // A single preference holds id:iv:ciphertext-with-tag. Authenticate the public
    // provider label too, so changing it cannot redirect a key to another service.
    private static byte[] decrypt(String record) throws GeneralSecurityException,IOException {
        String[] parts=record.split(":",-1);
        if(parts.length!=3 || index(record)<0) throw new IOException();
        Cipher cipher=Cipher.getInstance(CIPHER);
        cipher.init(Cipher.DECRYPT_MODE,wrappingKey(false),new GCMParameterSpec(128,Base64.decode(parts[1],Base64.NO_WRAP)));
        cipher.updateAAD(parts[0].getBytes(UTF_8));
        return cipher.doFinal(Base64.decode(parts[2],Base64.NO_WRAP));
    }
    static synchronized String payload(Context context) throws IOException {
        try {
            String record=prefs(context).getString(ENTRY,"");
            if(record.isEmpty()) return encode("{}".getBytes(UTF_8));
            byte[] json=decrypt(record);
            try {return encode(json);} finally {Arrays.fill(json,(byte)0);}
        } catch(GeneralSecurityException | IOException | RuntimeException e) {
            throw new IOException("Could not unlock the saved API key. Forget it and enter it again.");
        }
    }
    private static String encrypt(String id,byte[] json) throws GeneralSecurityException,IOException {
        Cipher cipher=Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE,wrappingKey(true)); // Keystore generates a fresh IV.
        cipher.updateAAD(id.getBytes(UTF_8));
        byte[] encrypted=cipher.doFinal(json);
        return id+":"+encode(cipher.getIV())+":"+encode(encrypted);
    }
    private static synchronized boolean update(Context context,String original,Choice choice,byte[] json)
            throws GeneralSecurityException,IOException {
        SharedPreferences settings=prefs(context);
        if(!original.equals(settings.getString(ENTRY,""))) throw new IOException();
        if(choice!=null && original.startsWith(choice.id+":")) {
            byte[] old=decrypt(original);
            try {if(Arrays.equals(old,json)) return false;} finally {Arrays.fill(old,(byte)0);}
        }
        String next=choice==null ? null : encrypt(choice.id,json);
        if(!settings.edit().putString(ENTRY,next).commit()) {
            // commit can update the in-process preference even when disk I/O fails.
            settings.edit().putString(ENTRY,original.isEmpty()?null:original).commit();
            throw new IOException();
        }
        if(choice==null) {
            // Forget must still work if the keystore is unavailable or was reset.
            try {store().deleteEntry(ALIAS);} catch(GeneralSecurityException | IOException | RuntimeException ignored) {}
        }
        return true;
    }

    static void manage(MainActivity activity,Runnable changed) {
        activity.runOnUiThread(()->{
            if(!activity.isFinishing() && !activity.isDestroyed()) new ProviderKeys(activity,changed);
        });
    }
    private final MainActivity activity;
    private final Runnable changed;
    private final String original;
    private final AlertDialog dialog;
    private final Spinner provider;
    private final EditText input;
    private Choice selected;

    private ProviderKeys(MainActivity activity,Runnable changed) {
        this.activity=activity;this.changed=changed;
        original=prefs(activity).getString(ENTRY,"");
        int saved=index(original);
        boolean replacing=!original.isEmpty();
        String savedName=saved<0 ? "saved" : CHOICES[saved].name;
        AlertDialog.Builder builder=new AlertDialog.Builder(activity).setTitle("Provider API key");
        Context ui=builder.getContext();
        ScrollView scroll=new ScrollView(ui);
        LinearLayout form=new LinearLayout(ui);
        form.setOrientation(LinearLayout.VERTICAL);
        int pad=Math.round(20*ui.getResources().getDisplayMetrics().density);
        form.setPadding(pad,pad/2,pad,0);scroll.addView(form);
        TextView help=new TextView(ui);
        help.setText("Choose an AI provider, then create or paste an API key. Your provider may charge for requests even if you pay for a chat subscription.\n\n"+
            (replacing ? "Saving replaces your "+savedName+" key." : "Sonic stores one key, encrypted on this device."));
        form.addView(help);
        provider=new Spinner(ui,Spinner.MODE_DIALOG);
        provider.setMinimumHeight(Math.round(48*ui.getResources().getDisplayMetrics().density));
        provider.setPrompt("Choose a provider");
        provider.setContentDescription("AI provider");
        ArrayAdapter<Choice> adapter=new ArrayAdapter<>(ui,android.R.layout.simple_spinner_item,CHOICES);
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        provider.setAdapter(adapter);provider.setSelection(Math.max(saved,0));
        selected=CHOICES[Math.max(saved,0)];
        form.addView(provider);
        Button visit=new Button(ui,null,android.R.attr.borderlessButtonStyle);
        visit.setAllCaps(false);visit.setText("Open "+selected.name+" key page");
        visit.setOnClickListener(v->{
            Intent intent=new Intent(Intent.ACTION_VIEW,Uri.parse(selected.page)).addCategory(Intent.CATEGORY_BROWSABLE);
            try {activity.startActivity(intent);}
            catch(ActivityNotFoundException | SecurityException e) {
                Toast.makeText(activity,"No browser available to open this page.",Toast.LENGTH_LONG).show();
            }
        });
        form.addView(visit);
        input=new EditText(ui);
        input.setHint(replacing ? "Paste a new API key" : "Paste your API key");
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD|InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        input.setImeOptions(EditorInfo.IME_ACTION_DONE|EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING|EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        if(Build.VERSION.SDK_INT>=30) input.setImportantForContentCapture(View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS);
        input.setSaveEnabled(false);
        form.addView(input);
        provider.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            public void onItemSelected(AdapterView<?> parent,View view,int position,long id) {
                if(selected!=CHOICES[position]) {
                    // Never carry a draft key over to a different provider.
                    input.getText().clear();input.setError(null);selected=CHOICES[position];
                    visit.setText("Open "+selected.name+" key page");
                }
            }
            public void onNothingSelected(AdapterView<?> parent) {}
        });
        builder.setView(scroll).setNegativeButton("Cancel",null).setPositiveButton("Save",null);
        if(replacing) builder.setNeutralButton("Forget",null);
        dialog=builder.create();
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        dialog.setOnDismissListener(d->input.getText().clear());
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            String key=input.getText().toString().trim();
            if(!key.matches("[!-~]{1,4096}")) {
                input.setError("Enter just the API key, without spaces.");input.requestFocus();return;
            }
            byte[] json=("{\"provider\":"+JSONObject.quote(selected.id)+",\"key\":"+JSONObject.quote(key)+"}").getBytes(UTF_8);
            submit(selected,json);
        });
        if(replacing) dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(v->
            new AlertDialog.Builder(activity).setTitle("Forget your "+savedName+" key?")
                .setMessage("This removes the key from Sonic. It does not cancel it with the provider.")
                .setNegativeButton("Cancel",null).setPositiveButton("Forget",(d,which)->submit(null,null)).show());
    }

    private void busy(boolean saving) {
        dialog.setCancelable(!saving);input.setEnabled(!saving);provider.setEnabled(!saving);
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(!saving);
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(!saving);
        if(!original.isEmpty()) dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setEnabled(!saving);
    }
    private void submit(Choice choice,byte[] json) {
        busy(true);
        new Thread(()->{
            boolean updated;
            try {updated=update(activity,original,choice,json);}
            catch(GeneralSecurityException | IOException | RuntimeException e) {
                activity.runOnUiThread(()->{
                    if(activity.isDestroyed()) return;
                    busy(false);
                    String message=choice!=null && !original.isEmpty() ? "Could not replace the key. Try forgetting the saved key first."
                        : "Could not update the key. Check device storage and try again.";
                    Toast.makeText(activity,message,Toast.LENGTH_LONG).show();
                });
                return;
            } finally {if(json!=null) Arrays.fill(json,(byte)0);}
            activity.runOnUiThread(()->{
                if(!activity.isDestroyed()) dialog.dismiss();
                if(updated) changed.run();
            });
        },"Provider key storage").start();
    }
}

package dev.pipocket.app;

import android.content.*;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.IOException;
import java.util.UUID;
import java.security.*;
import java.util.Arrays;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;
import static java.nio.charset.StandardCharsets.UTF_8;

final class ProviderKeys {
    private static final String STORE="AndroidKeyStore", ALIAS="dev.pipocket.app.provider.v1";
    private static final String CIPHER="AES/GCM/NoPadding", ENTRY="credential";

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("provider_keys",Context.MODE_PRIVATE);
    }
    static String provider(Context context) {
        String record=prefs(context).getString(ENTRY,"");
        int end=record.indexOf(':');
        return end>0?record.substring(0,end):"";
    }
    // ChatGPT asks for a stable, app-generated identifier, not a hardware ID.
    static synchronized String deviceId(Context context) throws IOException {
        SharedPreferences settings=prefs(context);
        String id=settings.getString("device",null);
        if(id!=null) return id;
        id=UUID.randomUUID().toString();
        if(!settings.edit().putString("device",id).commit()) throw new IOException();
        return id;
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
        if(parts.length!=3 || !parts[0].matches("[a-z0-9][a-z0-9-]*")) throw new IOException();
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
            throw new IOException("Could not unlock saved accounts. Reset them and sign in again.");
        }
    }
    private static String encrypt(String id,byte[] json) throws GeneralSecurityException,IOException {
        Cipher cipher=Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE,wrappingKey(true)); // Keystore generates a fresh IV.
        cipher.updateAAD(id.getBytes(UTF_8));
        byte[] encrypted=cipher.doFinal(json);
        return id+":"+encode(cipher.getIV())+":"+encode(encrypted);
    }
    // Acknowledge Pi's login/refresh only after the encrypted write is durable.
    static synchronized boolean save(Context context,String payload) {
        byte[] data=null;
        try {
            data=Base64.decode(payload,Base64.NO_WRAP);
            JSONObject snapshot=new JSONObject(new String(data,UTF_8));
            if(snapshot.length()==0) return clear(context);
            String active=snapshot.getString("provider");
            if(!active.matches("[a-z0-9][a-z0-9-]*") || !snapshot.getJSONObject("credentials").has(active)) return false;
            SharedPreferences settings=prefs(context);
            String previous=settings.getString(ENTRY,null);
            if(settings.edit().putString(ENTRY,encrypt(active,data)).commit()) return true;
            settings.edit().putString(ENTRY,previous).commit();
        } catch(Exception ignored) {
            // Never log credential data, including JSON errors.
        } finally {if(data!=null) Arrays.fill(data,(byte)0);}
        return false;
    }
    static synchronized boolean clear(Context context) {
        if(!prefs(context).edit().remove(ENTRY).commit()) return false;
        try {store().deleteEntry(ALIAS);} catch(GeneralSecurityException | IOException | RuntimeException ignored) {}
        return true;
    }
}

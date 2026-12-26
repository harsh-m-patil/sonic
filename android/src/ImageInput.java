package dev.pipocket.app;

import android.app.Activity;
import android.content.*;
import android.graphics.*;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import org.json.JSONObject;
import java.io.*;

// Only read content granted by the system picker, the keyboard or an explicit paste gesture.
// The WebView never receives a URI or permission to read local files.
final class ImageInput {
    static final int PICK=9;
    private static final int EDGE=1600, LIMIT=1024*1024;
    private final MainActivity activity;
    private int pickerEpoch;

    ImageInput(MainActivity activity) {this.activity=activity;}

    void reply(int epoch,String key,String value) {
        String field=key==null?"":",\""+key+"\":"+JSONObject.quote(value);
        activity.emit("{\"kind\":\"attachment\",\"epoch\":"+epoch+field+"}");
    }
    void pick(int epoch) {
        pickerEpoch=epoch;
        Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE);
        try {activity.startActivityForResult(intent,PICK);}
        catch(ActivityNotFoundException e) {reply(epoch,"error","No image picker available.");}
    }
    void result(int code,Intent intent) {
        if(code!=Activity.RESULT_OK || intent==null) reply(pickerEpoch,null,null);
        else load(pickerEpoch,intent.getData());
    }
    void paste(int epoch) {
        try {
            ClipData clip=activity.getSystemService(ClipboardManager.class).getPrimaryClip();
            if(clip!=null && clip.getItemCount()>0) {
                ClipData.Item item=clip.getItemAt(0);
                if(item.getUri()!=null && (item.getText()==null || clip.getDescription().hasMimeType("image/*"))) {
                    load(epoch,item.getUri());return;
                }
                CharSequence text=item.getText();
                if(text!=null && text.length()>0) {
                    if(text.length()>64000) reply(epoch,"error","Clipboard text exceeds 64,000 characters.");
                    else reply(epoch,"text",text.toString());
                    return;
                }
            }
            reply(epoch,"error","Copy an image or text first.");
        } catch(SecurityException e) {reply(epoch,"error","Could not access the clipboard.");}
    }
    private void load(int epoch,Uri uri) {load(epoch,uri,()->{});}
    // Runs done once the URI is no longer needed.
    void load(int epoch,Uri uri,Runnable done) {
        if(uri==null || !"content".equals(uri.getScheme())) {
            reply(epoch,"error","Choose an image from this device.");done.run();return;
        }
        new Thread(()->{
            try {
                String data=encode(activity.getContentResolver(),uri);
                activity.runOnUiThread(()->reply(epoch,"data",data));
            } catch(IOException | RuntimeException e) {
                activity.runOnUiThread(()->reply(epoch,"error","Could not read this image. Try a different file."));
            } finally {done.run();}
        },"Image import").start();
    }
    private static Bitmap decode(ContentResolver resolver,Uri uri) throws IOException {
        if(Build.VERSION.SDK_INT>=28) {
            return ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver,uri),(decoder,info,source)->{
                decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                int w=info.getSize().getWidth(),h=info.getSize().getHeight();
                double scale=(double)EDGE/Math.max(w,h);
                if(scale<1) decoder.setTargetSize(Math.max(1,(int)(w*scale)),Math.max(1,(int)(h*scale)));
            });
        }
        BitmapFactory.Options options=new BitmapFactory.Options();
        options.inJustDecodeBounds=true;
        try(InputStream in=resolver.openInputStream(uri)) {BitmapFactory.decodeStream(in,null,options);}
        options.inJustDecodeBounds=false;
        options.inSampleSize=1;
        while(Math.max(options.outWidth,options.outHeight)/options.inSampleSize>EDGE) options.inSampleSize*=2;
        try(InputStream in=resolver.openInputStream(uri)) {return BitmapFactory.decodeStream(in,null,options);}
    }
    private static String encode(ContentResolver resolver,Uri uri) throws IOException {
        Bitmap bitmap=decode(resolver,uri);
        if(bitmap==null) throw new IOException();
        try {
            if(bitmap.hasAlpha()) {
                Bitmap opaque=Bitmap.createBitmap(bitmap.getWidth(),bitmap.getHeight(),Bitmap.Config.ARGB_8888);
                Canvas canvas=new Canvas(opaque);
                canvas.drawColor(Color.WHITE);canvas.drawBitmap(bitmap,0,0,null);
                bitmap.recycle();bitmap=opaque;
            }
            ByteArrayOutputStream bytes=new ByteArrayOutputStream();
            for(int quality:new int[]{90,75,55}) {
                bytes.reset();
                if(bitmap.compress(Bitmap.CompressFormat.JPEG,quality,bytes) && bytes.size()<=LIMIT)
                    return Base64.encodeToString(bytes.toByteArray(),Base64.NO_WRAP);
            }
            throw new IOException();
        } finally {bitmap.recycle();}
    }
}

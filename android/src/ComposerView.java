package dev.pipocket.app;

import android.os.Bundle;
import android.view.inputmethod.*;
import android.webkit.WebView;

// WebView does not accept images from keyboards. Advertise support and hand
// committed content (clipboard suggestions, screenshots, stickers) to ImageInput.
final class ComposerView extends WebView {
    private final MainActivity activity;

    ComposerView(MainActivity activity) {super(activity);this.activity=activity;}

    @Override public InputConnection onCreateInputConnection(EditorInfo editor) {
        InputConnection connection=super.onCreateInputConnection(editor);
        if(connection==null) return null;
        editor.contentMimeTypes=new String[]{"image/*"};
        return new InputConnectionWrapper(connection,false) {
            // May run on the WebView's input thread.
            @Override public boolean commitContent(InputContentInfo content,int flags,Bundle options) {
                if(!content.getDescription().hasMimeType("image/*")) return false;
                boolean grant=(flags & InputConnection.INPUT_CONTENT_GRANT_READ_URI_PERMISSION)!=0;
                try {if(grant) content.requestPermission();}
                catch(RuntimeException e) {return false;}
                activity.runOnUiThread(()->activity.keyboardImage(content.getContentUri(),()->{
                    if(grant) content.releasePermission();
                }));
                return true;
            }
        };
    }
}

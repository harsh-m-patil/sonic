package dev.pipocket.app;

import android.os.Bundle;
import android.text.InputType;
import android.view.KeyEvent;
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
        if(activity.terminalInput) {
            // Send each key as it is typed: no autocorrect, suggestions or swipe composition.
            editor.inputType=InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD|InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS;
            editor.imeOptions|=EditorInfo.IME_FLAG_NO_EXTRACT_UI|EditorInfo.IME_FLAG_NO_FULLSCREEN;
            return new InputConnectionWrapper(connection,false) {
                // The page keeps no text to delete from, so pass on the key itself.
                @Override public boolean deleteSurroundingText(int before,int after) {
                    for(int i=0;i<before;i++) press(KeyEvent.KEYCODE_DEL);
                    for(int i=0;i<after;i++) press(KeyEvent.KEYCODE_FORWARD_DEL);
                    return true;
                }
                private void press(int key) {
                    sendKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN,key));
                    sendKeyEvent(new KeyEvent(KeyEvent.ACTION_UP,key));
                }
            };
        }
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

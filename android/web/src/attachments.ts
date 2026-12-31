'use strict';
// Keep image bytes out of WebView localStorage and scoped to the open thread.
let images: PromptImage[]=[], importing=false;
const imageLimit=3;
function photo(image: PromptImage,index: number,removable: boolean) {
  const box=el('div','photo'),thumb=el('img'),label=`Image ${index+1}`;
  thumb.alt=label;thumb.loading='lazy';thumb.src=`data:${image.mimeType};base64,${image.data}`;
  const view=button('',()=>{
    modal('image',label);
    const large=el('img','artifact');large.alt=label;large.src=thumb.src;panel.append(large);
  },'');
  view.setAttribute('aria-label','Preview image '+(index+1));view.append(thumb);box.append(view);
  if(removable) {
    const remove=button('',()=>setImages(images.filter(entry=>entry!==image)),'remove');
    remove.setAttribute('aria-label','Remove image '+(index+1));remove.append(icon('cross'));box.append(remove);
  }
  return box;
}
function userMessage({body,images,imageCount,timestamp,history}: Partial<ChatRow>) {
  const wrap=el('div','user-turn');
  const time=messageTime({timestamp,history});
  const node=el('div','user');
  if(images?.length) {
    const strip=el('div','photos');strip.append(...images.map((image,i)=>photo(image,i,false)));node.append(strip);
  } else if(imageCount) node.append(el('small','',`${imageCount} image${imageCount===1?'':'s'} attached`));
  if(body) node.append(body);
  const text=()=>body || '';
  const copy=copyButton('Copy message',text);copy.classList.add('user-copy');
  wrap.append(time,node,copy);
  return wrap;
}
// Comments on lines of code, made in the editor and sent with the next message.
let notes: Note[]=[]; // {id, path, old, side, line, end, quote, body}. side 'old' is a removed line.
function loadNotes() {
  try {notes=JSON.parse(localStorage.getItem('notes:'+current!.session) || '[]');} catch {notes=[];}
}
function setNotes(next: Note[]) {
  notes=next;if(current) store('notes:'+current.session,notes.length?JSON.stringify(notes):'');
  setImages(images);
}
const notePlace=({path,line,end}: Note)=>`${path}:${line}${end>line?'-'+end:''}`;
function noteChip(note: Note) {
  const box=el('div','note-chip'),place=base(notePlace(note));
  const view=button('',()=>openEditor({path:note.path,old:note.old,line:note.line,diff:note.side==='old'}),'');
  view.setAttribute('aria-label',`Comment on ${place}: ${note.body}`);
  view.append(el('small','',place),el('span','',note.body));
  const remove=button('',()=>setNotes(notes.filter(entry=>entry!==note)),'icon-btn');
  remove.setAttribute('aria-label','Remove comment on '+place);remove.append(icon('cross'));
  box.append(view,remove);return box;
}
function withNotes(message: string) {
  if(!notes.length) return message;
  const list=notes.map((note,i)=>{
    const lines=note.quote.split('\n'),shown=lines.slice(0,8).map((line: string)=>'> '+line.slice(0,200));
    if(lines.length>8) shown.push('> …');
    return `${i+1}. ${notePlace(note)}${note.side==='old'?' (removed, numbered as in the last commit)':''}\n${shown.join('\n')}\n${note.body}`;
  });
  return [message,'Address these review comments:',...list].filter(Boolean).join('\n\n');
}
function setImages(next: PromptImage[]) {
  images=next;
  const tray=$('attachments');tray.replaceChildren(...images.map((image,i)=>photo(image,i,true)),...notes.map(noteChip));
  if(importing) tray.append(el('small','','Loading…'));
  resize();scroll();
}
function beginImport() {
  if(importing || phase!=='ready') return false;
  importing=true;setImages(images);return true;
}
function pasteClipboard() {if(beginImport()) Device.paste(epoch);}
function attachmentResult(e: Partial<BridgeEvent>) {
  if(!importing || e.epoch!==epoch) return;
  importing=false;
  if(e.error) toast(e.error,'failed');
  if(e.text) {
    const start=draft.selectionStart,end=draft.selectionEnd;
    if(draft.value.length-(end-start)+e.text.length>64000) toast('Message would exceed 64,000 characters.','blocked');
    else {draft.setRangeText(e.text,start,end,'end');persistDraft();draft.focus();}
  }
  if(e.data) {
    if(images.length>=imageLimit) toast('Attach up to three images per message.','blocked');
    else {
      const image={type:'image',mimeType:'image/jpeg',data:e.data};
      images.push(image);rpc('store_image',{image});
    }
  }
  setImages(images);
}
// Called by Android when the keyboard inserts an image. A nonnegative epoch
// accepts it; the image then arrives through attachmentResult.
window.keyboardImage=()=>{
  if(document.activeElement!==draft) {toast('Open a thread to paste an image.','blocked');return -1;}
  if(images.length>=imageLimit) {toast('Attach up to three images per message.','blocked');return -1;}
  if(!beginImport()) {toast('Could not add the image yet. Try again in a moment.','failed');return -1;}
  return epoch;
};
function setupAttachments() {
  $('attach').onclick=()=>{if(images.length<imageLimit && beginImport()) Device.pickImage(epoch)};
  $('dictate').onclick=()=>{if(Device.dictate && beginImport()) Device.dictate(epoch)};
  $('attachMenu').onclick=()=>{
    modal('attach','Add');
    const pick=row('photo','Choose image','',()=>{close();$('attach').click()});
    pick.disabled=$('attach').disabled;
    panel.append(pick,row('clipboard','Paste image or text','',()=>{close();pasteClipboard()}));
  };
  // Leave ordinary text paste to the editor. Android can emit a paste event
  // without exposing any clipboard data; use the native bridge in that case.
  draft.addEventListener('paste',async event=>{
    const file=Array.from(event.clipboardData?.files || []).find(f=>f.type.startsWith('image/'));
    if(!file) {
      if(!event.clipboardData?.getData?.('text/plain')) {
        event.preventDefault();pasteClipboard();
      }
      return;
    }
    event.preventDefault();
    if(images.length>=imageLimit) return toast('Attach up to three images per message.','blocked');
    if(!beginImport()) return;
    const target=epoch;
    let bitmap;
    try {
      if(file.size>20*1024*1024) throw Error();
      bitmap=await createImageBitmap(file);
      const canvas=el('canvas'),scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height));
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      const ctx=canvas.getContext('2d')!;ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      for(const quality of [.9,.75,.55]) {
        const data=canvas.toDataURL('image/jpeg',quality).split(',')[1];
        if(data && data.length<4*Math.ceil(1024*1024/3)) return attachmentResult({epoch:target,data});
      }
      throw Error();
    } catch {attachmentResult({epoch:target,error:'Could not paste this image. Try the image picker.'});}
    finally {bitmap?.close();}
  });
}

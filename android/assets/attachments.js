'use strict';
// Keep image bytes out of WebView localStorage and scoped to the open thread.
let images=[], importing=false;
const imageLimit=3;
function photo(image,index,removable) {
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
function userMessage({body,images,imageCount}) {
  const wrap=el('div','user-turn');
  const stamp=new Date();
  const time=el('time','',stamp.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}));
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
function setImages(next) {
  images=next;
  const tray=$('attachments');tray.replaceChildren(...images.map((image,i)=>photo(image,i,true)));
  if(importing) tray.append(el('small','','Loading…'));
  resize();scroll();
}
function beginImport() {
  if(importing || phase!=='ready') return false;
  importing=true;setImages(images);return true;
}
function attachmentResult(e) {
  if(!importing || e.epoch!==epoch) return;
  importing=false;
  if(e.error) toast(e.error);
  if(e.text) {
    const start=draft.selectionStart,end=draft.selectionEnd;
    if(draft.value.length-(end-start)+e.text.length>64000) toast('Message would exceed 64,000 characters.');
    else {draft.setRangeText(e.text,start,end,'end');persistDraft();draft.focus();}
  }
  if(e.data) {
    if(images.length>=imageLimit) toast('Attach up to three images per message.');
    else images.push({type:'image',mimeType:'image/jpeg',data:e.data});
  }
  setImages(images);
}
function setupAttachments() {
  $('attach').onclick=()=>{if(images.length<imageLimit && beginImport()) Device.pickImage(epoch)};
  $('paste').onclick=()=>{if(beginImport()) Device.paste(epoch)};
  $('attachMenu').onclick=()=>{
    modal('attach','Add');
    panel.append(
      button('Choose image',()=>{close();$('attach').click()},'primary'),
      button('Paste image or text',()=>{close();$('paste').click()},'secondary')
    );
  };
  // Leave ordinary text paste to the editor. Some WebViews expose an image as
  // a File, while others only expose it through Android's clipboard service.
  draft.addEventListener('paste',async event=>{
    const file=Array.from(event.clipboardData?.files || []).find(f=>f.type.startsWith('image/'));
    if(!file) return;
    event.preventDefault();
    if(images.length>=imageLimit) return toast('Attach up to three images per message.');
    if(!beginImport()) return;
    const target=epoch;
    let bitmap;
    try {
      if(file.size>20*1024*1024) throw Error();
      bitmap=await createImageBitmap(file);
      const canvas=el('canvas'),scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height));
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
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

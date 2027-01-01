'use strict';
// Files with a rendered preview. Everything else opens in the editor.
const isImage=(name: string)=>/\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
const isPreview=(name: string)=>isImage(name) || /\.(?:md|markdown|html?)$/i.test(name);
let reviewId: string | undefined, reviewBack: (()=>unknown) | undefined;
function reviewRequest(type: string, title: string, props: object={}, back?: ()=>unknown) {
  modal(type,title);
  reviewBack=back;
  panel.append(el('p','loading','Loading…'));
  reviewId=folderRpc(type,props);
}
function reviewResult(e: BridgeEvent) {
  if(e.id!==reviewId || sheet!==(e.command || e.kind)) return;
  panel.replaceChildren();
  if(reviewBack) {
    const back=button('Back',reviewBack,'preview-link');back.prepend(icon('right'));panel.append(back);
  }
  if(e.error) {panel.append(el('p','error',e.error));return;}
  if(e.kind==='artifact') {
    if(e.format==='html') {
      Device.html(e.name!,e.body!);
      panel.append(row('external','Preview again','',()=>Device.html(e.name!,e.body!)),editRow(e));
    } else if(e.format==='markdown') {
      const article=el('article','answer');markdown(article,e.body);panel.append(editRow(e),article);
    } else {
      const image=el('img','artifact');image.alt=e.name!;
      image.onerror=()=>image.replaceWith(el('p','error','Could not decode this image.'));
      image.src=`data:${e.format};base64,${e.body}`;panel.append(image);
      if(/svg/.test(e.format!)) panel.append(editRow(e));
    }
  }
}
const editRow=({path}: BridgeEvent)=>row('edit','Open in editor','',()=>openEditor({path:path!,back:reviewBack}));
function previewFile(path: string,back?: ()=>unknown) {
  if(isPreview(path)) reviewRequest('artifact',base(path),{path},back);
  else openEditor({path,back});
}
function previewSnippet(title: string,body: string) {
  if(/^html?$/i.test(title)) {Device.html('HTML preview',body);return;}
  modal('snippet','Markdown preview');
  const article=el('article','answer');markdown(article,body);panel.append(article);
}

'use strict';
// Files with a rendered preview. Everything else opens in the editor.
const isImage=(name: string)=>/\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
const isPreview=(name: string)=>isImage(name) || /\.(?:md|markdown|html?)$/i.test(name);
// A project's sheet passes its folder, and is a step back from there.
function showChanges(folder='') {
  gitFolder=folder;reviewRequest('changes','Git changes',{},folder?()=>showWorkspace(folder):undefined);
}
let reviewId: string | undefined, reviewBack: (()=>unknown) | undefined;
const treeExpanded=new Map<string, string[]>(); // Project -> the folders to show open.
function reviewRequest(type: string, title: string, props: object={}, back?: ()=>unknown) {
  modal(type,title);
  reviewBack=back;
  panel.append(el('p','loading','Loading…'));
  reviewId=folderRpc(type,props);
}
function reviewResult(e: BridgeEvent) {
  if(projectGit(e)) return;
  if(e.id!==reviewId || sheet!==(e.command || e.kind)) return;
  panel.replaceChildren();
  if(reviewBack) {
    const back=button('Back',reviewBack,'preview-link');back.prepend(icon('right'));panel.append(back);
  }
  if(e.error) {panel.append(el('p','error',e.error));return;}
  if(e.kind==='changes') {
    const label=el('div','line branch-name');
    label.append(icon('branch'),el('span','',e.branch!));panel.append(label);
    if(!e.files!.length) {
      const empty=el('div','empty');empty.append(icon('check'),el('b','','Working tree clean'));panel.append(empty);return;
    }
    const all=button(`Review all ${plural(e.files!.length,'change')}`,()=>reviewChanges(e.files!),'primary review-all');
    if(e.files!.length>1) panel.append(all);
    const byPath=new Map(e.files!.map(file=>[file.path,file]));
    showTree({paths:[...byPath.keys()],status:e.files!.map(file=>({path:file.path,status:gitStatus(file)})),
      notes:Object.fromEntries(e.files!.map(file=>[file.path,gitNote(file)])),open:'open',onOpen:(path: string)=>{
        const folder=gitFolder,back=()=>showChanges(folder),texts=e.files!.filter(file=>!picture(file.path));
        if(picture(path)) previewFile(path,back);
        else openEditor({files:texts,index:texts.indexOf(byPath.get(path)!),diff:true,back});
      }});
  } else if(e.kind==='artifacts') {
    if(!e.paths!.length) {panel.append(el('p','notice','No files in this project.'));return;}
    const project=current!.cwd;
    showTree({paths:e.paths,expanded:treeExpanded.get(project),onOpen:(path: string)=>{
      // Coming back shows the folders that led here.
      const parts=path.split('/');treeExpanded.set(project,parts.slice(0,-1).map((_: string,i: number)=>parts.slice(0,i+1).join('/')));
      previewFile(path,()=>reviewRequest('artifacts','Files'));
    }});
    if(e.truncated) panel.append(el('p','notice',`Showing the first ${e.paths!.length.toLocaleString()} files.`));
  } else if(e.kind==='artifact') {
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

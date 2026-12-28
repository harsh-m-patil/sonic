'use strict';
// Files with a rendered preview. Everything else opens in the editor.
const isImage=name=>/\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
const isPreview=name=>isImage(name) || /\.(?:md|markdown|html?)$/i.test(name);
let reviewId, reviewBack;
function reviewRequest(type,title,props={},back) {
  modal(type,title);
  reviewBack=back;
  panel.append(el('p','loading','Loading…'));
  reviewId=rpc(type,props);
}
function reviewResult(e) {
  if(e.id!==reviewId || sheet!==(e.command || e.kind)) return;
  panel.replaceChildren();
  if(reviewBack) {
    const back=button('Back',reviewBack,'preview-link');back.prepend(icon('right'));panel.append(back);
  }
  if(e.error) {panel.append(el('p','error',e.error));return;}
  if(e.kind==='changes') {
    const label=el('div','line branch-name');
    label.append(icon('branch'),el('span','',e.branch));panel.append(label);
    if(!e.files.length) {
      const empty=el('div','empty');empty.append(icon('check'),el('b','','Working tree clean'));panel.append(empty);return;
    }
    const picture=file=>isImage(file.path) && !/\.svg$/i.test(file.path),texts=e.files.filter(file=>!picture(file));
    const tags={A:'Added',M:'Modified',D:'Deleted',R:'Renamed',C:'Copied',T:'Type changed',U:'Conflict','?':'New file'};
    filterList(panel,e.files.map(file=>({text:file.path.toLowerCase(),value:file})),'Filter changed files',file=>{
      const note=file.index==='?' ? 'Untracked' : [file.index,file.work].map((v,i)=>v===' '?'':(i?'':'Staged · ')+(tags[v]||v)).filter(Boolean).join('  /  ');
      const item=row(picture(file)?'photo':'edit',file.path,note,()=>{
        const back=()=>reviewRequest('changes','Git changes');
        if(picture(file)) previewFile(file.path,back);
        else openEditor({files:texts,index:texts.indexOf(file),diff:true,back});
      });
      item.append(icon('right'));return item;
    });
  } else if(e.kind==='artifacts') {
    const browse=path=>reviewRequest('artifacts','Files',{path});
    panel.append(el('p','path',e.path || base(current.cwd)));
    if(e.path) panel.append(row('up','Parent folder','',()=>browse(e.parent)));
    if(!e.entries.length) {panel.append(el('p','notice','No files in this folder.'));return;}
    filterList(panel,e.entries.map(file=>({text:file.name.toLowerCase(),value:file})),'Filter files and folders',file=>{
      const item=row(file.dir?'folder':isImage(file.name)?'photo':'file',file.name,'',
        ()=>file.dir?browse(file.path):previewFile(file.path,()=>browse(e.path)));
      item.append(icon('right'));return item;
    });
  } else if(e.kind==='artifact') {
    if(e.format==='html') {
      Device.html(e.name,e.body);
      panel.append(row('external','Preview again','',()=>Device.html(e.name,e.body)),editRow(e));
    } else if(e.format==='markdown') {
      const article=el('article','answer');markdown(article,e.body);panel.append(editRow(e),article);
    } else {
      const image=el('img','artifact');image.alt=e.name;
      image.onerror=()=>image.replaceWith(el('p','error','Could not decode this image.'));
      image.src=`data:${e.format};base64,${e.body}`;panel.append(image);
      if(/svg/.test(e.format)) panel.append(editRow(e));
    }
  }
}
const editRow=({path})=>row('edit','Open in editor','',()=>openEditor({path,back:reviewBack}));
function previewFile(path,back) {
  if(isPreview(path)) reviewRequest('artifact',base(path),{path},back);
  else openEditor({path,back});
}
function previewSnippet(title,body) {
  if(/^html?$/i.test(title)) {Device.html('HTML preview',body);return;}
  modal('snippet','Markdown preview');
  const article=el('article','answer');markdown(article,body);panel.append(article);
}

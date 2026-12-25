'use strict';
const isArtifact = name => /\.(?:png|jpe?g|gif|webp|bmp|svg|md|markdown|html?|jsx?|mjs|cjs|tsx?|py|rb|go|rs|java|kt|kts|swift|c|h|cpp|cc|hpp|cs|php|sql|sh|bash|zsh|json|jsonc|ya?ml|toml|ini|css|scss|less|xml|diff|patch|graphql|gql|gradle|properties|lua|r|exs?|erl|hs|ml|scala|vue|wasm)$/i.test(name)
  || /^(?:dockerfile|makefile)$/i.test(name.split('/').pop() || '');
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
    const tags={A:'Added',M:'Modified',D:'Deleted',R:'Renamed',C:'Copied',T:'Type changed',U:'Conflict','?':'New file'};
    filterList(panel,e.files.map((file,index)=>({text:file.path.toLowerCase(),value:{file,index}})),'Filter changed files',({file,index})=>{
      const note=file.index==='?' ? 'Untracked' : [file.index,file.work].map((v,i)=>v===' '?'':(i?'':'Staged · ')+(tags[v]||v)).filter(Boolean).join('  /  ');
      const item=row('edit',file.path,note,()=>{
        if(item.disabled) return;
        item.disabled=true;item.setAttribute('aria-busy','true');
        reviewId=rpc('diff',{index,list:e.id});
      });
      item.append(icon('right'));return item;
    });
  } else if(e.kind==='artifacts') {
    const browse=path=>reviewRequest('artifacts','Artifacts',{path});
    panel.append(el('p','path',e.path || base(current.cwd)));
    if(e.path) panel.append(row('up','Parent folder','',()=>browse(e.parent)));
    if(!e.entries.length) {panel.append(el('p','notice','No previewable files in this folder.'));return;}
    filterList(panel,e.entries.map(file=>({text:file.name.toLowerCase(),value:file})),'Filter files and folders',file=>{
      const item=row(file.dir?'folder':isArtifact(file.name)?'file':'photo',file.name,'',
        ()=>file.dir?browse(file.path):previewFile(file.path,()=>browse(e.path)));
      item.append(icon('right'));return item;
    });
  } else if(e.kind==='artifact') {
    if(e.format==='html') {
      Device.html(e.name,e.body);
      if(reviewBack) reviewBack(); else close();
    } else if(e.format==='markdown') {
      const article=el('article','answer');markdown(article,e.body);panel.append(article);
    } else if(e.format==='source') {
      Device.source(e.name,e.body,e.language || languageFromPath(e.name));
      if(reviewBack) reviewBack(); else close();
    } else {
      const image=el('img','artifact');image.alt=e.name;
      image.onerror=()=>image.replaceWith(el('p','error','Could not decode this image.'));
      image.src=`data:${e.format};base64,${e.body}`;panel.append(image);
    }
  }
}
function diffResult(e) {
  if(sheet!=='changes' || reviewId!==e.id) return;
  for(const button of panel.querySelectorAll('[aria-busy]')) {
    button.disabled=false;button.removeAttribute('aria-busy');
  }
  if(e.error) toast(e.error);
  else Device.diff(e.path,e.work,e.index);
}
function previewFile(path,back) {reviewRequest('artifact',base(path),{path},back);}
function previewSnippet(title,body) {
  if(/^html?$/i.test(title)) {Device.html('HTML preview',body);return;}
  modal('snippet','Markdown preview');
  const article=el('article','answer');markdown(article,body);panel.append(article);
}

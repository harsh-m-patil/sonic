'use strict';
// The open project's files, over its thread: what changed first, then the newest.
// Folders shows the same files one folder at a time.
interface ProjectFile {path: string; time: number; bytes: number; change?: ChangedFile; bulk: boolean}
type FilesView = 'recent' | 'folders' | 'changed' | 'images' | 'docs' | 'code';
const FILE_TYPES: Record<string, string>={ts:'typescript',tsx:'typescript',mts:'typescript',cts:'typescript',js:'javascript',jsx:'javascript',mjs:'javascript',cjs:'javascript',
  json:'json',md:'markdown',markdown:'markdown',css:'css',scss:'css',html:'html',htm:'html',sh:'bash',bash:'bash',zsh:'bash',
  png:'image',jpg:'image',jpeg:'image',gif:'image',webp:'image',bmp:'image',svg:'image',ttf:'font',otf:'font',woff:'font',woff2:'font',txt:'text',log:'text'};
const fileType=(path: string)=>FILE_TYPES[/\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() || ''] || 'default';
const isDoc=(path: string)=>/\.(?:md|markdown|txt|rst|adoc|pdf)$/i.test(path);
const FILE_VIEWS: [FilesView, string, (file: ProjectFile)=>unknown][]=[
  ['recent','Recent',file=>!file.bulk],['folders','Folders',()=>true],['changed','Changed',file=>file.change],
  ['images','Images',file=>!file.bulk && isImage(file.path)],['docs','Docs',file=>!file.bulk && isDoc(file.path)],
  ['code','Code',file=>!file.bulk && !isImage(file.path) && !isDoc(file.path) && fileType(file.path)!=='font']];
const FILES_STEP=100,BULK=100,THUMB_BYTES=1024*1024;
let filesFrom: PageMark | null=null,filesId='',filesCwd='',filesKey='',filesTruncated=false,filesLast='';
let projectFiles: ProjectFile[] | null=null,filesView: FilesView='recent',filesFolder='',filesMore: (()=>void) | null=null;
const filesOpen=()=>!$('files').hidden;

function openFiles() {
  if(!filesOpen()) filesFrom=leavingPage();
  close();
  if(filesCwd!==current!.cwd) {filesCwd=current!.cwd;projectFiles=null;filesKey=filesFolder=filesLast='';filesView='recent';}
  $('filesQuery').value='';page('files');
  if(projectFiles) paintFiles(); // At once, while the list is read again.
  else {
    $('filesViews').replaceChildren();$('filesPath').hidden=true;$('filesNote').textContent=folderLabel(filesCwd);
    $('filesList').replaceChildren(el('p','loading','Loading…'));
  }
  filesId=rpc('artifacts');$('filesBack').focus({preventScroll:true});
}
const closeFiles=()=>returnToPage(filesFrom!);
// Agents may have added or changed files.
function refreshFiles() {if(filesOpen()) filesId=rpc('artifacts');}
function backFiles() {
  if($('filesQuery').value) {$('filesQuery').value='';return paintFiles();}
  if(filesView==='folders' && filesFolder) return showFolder(folderOf(filesFolder));
  closeFiles();
}
function filesListed(e: BridgeEvent) {
  if(e.id!==filesId) return;
  filesId='';
  if(e.error) {
    if(projectFiles) toast(e.error,'failed');
    else $('filesList').replaceChildren(el('p','error',e.error));
    return;
  }
  const {paths=[],times=[],bytes=[],files=[],ignored=[]}=e,key=JSON.stringify([paths,times,files,ignored]);
  if(projectFiles && key===filesKey) return;
  const first=!projectFiles,changes=new Map(files.map(file=>[file.path,file]));
  // A large ignored folder is a build's output. Folders and search still reach it.
  const inside=new Map<string, number>(),ignoring=new Set(ignored);
  const owner=(path: string)=>{for(let at=path.indexOf('/');at>=0;at=path.indexOf('/',at+1)) if(ignoring.has(path.slice(0,at+1))) return path.slice(0,at+1);return '';};
  const owners=ignored.length?paths.map(owner):[];
  for(const folder of owners) if(folder) inside.set(folder,(inside.get(folder) || 0)+1);
  projectFiles=paths.map((path,i)=>({path,time:times[i] || 0,bytes:bytes[i] || 0,change:changes.get(path),bulk:(inside.get(owners[i]!) || 0)>BULK}));
  filesKey=key;filesTruncated=!!e.truncated;
  // The open folder may be gone.
  while(filesFolder && !paths.some(path=>path.startsWith(filesFolder+'/'))) filesFolder=folderOf(filesFolder);
  if(filesOpen()) paintFiles(!first);
}

function fileBytes(bytes: number) {
  if(bytes<1024) return bytes+' B';
  const units=['KB','MB','GB'];let n=bytes/1024,at=0;
  while(n>=1024 && at<2) {n/=1024;at++;}
  return (n<10?n.toFixed(1):Math.round(n))+' '+units[at];
}
function typeIcon(type: string) {const mark=icon('type-'+type);mark.setAttribute('class','file-type');mark.setAttribute('data-type',type);return mark;}
function fileName(path: string,query: string) {
  const name=base(path),label=el('span'),at=query?name.toLowerCase().indexOf(query.toLowerCase()):-1;
  if(at<0) label.textContent=name;
  else label.append(name.slice(0,at),el('mark','',name.slice(at,at+query.length)),name.slice(at+query.length));
  return label;
}
function openFile(path: string,item: HTMLElement) {
  $('filesList').querySelector('.last')?.classList.remove('last');item.classList.add('last');filesLast=path;
  previewFile(path);
}
function fileItem(file: ProjectFile,query: string,note: 'folder' | 'size') {
  const item=button('',()=>openFile(file.path,item),'row'+(file.path===filesLast?' last':'')),label=fileName(file.path,query);
  const small=el('small',note==='folder'?'file-folder':'');
  if(note==='folder') small.append(el('bdi','',folderOf(file.path) || folderLabel(filesCwd)));
  else small.textContent=fileBytes(file.bytes)+(file.time?' · '+githubAgo(file.time):'');
  label.append(small);item.append(typeIcon(fileType(file.path)),label);
  if(file.change) {
    const status=gitStatus(file.change);let lines=lineCounts(file.change);
    if(!lines) {lines=el('span','file-lines');lines.append(status==='untracked' || status==='added'?el('span','new','New'):'Changed');}
    item.append(lines);
  }
  return item;
}
// Each picture is read once its tile is nearly in view, and kept only as small as it is shown.
const thumbnails=new Map<string, HTMLElement>(); // Request -> the tile that waits for it.
function thumbnailResult(e: BridgeEvent) {
  const tile=thumbnails.get(e.id!);
  if(!tile) return false;
  thumbnails.delete(e.id!);
  if(e.error || !e.format?.startsWith('image/')) return true;
  const image=el('img');
  image.onload=()=>{
    const canvas=el('canvas'),scale=Math.min(1,320/Math.max(image.naturalWidth,image.naturalHeight,1));
    canvas.width=Math.max(1,Math.round((image.naturalWidth || 320)*scale));canvas.height=Math.max(1,Math.round((image.naturalHeight || 320)*scale));
    canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);tile.replaceChildren(canvas);
  };
  image.src=`data:${e.format};base64,${e.body}`;return true;
}
let thumbWatch: IntersectionObserver | null=null;
function imageTile(file: ProjectFile) {
  const tile=el('span','thumb'),item=button('',()=>openFile(file.path,item),'');
  tile.append(typeIcon('image'));item.append(tile,el('span','',base(file.path)));
  if(file.bytes<=THUMB_BYTES) {
    if(thumbWatch) {tile.dataset.path=file.path;thumbWatch.observe(tile);}
    else thumbnails.set(rpc('artifact',{path:file.path}),tile);
  }
  return item;
}
function watchThumbnails() {
  thumbWatch?.disconnect();thumbWatch=null;thumbnails.clear();
  if(window.IntersectionObserver) thumbWatch=new window.IntersectionObserver((entries,watch)=>{
    for(const {isIntersecting,target} of entries) if(isIntersecting) {
      watch.unobserve(target);thumbnails.set(rpc('artifact',{path:(target as HTMLElement).dataset.path}),target as HTMLElement);
    }
  },{root:$('filesList'),rootMargin:'200px'});
}

function showFolder(path: string) {
  const deeper=path.length>filesFolder.length,list=$('filesList');
  filesFolder=path;$('filesQuery').value='';paintFiles();
  list.classList.remove('deeper','higher');void list.offsetWidth;list.classList.add(deeper?'deeper':'higher');
}
function paintFolderPath() {
  const nav=$('filesPath'),parts=filesFolder?filesFolder.split('/'):[];
  nav.replaceChildren();
  ['',...parts].forEach((name,i)=>{
    const path=parts.slice(0,i).join('/'),step=button(i?name:folderLabel(filesCwd),()=>{if(path!==filesFolder) showFolder(path);},'');
    if(path===filesFolder) step.setAttribute('aria-current','location');
    if(i) nav.append(icon('right'));
    nav.append(step);
  });
  nav.scrollLeft=nav.scrollWidth;
}
// The folders and files directly inside the open one.
function folderItems(files: ProjectFile[]) {
  const folders=new Map<string, {count: number; changed: number}>(),inside: ProjectFile[]=[],from=filesFolder?filesFolder.length+1:0;
  for(const file of files) {
    const end=file.path.indexOf('/',from);
    if(end<0) {inside.push(file);continue;}
    const name=file.path.slice(from,end),folder=folders.get(name) || {count:0,changed:0};
    folder.count++;if(file.change) folder.changed++;
    folders.set(name,folder);
  }
  const order=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'}).compare;
  return [...[...folders].sort(([a],[b])=>order(a,b)).map(([name,{count,changed}])=>()=>{
    const item=row(typeIcon('folder'),name,plural(count,'file')+(changed?` · ${changed} changed`:''),()=>showFolder((filesFolder?filesFolder+'/':'')+name));
    item.append(icon('right'));return item;
  }),...inside.sort((a,b)=>order(a.path,b.path)).map(file=>()=>fileItem(file,'','size'))];
}
function fileAge(file: ProjectFile) {
  if(file.change) return 'Changed since last commit';
  const days=(Date.now()-file.time)/864e5;
  return days<1?'Last 24 hours':days<7?'This week':'Earlier';
}
// `keep` stays at the same place, for a list that was read again.
function paintFiles(keep=false) {
  const all=projectFiles!,list=$('filesList'),top=list.scrollTop,shown=keep?list.querySelectorAll('.row,.file-grid>button').length:0;
  const query=$('filesQuery').value.trim(),[,name,test]=FILE_VIEWS.find(([id])=>id===filesView)!,folders=filesView==='folders';
  const views=FILE_VIEWS.map(([id,title,matches])=>{
    const count=id==='recent' || id==='folders'?0:all.filter(matches).length;
    if(!count && id!=='recent' && id!=='folders' && id!==filesView) return null;
    const chip=button(title,()=>{filesView=id;paintFiles();$('filesViews').querySelector('[aria-pressed=true]')?.scrollIntoView?.({block:'nearest',inline:'nearest'});},'');
    if(count) chip.append(el('span','',count.toLocaleString()));
    chip.setAttribute('aria-pressed',String(id===filesView));return chip;
  }).filter(chip=>chip!==null);
  const across=$('filesViews').scrollLeft;$('filesViews').replaceChildren(...views);$('filesViews').scrollLeft=across;
  $('filesPath').hidden=!folders;if(folders) paintFolderPath();
  const place=folders && filesFolder?base(filesFolder):'';
  $('filesQuery').placeholder=place?'Find in '+place:'Find a file';$('filesQuery').setAttribute('aria-label',$('filesQuery').placeholder);
  $('filesClear').hidden=!$('filesQuery').value;
  $('filesNote').textContent=`${folderLabel(filesCwd)} · ${filesTruncated?'first ':''}${plural(all.length,'file')}`;

  const scope=folders?all.filter(file=>!filesFolder || file.path.startsWith(filesFolder+'/')):query && filesView==='recent'?all:all.filter(test);
  list.classList.remove('deeper','higher');list.replaceChildren();watchThumbnails();filesMore=null;
  let items: (()=>HTMLElement)[],into: HTMLElement=list,age='';
  if(folders && !query) items=folderItems(scope);
  else {
    const files=query?fuzzyFilter(query,scope,file=>file.path,FILES_STEP):[...scope].sort((a,b)=>+!!b.change-+!!a.change || b.time-a.time);
    if(filesView==='images') {
      items=files.map(file=>()=>imageTile(file));
      if(files.length) {into=el('div','file-grid');list.append(into);}
    } else items=files.map(file=>()=>{
      const next=fileAge(file);
      if(!query && next!==age) list.append(el('h3','',age=next));
      return fileItem(file,query,'folder');
    });
  }
  if(!items.length) {
    const empty=el('div','empty');
    empty.append(icon(query?'search':'file'),el('b','',query?'No files found':filesView==='changed'?'No changes':'No files here'));
    if(query) empty.append(el('p','',`Nothing in ${place || (folders || filesView==='recent'?'this project':name)} matches “${query}”.`));
    list.append(empty);
  }
  // Long lists grow as they are scrolled.
  let at=0;
  const more=(to: number)=>{for(;at<Math.min(to,items.length);at++) into.append(items[at]!());filesMore=at<items.length?()=>more(at+FILES_STEP):null;};
  more(Math.max(FILES_STEP,shown));list.scrollTop=keep?top:0;
}
function setupFiles() {
  $('filesBack').onclick=backFiles;
  $('filesQuery').oninput=()=>{if(projectFiles) paintFiles();};
  $('filesClear').onclick=()=>{$('filesQuery').value='';paintFiles();$('filesQuery').focus();};
  $('filesList').onscroll=()=>{const list=$('filesList');if(list.scrollTop+list.clientHeight>list.scrollHeight-600) filesMore?.();};
}

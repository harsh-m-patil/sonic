'use strict';
// What changed since the last commit: a page that lists the files, and every change in
// one list. That list is a mode of the editor's page, so comments, wrap and Find work
// as they do for one file.
let gitFrom: PageMark | null=null,gitId='',gitAt='',gitKey='',gitLast='',gitSeen: {branch: string; files: ChangedFile[]} | null=null;
const SEARCH_CHANGES=30;
const changesOpen=()=>!$('git').hidden;
// The open thread's changes, or those of the project whose sheet passes its folder.
function showChanges(folder='') {
  if(!changesOpen()) gitFrom=leavingPage();
  close();
  const at=folder || current!.cwd;
  if(at!==gitAt) {gitAt=at;gitSeen=null;gitKey=gitLast='';}
  gitFolder=folder;$('gitQuery').value='';page('git');
  if(gitSeen) paintChanges(); // At once, while they are read again.
  else {
    $('gitNote').textContent=folderLabel(at);$('gitFoot').hidden=true;
    $('gitList').replaceChildren(el('p','loading','Loading…'));
  }
  gitId=folderRpc('changes');$('gitBack').focus({preventScroll:true});
}
const closeChanges=()=>returnToPage(gitFrom!);
function refreshChanges() {if(changesOpen()) gitId=folderRpc('changes');}
function backChanges() {
  if($('gitQuery').value) {$('gitQuery').value='';return paintChanges();}
  closeChanges();
}
function changesListed(e: BridgeEvent) {
  if(projectGit(e) || workChanges(e) || e.id!==gitId) return;
  gitId='';
  if(e.error) {
    if(gitSeen) return toast(e.error,'failed');
    return $('gitList').replaceChildren(/not a git repository/i.test(e.error)?gitBlank('branch','Not a Git repository'):el('p','error',e.error));
  }
  const key=JSON.stringify([e.branch,e.files]);
  if(gitSeen && key===gitKey) return;
  const first=!gitSeen;
  gitSeen={branch:e.branch!,files:e.files!};gitKey=key;
  if(changesOpen()) paintChanges(!first);
}
function gitBlank(symbol: string,title: string) {const empty=el('div','empty');empty.append(icon(symbol),el('b','',title));return empty;}
// `keep` stays at the same place, for a list that was read again.
function paintChanges(keep=false) {
  const {branch,files}=gitSeen!,list=$('gitList'),top=list.scrollTop,note=$('gitNote');
  const ahead=/\[(.+)\]$/.exec(branch)?.[1],sum=(key: 'added' | 'deleted')=>files.reduce((total,file)=>total+(file[key] || 0),0);
  note.replaceChildren(el('span','editor-folder',branchName(branch)+(ahead?' · '+ahead:'')));
  if(sum('added')) note.append(el('span','plus','+'+sum('added')));
  if(sum('deleted')) note.append(el('span','minus','−'+sum('deleted')));
  const long=files.length>SEARCH_CHANGES;
  if(!long) $('gitQuery').value='';
  $('gitFind').hidden=!long;$('gitReview').hidden=files.length<2;$('gitFoot').hidden=!files.length;
  $('gitReview').textContent=`Review all ${plural(files.length,'change')}`;
  const query=$('gitQuery').value.trim(),shown=query?fuzzyFilter(query,files,file=>file.path,files.length):
    [...files.filter(unmerged),...files.filter(file=>!unmerged(file))]; // Conflicts hold up everything else.
  list.replaceChildren(...shown.map(file=>changeItem(file,query)));
  if(!files.length) list.append(gitBlank('check','Working tree clean'));
  else if(!shown.length) list.append(gitBlank('search','No files found'));
  list.scrollTop=keep?top:0;
}
function changeItem(file: ChangedFile,query: string) {
  const {path}=file,item=button('',()=>{
    $('gitList').querySelector('.last')?.classList.remove('last');item.classList.add('last');gitLast=path;
    const texts=gitSeen!.files.filter(other=>!picture(other.path));
    if(picture(path)) previewFile(path);
    else openEditor({files:texts,index:texts.findIndex(other=>other.path===path),diff:true});
  },'row'+(path===gitLast?' last':'')),label=fileName(path,query),about=el('small','change-note'),status=gitStatus(file);
  const say=(text: string,tone='')=>about.append(el('span',tone,text));
  if(unmerged(file)) say('Conflict','minus');
  else {
    if(status==='deleted') say('Deleted','minus');
    else if(status==='added' || status==='untracked') say('New','plus');
    else if(file.old) say('From '+base(file.old));
    if(file.index!==' ' && file.index!=='?') say('Staged');
  }
  const folder=el('span','file-folder');folder.append(el('bdi','',folderOf(path) || folderLabel(gitAt)));about.append(folder);
  label.append(about);item.append(typeIcon(fileType(path)),label);
  const lines=lineCounts(file);if(lines) item.append(lines);
  return item;
}
function lineCounts({added,deleted}: {added?: number; deleted?: number}) {
  if(!added && !deleted) return null;
  const lines=el('span','file-lines');
  if(added) lines.append(el('span','plus','+'+added));
  if(deleted) lines.append(el('span','minus','−'+deleted));
  return lines;
}
function setupChanges() {
  $('gitBack').onclick=backChanges;
  $('gitCommit').onclick=showCommit;
  $('gitReview').onclick=()=>reviewChanges(gitSeen!.files);
  $('gitQuery').oninput=()=>{if(gitSeen) paintChanges();};
}
const GIT_STATUS: Record<string, string>={A:'added',M:'modified',D:'deleted',R:'renamed',C:'added',T:'modified',U:'modified','?':'untracked'};
const gitStatus=(file: ChangedFile)=>GIT_STATUS[[file.index,file.work].find(mark=>mark!==' ')!] || 'modified';
const picture=(path: string)=>isImage(path) && !/\.svg$/i.test(path);

// Loads each file, a few at a time, then lists them all.
// `at` is the file to come back to.
function reviewChanges(files: ChangedFile[],at=0) {
  const folder=gitFolder;
  openReview({title:'All changes',files:files.map(file=>({key:file.path,name:file.path,old:file.old,
    message:picture(file.path)?'Images open on their own.':''})),
    onOpen:(path: string)=>{
      if(picture(path)) return previewFile(path);
      const texts=files.filter(file=>!picture(file.path));
      const from=files.findIndex(file=>file.path===path);
      openEditor({files:texts,index:texts.findIndex(file=>file.path===path),diff:true,back:()=>{gitFolder=folder;reviewChanges(files,from);}});
    },drawn:(view: ReviewView)=>{if(at) opened!.at=view.jump(at);}});
}
const reviewCalls=new Map<string, {source: ReviewSource; file: ReviewFile}>(); // Request -> the file in the list that is waiting for it.
function openReview(source: ReviewSource) {
  const folder=gitFolder;
  if(!folder && !isReady()) return toast('Wait for the thread to open, then try again.','blocked');
  if(!editorOpen()) editorFrom=leavingPage();
  close();dropEditor();gitFolder=folder;
  opened={review:source,path:'',at:0};
  page('editor');paintEditor();
  $('editorBody').replaceChildren(el('p','loading','Loading…'));
  const waiting=source.files.filter(file=>!file.message);
  source.next=()=>{
    const file=waiting.shift();
    if(!file) {if(![...reviewCalls.values()].some(call=>call.source===source)) drawReview(source);return;}
    reviewCalls.set(source.load?source.load(file):folderRpc('file',{path:file.key,old:file.old}),{source,file});
    $('editorBody').replaceChildren(el('p','loading',`Loading ${source.files.length-waiting.length} of ${source.files.length}…`));
  };
  for(let i=Math.max(1,Math.min(4,waiting.length));i;i--) source.next();
}
// Answers to the requests for files that the list made.
function reviewFile(e: BridgeEvent) {
  const call=reviewCalls.get(e.id!);
  if(!call) return false;
  reviewCalls.delete(e.id!);
  const {source,file}=call;
  if(opened?.review!==source) return true;
  if(e.error) file.message=e.error;
  else {
    file.body=readText(e.body!).body;file.base=e.base==null?null:readText(e.base).body;file.removed=!!e.removed;
    // Comments follow their text to where it is now.
    if(!source.load) {opened!.path=file.key;settleNotes(file.body);opened!.path='';}
  }
  source.next!();return true;
}
async function drawReview(source: ReviewSource) {
  if(source.drawing) return;
  source.drawing=true;
  const gone=()=>opened?.review!==source;
  try {
    const vendor=await loadDiffs();
    if(gone()) return;
    for(const file of source.files) {
      if(file.message) continue;
      try {
        file.diff=vendor.compare({name:file.name,old:file.old,before:file.base ?? '',after:file.body,removed:file.removed});
        if(!file.diff!.hunks.length) file.message=file.old?'Renamed without changes.':'No changes to show.';
      } catch(error) {file.message=(error as Error).message;}
      if(file.message) file.diff=null;
    }
    $('editorBody').replaceChildren();
    const view=vendor.review({parent:$('editorBody'),files:source.files,wrap:localStorage.getItem('wrapCode')==='1',
      drawNote,onOpen:source.onOpen,onLine:source.load?()=>{}:reviewPick});
    code=reviewCode(view,source);
    view.onScroll((at: number)=>{if(!gone()) {opened!.at=at;paintEditor();}});
    source.drawn?.(view);code!.setNotes(notes);paintEditor();
  } catch(error) {if(!gone()) $('editorBody').replaceChildren(el('p','error',(error as Error).message));}
}
// The list, seen as the editor sees one file: the one whose lines were last chosen.
function reviewCode(view: ReviewView,source: ReviewSource): CodeView {
  return {
    view,
    text:()=>'',places:()=>[],stats:()=>null,setEditable() {},
    lines:(side,from,to)=>view.lines(opened!.path,side,from,to),
    pick:lines=>view.pick(opened!.path,lines),
    // Comments for the agent.
    setNotes() {
      for(const file of source.files) view.setNotes(file.key,source.load?[]:fileNotes().filter(note=>note.path===file.key));
    },
    find:()=>view.find(),setWrap:on=>view.setWrap(on),jump:step=>view.jump(step),
    get scroll() {return view.scroll;},set scroll(top) {view.scroll=top;},
    destroy:()=>view.destroy()
  };
}
function reviewPick(key: string,line: {side: Side; line: number},extend?: boolean) {
  if(opened!.path!==key) {dropChoice();opened!.path=key;opened!.old=opened!.review!.files.find(file=>file.key===key)?.old;}
  pickLines(line,extend);
}
function paintReview() {
  const {title,files}=opened!.review!;
  $('editorTitle').textContent=title;
  const note=$('editorNote');note.replaceChildren(el('span','',plural(files.length,'file')));note.hidden=false;
  const total=files.reduce((sum,file)=>{
    for(const hunk of file.diff?.hunks || []) {sum.added+=hunk.additionLines;sum.deleted+=hunk.deletionLines;}
    return sum;
  },{added:0,deleted:0});
  if(total.added || total.deleted) note.append(el('span','plus','+'+total.added),el('span','minus','−'+total.deleted));
  for(const id of ['editorPreview','editorEdit','editorDiff','editorUndo','editorRedo','editorOutdent','editorIndent']) $(id).hidden=true;
  $('editorPrevious').hidden=$('editorNext').hidden=$('editorPlace').hidden=files.length<2;
  $('editorPrevious').disabled=!opened!.at;$('editorNext').disabled=opened!.at!>=files.length-1;
  $('editorPlace').textContent=`${opened!.at!+1}/${files.length}`;
  $('editorWrap').disabled=$('editorFind').disabled=!code;
  $('editorWrap').setAttribute('aria-pressed',String(localStorage.getItem('wrapCode')==='1'));
  $('editorComments').hidden=!notes.length || !!gitFolder;
  $('editorComments').querySelector('span')!.textContent=String(notes.length);
}

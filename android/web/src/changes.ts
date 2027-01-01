'use strict';
// What changed, seen as a whole: folder trees for Files and Git changes, and every
// change in one list. That list is a mode of the editor's page, so comments, wrap
// and Find work as they do for one file. vendor/trees.js draws the trees.
const loadTrees=()=>loadVendor('trees','SonicTrees');

// A tree in the open sheet. The sheet may change or close while the library loads.
let fileTree: {destroy(): void} | null=null;
function showTree(options: object) {
  const area=el('div','file-tree');panel.append(area);
  const draw=(vendor: Vendors['SonicTrees'])=>{
    if(!area.isConnected) return;
    fileTree?.destroy();fileTree=vendor.show({parent:area,...options});
  };
  // Drawn at once after the first time, so the sheet doesn't jump.
  if(window.SonicTrees) return draw(window.SonicTrees);
  loadTrees().then(draw).catch(error=>area.replaceChildren(el('p','error',error.message)));
}
const GIT_STATUS: Record<string, string>={A:'added',M:'modified',D:'deleted',R:'renamed',C:'added',T:'modified',U:'modified','?':'untracked'};
const gitStatus=(file: ChangedFile)=>GIT_STATUS[[file.index,file.work].find(mark=>mark!==' ')!] || 'modified';
const gitNote=(file: ChangedFile)=>unmerged(file)?'Conflict':file.old?'from '+base(file.old):file.index!==' ' && file.index!=='?'?'Staged':'';
const picture=(path: string)=>isImage(path) && !/\.svg$/i.test(path);

// Loads each file, a few at a time, then lists them all.
// `at` is the file to come back to.
function reviewChanges(files: ChangedFile[],at=0) {
  const folder=gitFolder,back=()=>showChanges(folder);
  openReview({title:'All changes',files:files.map(file=>({key:file.path,name:file.path,old:file.old,
    message:picture(file.path)?'Images open on their own.':''})),
    onOpen:(path: string)=>{
      if(picture(path)) return previewFile(path,back);
      const texts=files.filter(file=>!picture(file.path));
      const from=files.findIndex(file=>file.path===path);
      openEditor({files:texts,index:texts.findIndex(file=>file.path===path),diff:true,back:()=>{gitFolder=folder;reviewChanges(files,from);}});
    },drawn:(view: ReviewView)=>{if(at) opened!.at=view.jump(at);},back});
}
const reviewCalls=new Map<string, {source: ReviewSource; file: ReviewFile}>(); // Request -> the file in the list that is waiting for it.
function openReview(source: ReviewSource) {
  const folder=gitFolder;
  if(!folder && phase!=='ready') return toast('Wait for the thread to open, then try again.','blocked');
  if(!editorOpen()) editorFrom=leavingPage();
  close();dropEditor();gitFolder=folder;
  opened={review:source,path:'',at:0};
  page('editor');paintEditor();
  $('editorBody').replaceChildren(el('p','loading','Loading…'));
  const waiting=source.files.filter(file=>!file.message);
  source.next=()=>{
    const file=waiting.shift();
    if(!file) {if(![...reviewCalls.values()].some(call=>call.source===source)) drawReview(source);return;}
    reviewCalls.set(folderRpc('file',{path:file.key,old:file.old}),{source,file});
    $('editorBody').replaceChildren(el('p','loading',`Loading ${source.files.length-waiting.length} of ${source.files.length}…`));
  };
  for(let i=Math.max(1,Math.min(4,waiting.length));i;i--) source.next();
}
// Answers to 'file' requests that the list made.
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
    opened!.path=file.key;settleNotes(file.body);opened!.path='';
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
      drawNote,onOpen:source.onOpen,onLine:reviewPick});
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
      for(const file of source.files) view.setNotes(file.key,fileNotes().filter(note=>note.path===file.key));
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

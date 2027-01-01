'use strict';
// A full page for one file: read it, compare it with the last commit, comment on
// its lines and edit it. vendor/diffs.js draws the code, its changes and conflicts.
let code: CodeView | null=null,opened: Opened | null=null,editorId='',editorFrom: PageMark | null=null;
let choice: LineRange | null=null; // The lines being commented on: {side,line,end}, plus the id of an existing comment.
let saving: {id: string; then?: (()=>unknown) | null; body: string} | null=null; // {id, then, body} until the bridge answers.
const editorOpen=()=>!$('editor').hidden;
// target: {path, old, line, side, diff, back} or, from Git changes, {files, index, diff, back}.
function openEditor(target: EditorTarget) {
  const folder=gitFolder;
  if(!folder && phase!=='ready') return toast('Wait for the thread to open, then try again.','blocked');
  if(!editorOpen()) editorFrom=leavingPage();
  close();dropEditor();gitFolder=folder;
  const file=target.files?.[target.index!] || target;
  opened={...target,path:file.path!,old:file.old,cwd:folder || current!.cwd};
  page('editor');paintEditor();
  $('editorBody').replaceChildren(el('p','loading','Loading…'));
  editorId=folderRpc('file',{path:opened.path,old:opened.old});
}
// Text with its line endings set aside. The editor would make mixed ones uniform.
function readText(raw: string) {
  const eol=raw.includes('\r\n')?'\r\n':'\n',body=raw.replace(/\r\n/g,'\n');
  return {body,eol,mixed:body.includes('\r') || eol==='\r\n' && body.replace(/\n/g,'\r\n')!==raw};
}
async function fileResult(e: BridgeEvent) {
  if(reviewFile(e)) return;
  if(e.id!==editorId || !opened) return;
  if(e.error) {
    if(!opened.refreshing) $('editorBody').replaceChildren(el('p','error',e.error));
    opened.refreshing=false;return;
  }
  const refreshing=opened.refreshing;opened.refreshing=false;
  // Don't replace text while it is being worked on, or when nothing moved.
  if(refreshing && (opened.editing || opened.dirty || choice || e.version===opened.version && e.base===opened.rawBase)) return;
  const scroll=refreshing && code ? code.scroll : null,text=readText(e.body!);
  const committed=e.base==null?null:readText(e.base).body;
  Object.assign(opened,{path:e.path!,version:e.version,rawBase:e.base,eol:text.eol,removed:!!e.removed,
    locked:e.locked || (text.mixed?'This file mixes line endings, so it can’t be edited here.':'')});
  let body=text.body;
  const kept=readUnsaved(opened.cwd!,e.path!);
  if(kept) {
    if(!opened.locked && kept.body!==body) {
      // An older version makes saving ask before it replaces newer changes.
      opened.version=kept.version;body=kept.body;opened.editing=opened.dirty=true;toast('Unsaved changes restored.');
    } else clearUnsaved(opened.cwd!,e.path!);
  }
  opened.comparable=!opened.removed && committed!=null && committed!==body;
  opened.diff=opened.comparable && !!opened.diff;
  opened.past=[];
  settleNotes(body);
  await drawCode(body,{scroll,line:opened.line});
}
const CONFLICT=/^<{7}(?: |$)[\s\S]*^={7}$[\s\S]*^>{7}(?: |$)/m;
// What Git reports for a file that a merge couldn't settle.
const unmerged=(file?: {index?: string; work?: string})=>!!file && (/U/.test(file.index!+file.work) || /^(AA|DD)$/.test(file.index!+file.work));
const committedText=()=>opened!.rawBase==null?null:readText(opened!.rawBase).body;
// Shows `body` in the view that suits it: conflicts to settle, a diff to read, or the editor.
async function drawCode(body: string,{scroll,line}: {scroll?: number | null; line?: number}={}) {
  const target=opened!,turn=target.turn=(target.turn || 0)+1,gone=()=>opened!==target || target.turn!==turn;
  const committed=committedText() ?? '',wrap=localStorage.getItem('wrapCode')==='1',name=base(target.path);
  const settling=!target.editing && !target.removed && !target.locked && unmerged(target.files?.[target.index!]) && CONFLICT.test(body);
  let made: CodeView;
  try {
    const vendor=await loadDiffs();
    if(gone()) return;
    $('editorBody').replaceChildren();code?.destroy();code=null;
    target.conflicts=settling?vendor.conflictsIn(body):0;
    if(target.conflicts) made=vendor.resolve({parent:$('editorBody'),body,name,wrap,onResolve(left: number,was: string) {
      target.past!.push(was);target.dirty=true;target.conflicts=left;
      if(left) return paintEditor();
      toast('All conflicts are settled. Save to keep the result.');
      changeBody(code!.text());
    }});
    else made=vendor.create({parent:$('editorBody'),body,base:target.rawBase==null?null:committed,name,removed:target.removed,diff:target.diff,
      editable:!!target.editing,wrap,line,drawNote,onLine:pickLines,onSave:()=>{if(opened?.editing) saveEditor();},
      onChange:()=>{if(opened && !opened.dirty) {opened.dirty=true;paintEditor();}}});
  } catch(err) {if(!gone()) $('editorBody').replaceChildren(el('p','error',(err as Error).message));return;}
  code=made!;code.setNotes(fileNotes());
  if(scroll!=null) code.scroll=scroll;
  target.stats=target.comparable?code.stats():null;
  paintEditor();
}
// Shows another version of the text, not yet saved.
function changeBody(body: string) {
  const committed=committedText(),scroll=code!.scroll;
  opened!.comparable=committed!=null && committed!==body;opened!.dirty=opened!.past!.length>0;
  opened!.diff=opened!.comparable && (opened!.diff || opened!.wasDiff);
  settleNotes(body);return drawCode(body,{scroll});
}
// Puts back the last commit's lines for the change being looked at. Saving makes it real.
function undoChange() {
  const next=code!.without!(choice!)!;
  opened!.past!.push(code!.text());opened!.wasDiff=true;dropChoice();changeBody(next);
  toast('Change undone. Save to keep it that way.');
}
function drawNote(note: Note) {
  const box=el('div','diff-note'),card=button(note.body,()=>editNote(note.id),'');
  card.setAttribute('aria-label','Edit comment: '+note.body);box.append(card);return box;
}
function paintEditor() {
  if(!opened) return;
  if(opened.review) return paintReview(),paintAnnotate();
  const {path,files,index,editing:edits,comparable,diff,removed,locked,stats,dirty}=opened;
  const folder=path.split('/').slice(0,-1).join('/');
  $('editorTitle').textContent=base(path);
  const note=$('editorNote');note.replaceChildren();
  if(removed) note.append(el('span','minus','Deleted'));
  if(opened.conflicts) note.append(el('span','minus',plural(opened.conflicts,'conflict')));
  if(stats) note.append(el('span','plus','+'+stats.added),el('span','minus','−'+stats.deleted));
  if(dirty) note.append(el('span','','Unsaved'));
  if(folder) note.append(el('span','editor-folder',folder));
  note.hidden=!note.childElementCount;
  $('editorPreview').hidden=!code || removed || !/\.(html?|md|markdown)$/i.test(path);
  $('editorEdit').hidden=!code;$('editorEdit').textContent=edits || dirty?'Save':'Edit';
  $('editorEdit').disabled=!!saving;$('editorEdit').classList.toggle('locked',!!locked);
  for(const id of ['editorRedo','editorOutdent','editorIndent']) $(id).hidden=!edits;
  $('editorUndo').hidden=!edits && !opened.past?.length;
  $('editorPrevious').hidden=$('editorNext').hidden=$('editorPlace').hidden=!!edits || !(files?.length!>1);
  $('editorPrevious').disabled=!index;$('editorNext').disabled=!files || index===files.length-1;
  $('editorPlace').textContent=files?`${index!+1}/${files.length}`:'';
  $('editorDiff').hidden=!code || !comparable || !!opened.conflicts;$('editorDiff').setAttribute('aria-pressed',String(!!diff));
  $('editorWrap').disabled=$('editorFind').disabled=!code;
  $('editorWrap').setAttribute('aria-pressed',String(localStorage.getItem('wrapCode')==='1'));
  $('editorComments').hidden=!notes.length || !!edits || !!gitFolder;
  $('editorComments').querySelector('span')!.textContent=String(notes.length);
  $('editorComments').setAttribute('aria-label',`Go to your message with ${notes.length} comment${notes.length===1?'':'s'}`);
  paintAnnotate();
}

// Comments
const linesLabel=({line,end}: LineRange)=>line===end?'Line '+line:`Lines ${line}–${end}`;
// The whole list takes every comment; it sorts them by file itself.
// Comments go into the open thread's message, so a project without one has none.
const fileNotes=()=>gitFolder?[]:opened?.review?notes:notes.filter(note=>note.path===opened?.path);
function pickLines({side,line}: {side: Side; line: number},extend?: boolean) {
  if(choice?.id) {choice=null;$('noteText').value='';}
  if(extend && choice?.side===side && !(choice.line===line && choice.end===line))
    choice={side,line:Math.min(choice.line,line),end:Math.max(choice.end,line)};
  else choice=choice?.side===side && choice.line===line && choice.end===line ? null : {side,line,end:line};
  code!.pick(choice);paintAnnotate();
}
function editNote(id: string) {
  const note=notes.find(entry=>entry.id===id),place=code!.places().find(entry=>entry.id===id);
  if(!note) return;
  if(opened!.review) {opened!.path=note.path;opened!.old=note.old;}
  choice={side:note.side,line:note.line,end:note.end,...place,id};
  $('noteText').value=note.body;code!.pick(choice);paintAnnotate();
}
function paintAnnotate() {
  $('annotate').hidden=!choice;
  if(!choice) return;
  $('noteLines').textContent=linesLabel(choice)+(choice.side==='old'?' · removed':'');
  $('noteHint').hidden=choice.side==='old' && !opened!.removed || !!choice.id;
  $('noteDelete').hidden=!choice.id;
  $('noteUndo').hidden=!!choice.id || !!opened!.locked || code!.without?.(choice)==null;
  $('noteEntry').hidden=!!gitFolder;
  if(gitFolder) $('annotate').hidden=$('noteUndo').hidden; // Undoing a change is all there is to do.
  $('noteAdd').textContent=choice.id?'Update':'Add';
  $('noteAdd').disabled=!$('noteText').value.trim();
}
function dropChoice() {
  if(choice?.id) $('noteText').value='';
  choice=null;code?.pick(null);paintAnnotate();
}
function addNote() {
  const body=$('noteText').value.trim();
  if(!body || !choice || !code) return;
  const {side,line,end,id}=choice;
  if(id) setNotes(notes.map(note=>note.id===id?{...note,body}:note));
  else setNotes([...notes,{id:uuid(),path:opened!.path,old:opened!.old,side,line,end,quote:code!.lines(side,line,end),body}]);
  $('noteText').value='';$('noteText').blur();choice=null;code.pick(null);
  code.setNotes(fileNotes());paintEditor();
  toast(id?'Comment updated.':'Comment added to your message.');
}
// Lines move when a file changes. Follow each comment's text to the nearest match.
function settleNotes(body: string) {
  if(gitFolder) return;
  const lines=body.split('\n');
  let moved=false;
  const next=notes.map(note=>{
    if(note.path!==opened!.path ||  note.side==='old') return note;
    const size=note.end-note.line,fits=(at: number)=>at>=0 && lines.slice(at,at+size+1).join('\n')===note.quote,from=note.line-1;
    if(fits(from)) return note;
    for(let step=1;step<lines.length;step++) for(const at of [from-step,from+step])
      if(fits(at)) {moved=true;return {...note,line:at+1,end:at+1+size};}
    return note;
  });
  if(moved) setNotes(next);
}

// Editing
function unsavedKey(cwd: string,file: string) {return cwd+'\n'+file;}
function readUnsavedStore(): Record<string, Unsaved> {
  try {
    const raw=JSON.parse(localStorage.getItem('unsaved') || 'null');
    if(!raw) return {};
    if(raw.cwd && raw.path && 'body' in raw) return {[unsavedKey(raw.cwd,raw.path)]:raw}; // Older single-file shape.
    return typeof raw==='object' && !Array.isArray(raw)?raw:{};
  } catch {return {};}
}
function writeUnsavedStore(all: Record<string, Unsaved>) {
  if(!Object.keys(all).length) store('unsaved','');
  else store('unsaved',JSON.stringify(all));
}
function readUnsaved(cwd: string,file: string) {return readUnsavedStore()[unsavedKey(cwd,file)] || null;}
function clearUnsaved(cwd: string,file: string) {
  const all=readUnsavedStore();delete all[unsavedKey(cwd,file)];writeUnsavedStore(all);
}
// Android can end Sonic in the background, and a lost connection closes this page.
function keepUnsaved() {
  if(!opened?.dirty || !code || !opened.cwd) return;
  const all=readUnsavedStore();
  all[unsavedKey(opened.cwd,opened.path)]={cwd:opened.cwd,path:opened.path,version:opened.version,body:code.text()};
  writeUnsavedStore(all);
}
function editFile() {
  if(!code) return;
  if(opened!.locked) return toast(opened!.locked,'blocked');
  const line=choice?.side==='new'?choice.line:undefined,redraw=opened!.conflicts;
  opened!.editing=true;dropChoice();paintEditor();
  if(redraw) return drawCode(code.text(),{line}).then(()=>{if(opened?.editing) code?.focus!();});
  code.setEditable(true);code.focus!();
}
function saveEditor({then,force}: {then?: (()=>unknown) | null; force?: boolean}={}) {
  if(saving || !code) return;
  if(!opened!.dirty) {stopEditing();return then?.();}
  const body=code.text();
  code.setEditable(false);
  saving={then,body,id:folderRpc('save_file',{path:opened!.path,body:body.replace(/\n/g,opened!.eol!),version:opened!.version,force}),};
  paintEditor();
}
function stopEditing() {
  opened!.editing=opened!.dirty=false;opened!.past=[];code!.setEditable(false);paintEditor();
}
function saveResult(e: BridgeEvent) {
  if(!saving || e.id!==saving.id) return;
  const {then,body}=saving;saving=null;
  if(!opened || !code) return;
  if(e.error || e.conflict) {
    code.setEditable(!!opened.editing);paintEditor();
    if(e.error) return toast(e.error,'failed');
    modal('confirm','File changed');
    panel.append(el('p','',`${base(opened.path)} was changed by an agent or another app after you opened it.`),
      button('Replace it with my version',()=>{close();saveEditor({then,force:true});},'primary'),
      button('Discard my edits and reload',()=>{close();discardEdits();reopenFile();},'secondary danger'),
      button('Keep editing',close));
    return;
  }
  opened.version=e.version;clearUnsaved(opened.cwd!,opened.path);
  const places=new Map(code.places().map(place=>[place.id,place]));
  setNotes(notes.map(note=>places.has(note.id)?{...note,...places.get(note.id),quote:code!.lines('new',places.get(note.id)!.line,places.get(note.id)!.end)}:note));
  const original=committedText();
  stopEditing();
  opened.comparable=original!=null && original!==body;
  if(opened.diff && !opened.comparable) code.setDiff!(opened.diff=false);
  opened.stats=opened.comparable?code.stats():null;
  paintEditor();toast('Saved.');then?.();
}
function discardEdits() {opened!.editing=opened!.dirty=false;if(opened?.cwd) clearUnsaved(opened.cwd,opened.path);}
function reopenFile() {
  const {files,index,path,old,diff,back}=opened!;
  openEditor(files?{files,index,diff,back}:{path,old,diff,back});
}
// Agents may have changed the open file.
function refreshEditor() {
  if(!editorOpen() || !code || opened!.review || opened!.editing || opened!.dirty || choice || saving) return;
  opened!.refreshing=true;editorId=folderRpc('file',{path:opened!.path,old:opened!.old});
}
function leaving(then: ()=>unknown) {
  if(saving) return;
  if(!opened?.dirty) return then();
  modal('confirm','Save your changes?');
  panel.append(el('p','',base(opened.path)+' has unsaved changes.'),
    button('Save',()=>{close();saveEditor({then});},'primary'),
    button('Discard changes',()=>{close();discardEdits();then();},'secondary danger'),
    button('Keep editing',close));
}
function dropEditor() {
  keepUnsaved();
  code?.destroy();code=opened=choice=saving=null;editorId='';reviewCalls.clear();
  $('noteText').value='';$('annotate').hidden=true;$('editorBody').replaceChildren();
}
function leaveEditor() {
  const back=opened?.back || opened?.review?.back;
  dropEditor();returnToPage(editorFrom!);back?.();
}
function backEditor() {
  if(choice) return dropChoice();
  leaving(leaveEditor);
}
function setupEditor() {
  $('editorBack').onclick=()=>leaving(leaveEditor);
  $('editorEdit').onclick=()=>opened!.editing || opened!.dirty?saveEditor():editFile();
  $('editorPreview').onclick=()=>{
    const text=code!.text();
    if(/\.html?$/i.test(opened!.path)) Device.html(base(opened!.path),text);else previewSnippet('markdown',text);
  };
  for(const [id,step] of [['editorPrevious',-1],['editorNext',1]] as const) $(id).onclick=()=>{
    if(opened!.review) {opened!.at=code!.jump(step);return paintEditor();}
    const {files,index,diff,back,comparable}=opened!;
    // Keep the chosen view, except after files that had only one.
    openEditor({files,index:index!+step,diff:comparable?diff:true,back});
  };
  $('editorDiff').onclick=()=>{
    dropChoice();opened!.diff=!opened!.diff;opened!.wasDiff=false;
    code!.setDiff!(opened!.diff);paintEditor();
  };
  $('editorWrap').onclick=()=>{
    const on=localStorage.getItem('wrapCode')!=='1';store('wrapCode',on?'1':'');applyCodeStyle();code!.setWrap(on);paintEditor();
  };
  for(const [id,action] of [['editorUndo','undo'],['editorRedo','redo'],['editorIndent','indent'],['editorOutdent','outdent']] as const)
    $(id).onclick=()=>{
      if(id==='editorUndo' && !opened!.editing) {const was=opened!.past!.pop();if(was!=null) {dropChoice();changeBody(was);}return;}
      code?.[action]!();
    };
  $('editorFind').onclick=()=>code?.find?.();
  $('editorComments').onclick=()=>leaving(()=>{dropEditor();returnToPage({...editorFrom!,chat:true});draft.focus();});
  $('noteText').oninput=()=>{$('noteAdd').disabled=!$('noteText').value.trim();};
  $('noteText').onkeydown=e=>{if(e.key==='Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {e.preventDefault();addNote();}};
  $('noteAdd').onclick=addNote;$('noteUndo').onclick=undoChange;$('noteClose').onclick=dropChoice;
  $('noteDelete').onclick=()=>{
    setNotes(notes.filter(note=>note.id!==choice!.id));dropChoice();code!.setNotes(fileNotes());paintEditor();
  };
  // Keep the keyboard and the cursor where they are.
  for(const id of ['editorTools','noteAdd']) $(id).onmousedown=e=>e.preventDefault();
  document.addEventListener('visibilitychange',()=>{if(document.hidden) keepUnsaved();});
}

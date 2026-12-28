'use strict';
// A full page for one file: read it, compare it with the last commit, comment on
// its lines and edit it. The code itself is drawn by vendor/editor.js.
let code=null,opened=null,editorId='',editorFrom=null,editorReady=null;
let choice=null; // The lines being commented on: {side,line,end}, plus the id of an existing comment.
let saving=null; // {id, then, body} until the bridge answers.
const editorOpen=()=>!$('editor').hidden;

// CodeMirror is 1.6 MB, so load it with the first file.
function loadEditor() {
  return editorReady ||= new Promise((resolve,reject)=>{
    if(window.SonicEditor) return resolve(window.SonicEditor);
    const script=el('script');script.src='vendor/editor.js';
    script.onload=()=>resolve(window.SonicEditor);
    script.onerror=()=>{editorReady=null;reject(Error('Could not load the editor.'));};
    document.head.append(script);
  });
}
// target: {path, old, line, side, diff, back} or, from Git changes, {files, index, diff, back}.
function openEditor(target) {
  if(phase!=='ready') return toast('Wait for the thread to open, then try again.');
  if(!editorOpen()) editorFrom=leavingPage();
  close();dropEditor();
  const file=target.files?.[target.index] || target;
  opened={...target,path:file.path,old:file.old};
  page('editor');paintEditor();
  $('editorBody').replaceChildren(el('p','loading','Loading…'));
  editorId=rpc('file',{path:opened.path,old:opened.old});
}
// Text with its line endings set aside. The editor would make mixed ones uniform.
function readText(raw) {
  const eol=raw.includes('\r\n')?'\r\n':'\n',body=raw.replace(/\r\n/g,'\n');
  return {body,eol,mixed:body.includes('\r') || eol==='\r\n' && body.replace(/\n/g,'\r\n')!==raw};
}
async function fileResult(e) {
  if(e.id!==editorId || !opened) return;
  if(e.error) {
    if(!opened.refreshing) $('editorBody').replaceChildren(el('p','error',e.error));
    opened.refreshing=false;return;
  }
  let vendor;
  try {vendor=await loadEditor();}
  catch(err) {if(e.id===editorId && opened) $('editorBody').replaceChildren(el('p','error',err.message));return;}
  if(e.id!==editorId || !opened) return;
  const refreshing=opened.refreshing;opened.refreshing=false;
  // Don't replace text while it is being worked on, or when nothing moved.
  if(refreshing && (opened.editing || choice || e.version===opened.version && e.base===opened.rawBase)) return;
  const scroll=refreshing && code ? code.scroll : null,text=readText(e.body);
  const committed=e.base==null?null:readText(e.base).body;
  Object.assign(opened,{path:e.path,version:e.version,rawBase:e.base,eol:text.eol,removed:!!e.removed,
    locked:e.locked || (text.mixed?'This file mixes line endings, so it can’t be edited here.':'')});
  let body=text.body;
  const kept=readUnsaved(current.cwd,e.path);
  if(kept) {
    if(!opened.locked && kept.body!==body) {
      // An older version makes saving ask before it replaces newer changes.
      opened.version=kept.version;body=kept.body;opened.editing=opened.dirty=true;toast('Unsaved changes restored.');
    } else clearUnsaved(current.cwd,e.path);
  }
  opened.comparable=!opened.removed && committed!=null && committed!==body;
  opened.diff=opened.comparable && !!opened.diff;
  settleNotes(body);
  const id=editorId;
  $('editorBody').replaceChildren();code?.destroy();code=null;
  const made=await vendor.create({parent:$('editorBody'),body,base:committed ?? '',name:base(e.path),removed:opened.removed,diff:opened.diff,
    editable:!!opened.editing,wrap:localStorage.getItem('wrapCode')==='1',line:opened.line,
    onLine:pickLines,onNote:editNote,onSave:()=>{if(opened?.editing) saveEditor();},
    onChange:()=>{if(opened && !opened.dirty) {opened.dirty=true;paintEditor();}}});
  if(id!==editorId || !opened) return made.destroy(); // Another file was opened meanwhile.
  code=made;code.setNotes(fileNotes());
  if(scroll!=null) code.scroll=scroll;
  opened.stats=opened.comparable?code.stats():null;
  paintEditor();
}
function paintEditor() {
  if(!opened) return;
  const {path,files,index,editing:edits,comparable,diff,removed,locked,stats,dirty}=opened;
  const folder=path.split('/').slice(0,-1).join('/');
  $('editorTitle').textContent=base(path);
  const note=$('editorNote');note.replaceChildren();
  if(removed) note.append(el('span','minus','Deleted'));
  if(stats) note.append(el('span','plus','+'+stats.added),el('span','minus','−'+stats.deleted));
  if(dirty) note.append(el('span','','Unsaved'));
  if(folder) note.append(el('span','editor-folder',folder));
  note.hidden=!note.childElementCount;
  $('editorPreview').hidden=!code || removed || !/\.(html?|md|markdown)$/i.test(path);
  $('editorEdit').hidden=!code;$('editorEdit').textContent=edits?'Save':'Edit';
  $('editorEdit').disabled=!!saving;$('editorEdit').classList.toggle('locked',!!locked);
  for(const id of ['editorUndo','editorRedo','editorOutdent','editorIndent']) $(id).hidden=!edits;
  $('editorPrevious').hidden=$('editorNext').hidden=$('editorPlace').hidden=!!edits || !(files?.length>1);
  $('editorPrevious').disabled=!index;$('editorNext').disabled=!files || index===files.length-1;
  $('editorPlace').textContent=files?`${index+1}/${files.length}`:'';
  $('editorDiff').hidden=!code || !comparable;$('editorDiff').setAttribute('aria-pressed',String(!!diff));
  $('editorWrap').disabled=$('editorFind').disabled=!code;
  $('editorWrap').setAttribute('aria-pressed',String(localStorage.getItem('wrapCode')==='1'));
  $('editorComments').hidden=!notes.length || !!edits;
  $('editorComments').querySelector('span').textContent=String(notes.length);
  $('editorComments').setAttribute('aria-label',`Go to your message with ${notes.length} comment${notes.length===1?'':'s'}`);
  paintAnnotate();
}

// Comments
const linesLabel=({line,end})=>line===end?'Line '+line:`Lines ${line}–${end}`;
const fileNotes=()=>notes.filter(note=>note.path===opened?.path);
function pickLines({side,line},extend) {
  if(choice?.id) {choice=null;$('noteText').value='';}
  if(extend && choice?.side===side && !(choice.line===line && choice.end===line))
    choice={side,line:Math.min(choice.line,line),end:Math.max(choice.end,line)};
  else choice=choice?.side===side && choice.line===line && choice.end===line ? null : {side,line,end:line};
  code.pick(choice);paintAnnotate();
}
function editNote(id) {
  const note=notes.find(entry=>entry.id===id),place=code.places().find(entry=>entry.id===id);
  if(!note) return;
  choice={side:note.side,line:note.line,end:note.end,...place,id};
  $('noteText').value=note.body;code.pick(choice);paintAnnotate();
}
function paintAnnotate() {
  $('annotate').hidden=!choice;
  if(!choice) return;
  $('noteLines').textContent=linesLabel(choice)+(choice.side==='old'?' · removed':'');
  $('noteHint').hidden=choice.side==='old' && !opened.removed || !!choice.id;
  $('noteDelete').hidden=!choice.id;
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
  else setNotes([...notes,{id:uuid(),path:opened.path,old:opened.old,side,line,end,quote:code.lines(side,line,end),body}]);
  $('noteText').value='';$('noteText').blur();choice=null;code.pick(null);
  code.setNotes(fileNotes());paintEditor();
  toast(id?'Comment updated.':'Comment added to your message.');
}
// Lines move when a file changes. Follow each comment's text to the nearest match.
function settleNotes(body) {
  const lines=body.split('\n');
  let moved=false;
  const next=notes.map(note=>{
    if(note.path!==opened.path || note.side==='old') return note;
    const size=note.end-note.line,fits=at=>at>=0 && lines.slice(at,at+size+1).join('\n')===note.quote,from=note.line-1;
    if(fits(from)) return note;
    for(let step=1;step<lines.length;step++) for(const at of [from-step,from+step])
      if(fits(at)) {moved=true;return {...note,line:at+1,end:at+1+size};}
    return note;
  });
  if(moved) setNotes(next);
}

// Editing
function unsavedKey(cwd,file) {return cwd+'\n'+file;}
function readUnsavedStore() {
  try {
    const raw=JSON.parse(localStorage.getItem('unsaved') || 'null');
    if(!raw) return {};
    if(raw.cwd && raw.path && 'body' in raw) return {[unsavedKey(raw.cwd,raw.path)]:raw}; // Older single-file shape.
    return typeof raw==='object' && !Array.isArray(raw)?raw:{};
  } catch {return {};}
}
function writeUnsavedStore(all) {
  if(!Object.keys(all).length) store('unsaved','');
  else store('unsaved',JSON.stringify(all));
}
function readUnsaved(cwd,file) {return readUnsavedStore()[unsavedKey(cwd,file)] || null;}
function clearUnsaved(cwd,file) {
  const all=readUnsavedStore();delete all[unsavedKey(cwd,file)];writeUnsavedStore(all);
}
// Android can end Sonic in the background, and a lost connection closes this page.
function keepUnsaved() {
  if(!opened?.dirty || !code || !current) return;
  const all=readUnsavedStore();
  all[unsavedKey(current.cwd,opened.path)]={cwd:current.cwd,path:opened.path,version:opened.version,body:code.text()};
  writeUnsavedStore(all);
}
function editFile() {
  if(opened.locked) return toast(opened.locked);
  opened.editing=true;code.setEditable(true);dropChoice();paintEditor();code.focus();
}
function saveEditor({then,force}={}) {
  if(saving) return;
  if(!opened.dirty) {stopEditing();return then?.();}
  const body=code.text();
  code.setEditable(false);
  saving={then,body,id:rpc('save_file',{path:opened.path,body:body.replace(/\n/g,opened.eol),version:opened.version,force})};
  paintEditor();
}
function stopEditing() {
  opened.editing=opened.dirty=false;code.setEditable(false);paintEditor();
}
function saveResult(e) {
  if(!saving || e.id!==saving.id) return;
  const {then,body}=saving;saving=null;
  if(!opened || !code) return;
  if(e.error || e.conflict) {
    code.setEditable(true);paintEditor();
    if(e.error) return toast(e.error);
    modal('confirm','File changed');
    panel.append(el('p','',`${base(opened.path)} was changed by an agent or another app after you opened it.`),
      button('Replace it with my version',()=>{close();saveEditor({then,force:true});},'primary'),
      button('Discard my edits and reload',()=>{close();discardEdits();reopenFile();},'secondary danger'),
      button('Keep editing',close));
    return;
  }
  opened.version=e.version;clearUnsaved(current.cwd,opened.path);
  const places=new Map(code.places().map(place=>[place.id,place]));
  setNotes(notes.map(note=>places.has(note.id)?{...note,...places.get(note.id),quote:code.lines('new',places.get(note.id).line,places.get(note.id).end)}:note));
  stopEditing();
  const original=opened.rawBase==null?null:readText(opened.rawBase).body;
  opened.comparable=original!=null && original!==body;
  if(!opened.comparable && opened.diff) {opened.diff=false;code.setDiff(false);}
  opened.stats=opened.comparable?code.stats():null;
  paintEditor();toast('Saved.');then?.();
}
function discardEdits() {opened.editing=opened.dirty=false;if(opened && current) clearUnsaved(current.cwd,opened.path);}
function reopenFile() {
  const {files,index,path,old,diff,back}=opened;
  openEditor(files?{files,index,diff,back}:{path,old,diff,back});
}
// Agents may have changed the open file.
function refreshEditor() {
  if(!editorOpen() || !code || opened.editing || choice || saving) return;
  opened.refreshing=true;editorId=rpc('file',{path:opened.path,old:opened.old});
}
function leaving(then) {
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
  code?.destroy();code=opened=choice=saving=null;editorId='';
  $('noteText').value='';$('annotate').hidden=true;$('editorBody').replaceChildren();
}
function leaveEditor() {
  const back=opened?.back;
  dropEditor();returnToPage(editorFrom);back?.();
}
function backEditor() {
  if(choice) return dropChoice();
  leaving(leaveEditor);
}
function setupEditor() {
  $('editorBack').onclick=()=>leaving(leaveEditor);
  $('editorEdit').onclick=()=>opened.editing?saveEditor():editFile();
  $('editorPreview').onclick=()=>{
    const text=code.text();
    if(/\.html?$/i.test(opened.path)) Device.html(base(opened.path),text);else previewSnippet('markdown',text);
  };
  for(const [id,step] of [['editorPrevious',-1],['editorNext',1]]) $(id).onclick=()=>{
    const {files,index,diff,back,comparable}=opened;
    // Keep the chosen view, except after files that had only one.
    openEditor({files,index:index+step,diff:comparable?diff:true,back});
  };
  $('editorDiff').onclick=()=>{
    dropChoice();opened.diff=!opened.diff;code.setDiff(opened.diff);paintEditor();
  };
  $('editorWrap').onclick=()=>{
    const on=localStorage.getItem('wrapCode')!=='1';store('wrapCode',on?'1':'');applyCodeStyle();code.setWrap(on);paintEditor();
  };
  for(const [id,action] of [['editorFind','find'],['editorUndo','undo'],['editorRedo','redo'],['editorIndent','indent'],['editorOutdent','outdent']])
    $(id).onclick=()=>code?.[action]();
  $('editorComments').onclick=()=>leaving(()=>{dropEditor();returnToPage({...editorFrom,chat:true});draft.focus();});
  $('noteText').oninput=()=>{$('noteAdd').disabled=!$('noteText').value.trim();};
  $('noteText').onkeydown=e=>{if(e.key==='Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {e.preventDefault();addNote();}};
  $('noteAdd').onclick=addNote;$('noteClose').onclick=dropChoice;
  $('noteDelete').onclick=()=>{
    setNotes(notes.filter(note=>note.id!==choice.id));dropChoice();code.setNotes(fileNotes());paintEditor();
  };
  // Keep the keyboard and the cursor where they are.
  for(const id of ['editorTools','noteAdd']) $(id).onmousedown=e=>e.preventDefault();
  document.addEventListener('visibilitychange',()=>{if(document.hidden) keepUnsaved();});
}

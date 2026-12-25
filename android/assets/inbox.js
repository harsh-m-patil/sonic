'use strict';
const inboxRuntime=()=>Device.runtime?.()||'bundled';
const inboxStandalone=()=>Device.embedded?.()===true && inboxRuntime()!=='termux';
const inboxTermuxRuntime=()=>Device.embedded?.()===true && inboxRuntime()==='termux';
// Projects are local shortcuts. Workspaces come from thread history; pinning a
// folder never moves files or changes the workspace a thread runs in.
const pinned=new Set(JSON.parse(localStorage.getItem('projects') || '[]'));
const inboxFilters={
  allAgents:{title:'All Agents',match:()=>true},
  attention:{title:'Needs Attention',match:t=>!!t.result,empty:'No new results or failures.'},
  working:{title:'Working',match:t=>['Running','Stopping'].includes(runs.get(t.session)),empty:'No agents are working.'},
  inReview:{title:'In Review',match:t=>runs.get(t.session)==='Review',empty:'No commands need approval.'}
};
let refreshAgents;
function updateInbox() {
  const attention=recent.filter(inboxFilters.attention.match);
  const failed=attention.filter(t=>t.result==='Failed').length,finished=attention.length-failed;
  $('allCount').textContent=String(recent.length);
  $('attentionCount').textContent=String(attention.length);
  $('workingCount').textContent=String(recent.filter(inboxFilters.working.match).length);
  $('reviewCount').textContent=String(recent.filter(inboxFilters.inReview.match).length);
  const note=$('attentionNote');note.replaceChildren();note.hidden=!attention.length;
  if(failed) note.append(el('strong','',failed+' failed'));
  if(finished) note.append((failed?' · +':'')+finished+' finished');
  if(sheet==='agents') refreshAgents?.();
}
function showAgents(filter,search=false) {
  modal('agents',search?'Search':filter.title);
  const rows=el('div');panel.append(rows);
  const threads=()=>search?[...workspacePaths().map(cwd=>({cwd})),...recent]:recent;
  refreshAgents=historyRows(rows,threads,{...filter,search});
  if(search) rows.querySelector('input').focus();
}
function workspacePaths() {
  return [...new Set([...pinned,...recent.map(t=>t.cwd)])];
}
function setPinned(cwd,add) {
  if(add) pinned.add(cwd);else pinned.delete(cwd);
  store('projects',JSON.stringify([...pinned]));
}
function pinProject(cwd,add) {
  setPinned(cwd,add);projects();
}
// A clone may outlive its sheet. Keep a single request and don't take over
// a different thread (or move a quick draft) if the user left the form.
let creating;
function newProject(quick=false,values=creating,error='') {
  modal('newProject','New Project');
  const name=el('input'),url=el('input');
  name.id='projectName';name.maxLength=80;name.placeholder='My project';name.enterKeyHint='next';
  url.id='projectURL';url.type='url';url.placeholder='https://github.com/owner/repo';url.enterKeyHint='go';
  name.value=values?.name || '';url.value=values?.url || '';
  const message=el('p','error',error);message.setAttribute('role','alert');message.hidden=!error;
  const submit=button('',()=>{
    if(creating || !name.value.trim()) return;
    const fields={name:name.value.trim(),url:url.value.trim()};
    if(fields.url && !/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/?$/i.test(fields.url)) {
      message.textContent='Enter a public GitHub URL like https://github.com/owner/repo.';message.hidden=false;return;
    }
    creating={...fields,quick,id:rpc('createProject',fields)};
    message.hidden=true;update();
  },'primary');
  const archive=button('Import a ZIP instead',()=>{
    if(creating || !name.value.trim()) return;
    if(runs.size) return toast('Wait for active tasks to finish before importing.');
    creating={name:name.value.trim(),url:'',quick,id:String(++seq),archive:true};
    message.hidden=true;update();Device.importZip(creating.id,creating.name);
  });
  archive.id='importZip';
  function update() {
    const clone=!!url.value.trim();
    archive.disabled=!!creating || !name.value.trim();archive.hidden=clone;
    archive.textContent=creating?.archive?'Importing ZIP…':'Import a ZIP instead';
    submit.hidden=!!creating?.archive;
    name.disabled=url.disabled=!!creating;
    submit.disabled=!!creating || !name.value.trim();
    submit.textContent=creating?(clone?'Cloning repository…':'Creating project…'):(clone?'Clone repository':'Create project');
  }
  function field(title,input) {
    const label=el('label','caption',title);label.setAttribute('for',input.id);
    input.autocapitalize='off';input.spellcheck=false;input.autocomplete='off';
    input.oninput=()=>{message.hidden=true;update();};
    input.onkeydown=e=>{
      if(e.key==='Enter' && !e.isComposing) {e.preventDefault();if(input===name) url.focus();else submit.click();}
    };
    panel.append(label,input);
  }
  field('Project name',name);field('Public GitHub URL (optional)',url);
  submit.setAttribute('aria-live','polite');update();
  const note=inboxStandalone()?storageNote:'Folders are created in your Termux home.';
  const tail=inboxTermuxRuntime()?
    el('p','project-note','Use a public HTTPS GitHub URL for a shallow clone, or leave it blank for an empty folder with Git initialized.'):
    el('p','project-note','ZIP imports start a fresh Git history. Up to 128 MiB unpacked and 10,000 entries.');
  panel.append(el('p','project-note',note),message,submit);
  if(!inboxTermuxRuntime()) panel.append(archive,tail);else panel.append(tail);
}
function projectResult(e) {
  if(!creating || e.id!==creating.id) return;
  const request=creating;creating=null;
  const error=e.error || (!inProjects(e.cwd) || e.cwd===home?'Could not create this project.':'');
  if(error) {
    if(sheet==='newProject') newProject(request.quick,request,error);else toast(error);
    return;
  }
  setPinned(e.cwd,true);refreshFolders();
  if(sheet!=='newProject') return toast('Project added: '+base(e.cwd));
  if(request.quick) startQuick(e.cwd);else open({cwd:e.cwd,session:uuid()});
}
function folderRow(cwd,choose=showWorkspace) {
  const name=base(cwd),count=recent.filter(t=>t.cwd===cwd).length;
  const label=workspacePaths().some(p=>p!==cwd && base(p)===name)?pathLabel(cwd):name;
  const item=row(pinned.has(cwd)?'projectIcon':'folder',label,'',()=>choose(cwd));
  item.classList.add('folder-row');
  if(count>1) item.append(el('b','folder-total',String(count)));
  item.append(icon('right'));return item;
}
function showWorkspace(cwd) {
  modal('workspace',base(cwd));
  const threads=()=>recent.filter(t=>t.cwd===cwd),rows=el('div');
  panel.append(el('p','path',pathLabel(cwd)),button('New thread',()=>open({cwd,session:uuid()}),'primary'),
    row('projectIcon',pinned.has(cwd)?'Unpin project':'Pin as project','',()=>pinProject(cwd,!pinned.has(cwd))),rows);
  if(threads().length) historyRows(rows,threads);
}
function projects() {
  // A new thread with an unsent draft doesn't have a history row yet.
  if(current && draft.value.trim() && !recent.some(t=>t.session===current.session)) saveThread();
  close();page('projects');updateInbox();
  refreshFolders();historyRows($('recent'));
}
function refreshFolders() {
  $('projectList').replaceChildren(...[...pinned].map(cwd=>folderRow(cwd)));
  const paths=workspacePaths().filter(cwd=>!pinned.has(cwd));
  $('workspaceList').replaceChildren(...paths.map(cwd=>folderRow(cwd)));
  if(!paths.length) $('workspaceList').append(row('folder','Open folder','',()=>browse()));
}

// Keep the ancestors of retained threads reachable even at the recents cap.
function saveRecent() {
  const byId=new Map(recent.map(t=>[t.session,t])),keep=new Set();
  for(const [i,t] of recent.entries()) {
    if(i>=80 && !runs.has(t.session) && current?.session!==t.session) continue;
    for(let p=t;p && !keep.has(p.session);p=byId.get(p.parent)) keep.add(p.session);
  }
  recent=recent.filter(t=>keep.has(t.session));
  store('threads',JSON.stringify(recent));
}
function rememberAgents(threads) {
  if(!threads.length) return;
  for(const t of threads) {
    const known=recent.find(row=>row.session===t.session);
    if(known) Object.assign(known,{parent:t.parent,depth:t.depth});
    else recent.push(t);
    if(current?.session===t.session) {
      current=known || t;
      $('projectTitle').textContent=current.title || base(current.cwd);
    }
  }
  recent.sort((a,b)=>(b.time || 0)-(a.time || 0));saveRecent();
  updateLineage();
  if(!$('projects').hidden) {refreshFolders();updateInbox();}
  for(const list of document.querySelectorAll('.threads')) list.refreshThreads?.();
}
function parentTitle(t) {
  return recent.find(row=>row.session===t.parent)?.title || 'Parent thread';
}
function childrenOf(t) {return recent.filter(row=>row.parent===t.session);}
function updateLineage() {
  if(!current) return;
  const children=childrenOf(current),count=children.length;
  const parts=[];
  if(current.parent) parts.push('Parent: '+parentTitle(current));
  if(count) {
    parts.push(count+' subagent'+(count===1?'':'s'));
    const waiting=children.filter(t=>runs.get(t.session)==='Review').length;
    const active=children.filter(t=>runs.has(t.session)).length;
    if(waiting) parts.push(waiting+' to review');else if(active) parts.push(active+' running');
  }
  $('lineage').hidden=!parts.length;
  $('lineage').querySelector('span').textContent=parts.join(' · ');
}
function familyTree() {
  const seen=new Set();
  let root=current;
  while(root.parent && !seen.has(root.session)) {
    seen.add(root.session);
    const parent=recent.find(t=>t.session===root.parent);
    if(!parent) {root={session:root.parent,cwd:root.cwd,title:'Parent thread'};break;}
    root=parent;
  }
  seen.clear();
  function branch(t) {
    if(seen.has(t.session)) return [];
    seen.add(t.session);
    return [t,...childrenOf(t).flatMap(branch)];
  }
  return branch(root);
}
function showLineage() {
  modal('lineage','Thread lineage');
  const list=el('div');panel.append(list);historyRows(list,familyTree,{tree:true});
}
function newSubagent() {
  if(needsProvider()) return manageProvider();
  modal('subagent','New subagent');
  const task=el('textarea');task.id='subtask';task.maxLength=16000;
  task.placeholder='What should the subagent do?';task.setAttribute('aria-label','Subagent task');
  task.value=localStorage.getItem('subtask:'+current.session) || '';
  const start=button('Start subagent',()=>{
    const message=task.value.trim();if(!message) return;
    if(!recent.some(t=>t.session===current.session)) saveThread();
    if(!localStorage.getItem('askedAlerts')) {Device.notifications();store('askedAlerts','1');}
    rpc('subagent',{message});store('subtask:'+current.session,'');close();
  },'primary');
  task.oninput=()=>{start.disabled=!task.value.trim();store('subtask:'+current.session,task.value);};
  start.disabled=!task.value.trim();
  panel.append(el('p','path',pathLabel(current.cwd)),task,el('p','','Starts a separate thread with the same model and files, not the chat history. Open it to steer or review commands.'),start);
  task.focus();
}

// The inbox draft is separate from the selected thread's editor. Always let
// the user choose the working directory and review the text before sending.
function updateQuickDraft() {
  const value=$('quickDraft').value;
  $('quickNext').hidden=!value.trim();
  $('quickMic').hidden=!globalThis.Device?.dictate || !!value.trim();
  store('inboxDraft',value);
}
function startQuick(cwd) {
  const quick=$('quickDraft');
  open({cwd,session:uuid()});
  draft.value=quick.value;persistDraft();resize();
  quick.value='';updateQuickDraft();
}
function chooseWorkspace() {
  $('quickDraft').blur();
  const paths=workspacePaths();
  if(inboxTermuxRuntime() && !paths.length) return browse('~','quick');
  modal('chooseWorkspace','New thread in…');
  if(inboxStandalone() || inboxTermuxRuntime()) panel.append(row('plus','New Project','',()=>newProject(true)));
  panel.append(row('addFolder','Open another folder','',()=>browse('~','quick')));
  if(paths.length) filterList(panel,paths.map(cwd=>({text:pathLabel(cwd).toLowerCase(),value:cwd})),
    'Search folders',cwd=>folderRow(cwd,startQuick));
}
function inboxDictation(e) {
  // Negative epochs distinguish speech from chat attachments, even when the
  // selected thread keeps running behind the inbox.
  if(e.epoch!==-epoch-1 || $('projects').hidden) return;
  if(e.error) toast(e.error);
  if(e.text) {
    const field=$('quickDraft');
    const text=[field.value,e.text].filter(Boolean).join(' ');
    if(text.length>64000) return toast('Message would exceed 64,000 characters.');
    field.value=text;
    updateQuickDraft();field.focus();
  }
}
function setupInbox() {
  $('lineage').onclick=showLineage;
  $('newSubagent').onclick=newSubagent;
  for(const [id,filter] of Object.entries(inboxFilters)) $(id).onclick=()=>showAgents(filter);
  $('inboxSearch').onclick=()=>showAgents(inboxFilters.allAgents,true);
  $('addProject').onclick=()=>browse('~','project');
  $('newProject').onclick=(inboxStandalone() || inboxTermuxRuntime())?()=>newProject():$('addProject').onclick;
  const quick=$('quickDraft');
  quick.value=localStorage.getItem('inboxDraft') || '';
  quick.oninput=updateQuickDraft;updateQuickDraft();
  quick.onkeydown=e=>{
    if(!e.isComposing && !e.repeat && (e.ctrlKey || e.metaKey) && e.key==='Enter') {
      e.preventDefault();chooseWorkspace();
    }
  };
  $('quickMic').onclick=()=>Device.dictate(-epoch-1);
  $('quickAdd').onclick=$('quickNext').onclick=chooseWorkspace;
}

'use strict';
// The sheet behind a thread's back button: every project's threads in one list,
// beside a rail of projects that jumps to one and follows the list.

// A project's favicon comes from its folder. The last one is kept, so the rail opens with it.
const iconsAsked=new Map<string, string>(); // Folder -> its request. Each is read once per launch.
function projectFace(cwd: string) {
  const face=el('span','project-face');
  face.dataset.cwd=cwd;face.setAttribute('aria-hidden','true');paintFace(face);
  if(!iconsAsked.has(cwd)) iconsAsked.set(cwd,rpc('project_icon',{project:cwd}));
  return face;
}
function paintFace(face: HTMLElement) {
  const cwd=face.dataset.cwd!,src=kept('icon:'+cwd);
  face.classList.toggle('icon',!!src);
  if(!src) {face.textContent=Array.from(base(cwd)).slice(0,2).join('');return;}
  const image=el('img');image.alt='';image.src=src;
  // One that can't be drawn gives way to the letters.
  image.onerror=()=>{forgetKept('icon:'+cwd);paintFace(face);};
  face.replaceChildren(image);
}
function projectIconResult(e: BridgeEvent) {
  const cwd=[...iconsAsked].find(([,id])=>id===e.id)?.[0];
  if(!cwd || e.error || (kept('icon:'+cwd) || '')===(e.icon || '')) return;
  if(e.icon) keep('icon:'+cwd,e.icon);else forgetKept('icon:'+cwd);
  for(const face of document.querySelectorAll<HTMLElement>('.project-face')) if(face.dataset.cwd===cwd) paintFace(face);
}

const indexProjects=()=>[...new Set([...workspacePaths(),projectOf(current!.cwd)])];
const inFolder=(cwd: string)=>activeThreads().filter(t=>projectOf(t.cwd)===cwd);
// What most needs the user in a project, as one tone.
function projectTone(cwd: string) {
  const threads=inFolder(cwd).filter(t=>!snoozed(t) && !settled(t)),some=(test: (t: Thread)=>unknown)=>threads.some(test);
  return some(t=>runs.get(t.session)==='Review')?'review':some(t=>!runs.has(t.session) && t.result==='Failed')?'failed':
    some(t=>runs.has(t.session))?'working':some(t=>t.result)?'done':'';
}
const TONE_LABELS: Record<string, string>={review:'needs approval',failed:'failed',working:'running',done:'finished'};
let indexAt='',indexQuery='',indexJump=false,indexTimer: number | undefined;
const indexShelves=new Set<string>(); // The open Snoozed and Settled shelves, as folder and section.
let indexGit=new Set<string>(); // Folders whose branch was asked for since the sheet opened.

function indexRow(t: Thread,below?: Thread[],note='') {
  const marked=t.session===current?.session,details=el('small','thread-details');
  const state=el('b',t.result==='Failed'?'thread-state minus':'thread-state',threadStatus(t));
  state.dataset.session=t.session;state.dataset.run=runs.get(t.session) || t.result || '';
  if(note) details.append(el('span','',note));
  details.append(state);
  const item=threadRow(t,details,marked);
  item.setAttribute('aria-description',agentLabel(t));
  if(!marked && t.time) item.append(el('time','',ageLabel(t.time)));
  return below?foldFamily(item,t,below,true):item;
}
function indexSection(cwd: string) {
  const box=el('section'),head=el('div','project-head'),label=el('span'),threads=inFolder(cwd),folds=new Map<Thread, Thread[]>();
  box.dataset.cwd=cwd;
  const open=button('',()=>showWorkspace(cwd),''),fresh=button('',()=>openThread({cwd,session:uuid()}),'');
  label.append(el('b','',folderLabel(cwd)),el('small'));open.append(projectFace(cwd),label);
  fresh.append(icon('edit'));fresh.setAttribute('aria-label','New thread in '+folderLabel(cwd));
  head.append(open,fresh);box.append(head);
  const rows=(section: Section)=>sectionThreads(threads,section,folds);
  const add=(list: Thread[])=>box.append(...list.map(t=>indexRow(t,folds.get(t))));
  add([...rows('pinned'),...rows('active')]);
  for(const section of ['snoozed','settled'] as Section[]) {
    const list=rows(section),key=cwd+'|'+section,shown=indexShelves.has(key);
    if(!list.length) continue;
    const shelf=button('',()=>{
      if(shown) indexShelves.delete(key);else indexShelves.add(key);
      paintIndex();
      [...$('content').querySelectorAll<HTMLElement>('.shelf')].find(item=>item.dataset.shelf===key)?.focus({preventScroll:true});
    },'section-head shelf');
    const name=el('span','',SECTIONS[section]+' ');name.append(el('b','',String(list.length)));
    shelf.append(icon(SHELVES[section]!),name,icon(shown?'down':'right'));
    shelf.dataset.shelf=key;shelf.setAttribute('aria-expanded',String(shown));box.append(shelf);
    // The open thread stays visible in a closed shelf.
    add(shown?list:list.filter(t=>[t,...folds.get(t) || []].some(row=>row.session===current?.session)));
  }
  if(!threads.length) box.append(el('p','notice','No threads yet.'));
  return box;
}
function paintIndex() {
  const list=$('content').querySelector<HTMLElement>('.index');
  if(!list) return;
  const top=list.scrollTop;
  if(indexQuery) {
    const found=activeThreads().filter(t=>`${t.title || ''} ${pathLabel(t.cwd)}`.toLowerCase().includes(indexQuery));
    list.replaceChildren(...found.length?found.map(t=>indexRow(t,undefined,folderLabel(t.cwd))):[el('p','notice','No matches. Try another search.')]);
  } else list.replaceChildren(...indexProjects().map(indexSection));
  list.scrollTop=top;
  paintIndexGit();paintRail();
}
function paintIndexGit() {
  for(const box of $('content').querySelectorAll<HTMLElement>('.index>section')) {
    const cwd=box.dataset.cwd!,seen=projectSeen.get(cwd);
    box.querySelector('small')!.textContent=seen?(seen.count?seen.count+' changed · ':'')+seen.branch:pathLabel(cwd);
  }
}
// The rail is updated in place, so it keeps its focus and scroll.
function paintRail() {
  for(const item of $('content').querySelectorAll<HTMLElement>('.rail [data-cwd].stop')) {
    const cwd=item.dataset.cwd!,tone=projectTone(cwd),face=item.firstElementChild as HTMLElement;
    if(tone) face.dataset.run=tone;else delete face.dataset.run;
    if(cwd===indexAt) item.setAttribute('aria-current','true');else item.removeAttribute('aria-current');
    item.setAttribute('aria-label',folderLabel(cwd)+(tone?', '+TONE_LABELS[tone]:''));
  }
}
function atProject(cwd: string) {
  indexAt=cwd;paintRail();
  if(!indexGit.has(cwd)) {indexGit.add(cwd);askProjectGit(cwd);}
}
function jumpTo(cwd: string,smooth: boolean) {
  const list=$('content').querySelector<HTMLElement>('.index')!;
  const box=[...list.querySelectorAll<HTMLElement>('section')].find(item=>item.dataset.cwd===cwd);
  atProject(cwd);
  if(!box) return;
  // Until it arrives, the rail stays on the chosen project instead of every one it passes.
  indexJump=true;clearTimeout(indexTimer);indexTimer=setTimeout(()=>{indexJump=false;},smooth?800:60);
  if(smooth && !calmMotion()) list.scrollTo?.({top:box.offsetTop,behavior:'smooth'});else list.scrollTop=box.offsetTop;
}
function followIndex(list: HTMLElement) {
  if(indexJump || indexQuery) return;
  const boxes=[...list.children] as HTMLElement[],box=boxes.filter(item=>item.offsetTop<=list.scrollTop+40).at(-1) || boxes[0];
  if(box?.dataset.cwd && box.dataset.cwd!==indexAt) {
    atProject(box.dataset.cwd);
    $('content').querySelector('.rail [aria-current]')?.scrollIntoView?.({block:'nearest'});
  }
}
function showIndex() {
  modal('threads','Threads');
  indexQuery='';indexGit=new Set();indexShelves.clear();
  const rail=el('nav','rail'),list=el('div','index threads scroll'),search=el('label','search-field'),field=el('input');
  rail.setAttribute('aria-label','Projects');
  const stop=(image: Node,label: string,action: ()=>unknown)=>{
    const item=button('',action,'');item.append(image);item.setAttribute('aria-label',label);rail.append(item);return item;
  };
  stop(icon('panel'),'Inbox',projects);
  for(const cwd of indexProjects()) {
    const item=stop(projectFace(cwd),folderLabel(cwd),()=>{
      const searched=!!indexQuery;
      if(searched) {field.value=indexQuery='';paintIndex();}
      jumpTo(cwd,!searched);
    });
    item.classList.add('stop');item.dataset.cwd=cwd;
  }
  stop(icon('addFolder'),'Open another folder',()=>browse());
  const settings=stop(icon('gear'),settingsLabel(),()=>openSettings());
  settings.id='workspaceSettings';settings.classList.add('last');
  search.id='threadSearch';field.type='search';field.enterKeyHint='search';field.placeholder='Search every project';
  field.setAttribute('aria-label','Search every project');field.autocapitalize='off';field.spellcheck=false;
  field.oninput=()=>{
    const was=indexQuery;indexQuery=field.value.trim().toLowerCase();
    paintIndex();
    if(indexQuery) list.scrollTop=0;else if(was) jumpTo(indexAt,false);
  };
  search.append(icon('search'),field);$('close').before(search);
  list.refreshThreads=paintIndex;list.onscroll=()=>followIndex(list);
  // A finger on the list takes over from a jump.
  list.onpointerdown=()=>{indexJump=false;};
  list.addEventListener('scrollend',()=>{indexJump=false;});
  panel.append(rail,list);paintIndex();jumpTo(projectOf(current!.cwd),false);
  $('content').querySelector('.rail [aria-current]')?.scrollIntoView?.({block:'nearest'});
}

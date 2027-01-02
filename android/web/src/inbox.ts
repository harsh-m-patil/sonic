'use strict';
const inboxRuntime=()=>Device.runtime?.()||'bundled';
const inboxStandalone=()=>Device.embedded?.()===true && inboxRuntime()!=='termux';
const inboxTermuxRuntime=()=>Device.embedded?.()===true && inboxRuntime()==='termux';
// Projects are local shortcuts. Workspaces come from thread history; pinning a
// folder never moves files or changes the workspace a thread runs in.
const pinned=new Set<string>(JSON.parse(localStorage.getItem('projects') || '[]'));
const inboxFilters: Record<InboxFilterId, InboxFilter>={
  allAgents:{title:'All Agents',match:()=>true},
  attention:{title:'Needs Attention',match:t=>!!t.result,empty:'No new results or failures.'},
  working:{title:'Working',match:t=>['Running','Stopping'].includes(runs.get(t.session)!),empty:'No agents are working.'},
  inReview:{title:'In Review',match:t=>runs.get(t.session)==='Review',empty:'No commands need approval.'}
};
let refreshAgents: (()=>unknown) | undefined;
// Thread states follow T3 Code: Pinned, Active, Snoozed, Settled and Archived.
// They are timestamps on the thread, apart from its run status.
const activeThreads=()=>recent.filter(t=>!t.archivedAt);
const AUTO_SETTLE_MS=7*24*60*60*1000;
const FOREVER=Date.parse('9999-12-31T23:59:59Z');
const snoozed=(t: Thread)=>t.snoozedUntil!>Date.now() && runs.get(t.session)!=='Review';
const woke=(t: Thread)=>!!t.snoozedUntil && !snoozed(t);
// Idle threads settle by themselves. This is derived, so nothing has to run
// while the app is closed.
function settled(t: Thread) {
  if(runs.has(t.session) || snoozed(t)) return false;
  if(t.settledAt) return true;
  if(t.pinnedAt || t.autoSettle===false || !t.time) return false;
  return Date.now()-Math.max(t.time,t.unsettledAt || 0,t.snoozedUntil || 0)>=AUTO_SETTLE_MS;
}
const threadState=(t: Thread): ThreadState=>t.archivedAt?'archived':snoozed(t)?'snoozed':settled(t)?'settled':t.pinnedAt?'pinned':'active';
function wakeLabel(until: number) {
  if(until>=FOREVER) return '∞';
  const minutes=Math.max(1,Math.ceil((until-Date.now())/60000));
  return minutes<60?minutes+'m':minutes<1440?Math.ceil(minutes/60)+'h':Math.ceil(minutes/1440)+'d';
}
function threadStatus(t: Thread) {
  return runs.get(t.session) || t.result ||
    (snoozed(t)?'Snoozed · '+wakeLabel(t.snoozedUntil!):woke(t) && !t.settledAt?'Woke':'');
}
const STATUS_ICONS: Record<string, [name: string, tone: string]>={Running:['runningIcon','working'],Stopping:['runningIcon','working'],Review:['promptIcon','review'],
  Failed:['warningIcon','failed'],Finished:['doneIcon','done']};
function toneIcon(name: string,tone?: string) {
  const svg=icon(name);
  if(tone) svg.setAttribute('data-tone',tone);
  return svg;
}
// A thread's icon is the logo of each harness it used: its own, then those of
// its subagents. The run status is a badge.
function threadIcon(t: Thread) {
  const used=t.parent?[]:[...new Set(subtree(t).map(agentHarness))];
  if(used.length<2) return agentMark(t);
  const mark=el('div','agent-mark agent-cluster'+(used.length>2?' many':''));
  mark.append(...used.slice(0,4).map(harnessMark));
  return statusBadge(mark,t);
}
// Subagents recorded before they could choose a harness ran on Pi.
const agentHarness=(t: {harness?: string})=>HARNESSES[t.harness!]?t.harness!:'pi';
function agentMark(t: Thread | {parent: boolean; harness: string; session?: string; result?: string}) {
  const mark=harnessMark(agentHarness(t));
  mark.classList.add('agent-mark');
  return statusBadge(mark,t);
  return mark;
}
function statusBadge(mark: HTMLElement,t: {session?: string; result?: string}) {
  const status=STATUS_ICONS[(runs.get(t.session!) || t.result)!];
  if(status) mark.append(toneIcon(...status));
  return mark;
}
const agentLabel=(t: {harness?: string; model?: Thread['model']})=>[HARNESSES[agentHarness(t)],t.model?.name || t.model?.id].filter(Boolean).join(' · ');
function agentStack(threads: {harness?: string}[]) {
  const stack=el('div','agent-stack');
  stack.append(...[...new Set(threads.map(agentHarness))].map(harnessMark));
  return stack;
}
// Waking counts as activity, so an old thread doesn't settle as soon as it returns.
function wake(t: Thread) {
  if(t.snoozedUntil) t.unsettledAt=Math.max(t.unsettledAt || 0,Math.min(Date.now(),t.snoozedUntil));
  delete t.snoozedUntil;delete t.snoozedAt;
}
// Brings back the subagents settled along with it too.
function unsettle(t: Thread) {
  const time=t.settledAt;
  for(const row of time?subtree(t):[t]) if(row===t || row.settledAt===time) {
    delete row.settledAt;row.unsettledAt=Date.now();
  }
}
// A new message brings a snoozed or settled thread back.
function reactivate(session: string) {
  const t=recent.find(row=>row.session===session);
  if(!t) return;
  wake(t);unsettle(t);
}
const SECTIONS: Record<Section, string>={pinned:'Pinned',active:'Active',snoozed:'Snoozed',settled:'Settled'};
const SHELVES: Partial<Record<Section, string>>={snoozed:'moonIcon',settled:'settledIcon'}; // Threads put away for now.
const INBOX_THREADS={inbox:true,limit:5};
const openSections=new Set<string>(JSON.parse(localStorage.getItem('sections') || '["pinned","active"]'));
const bySession=(threads: Thread[])=>new Map(threads.map(t=>[t.session,t]));
// A thread and the parents it has in `byId`, nearest first.
function lineOf(t: Thread,byId: Map<string, Thread>) {
  const line=new Set<Thread>();
  for(let p: Thread | undefined=t;p && !line.has(p);p=byId.get(p.parent!)) line.add(p);
  return [...line];
}
// Active subagents stay with a pinned parent. One whose parent was put away
// stands alone, so its work isn't hidden.
function sectionOf(t: Thread,byId: Map<string, Thread>): Section {
  const states=lineOf(t,byId).map(threadState),next=states.find(state=>state!=='active');
  return (states[0]==='active' && next==='pinned'?next:states[0]) as Section;
}
// Maps each thread whose parent isn't in `rows` to the subagents below it. A
// family sits where its first row was.
function families(rows: Thread[]) {
  const byId=bySession(rows),children=new Map<string, Thread[]>(),seen=new Set<Thread>(),found=new Map<Thread, Thread[]>();
  for(const t of rows) if(byId.has(t.parent!)) children.set(t.parent!,[...children.get(t.parent!) || [],t]);
  const walk=(t: Thread): Thread[]=>{
    if(seen.has(t)) return [];
    seen.add(t);
    return [t,...(children.get(t.session) || []).flatMap(walk)];
  };
  for(const t of rows) {
    const [top,...below]=walk(lineOf(t,byId).at(-1)!);
    if(top) found.set(top,below);
  }
  return found;
}
// Splits a thread list into its state sections, one row per family. `folds` gets
// the subagents to fold under each row. Searching looks through every thread. A
// limit shortens Active, but never hides a family with something to report.
function sectioned(threads: Thread[],query: string,limit=Infinity,folds=new Map<Thread, Thread[]>()) {
  const groups: Record<Section, Thread[]>={pinned:[],active:[],snoozed:[],settled:[]},folders: Thread[]=[],byId=bySession(threads);
  for(const t of threads) if(t.session) groups[sectionOf(t,byId)].push(t);else folders.push(t);
  groups.pinned.sort((a,b)=>(a.pinnedAt || FOREVER)-(b.pinnedAt || FOREVER));
  groups.snoozed.sort((a,b)=>a.snoozedUntil!-b.snoozedUntil!);
  return [...folders,...Object.entries(groups).flatMap(([section,rows])=>{
    if(!rows.length) return [];
    if(query) return rows;
    const found=families(rows),tops=[...found.keys()];
    for(const [t,below] of found) if(below.length) folds.set(t,below);
    const has=(t: Thread,test: (row: Thread)=>unknown)=>[t,...found.get(t)!].some(test),isOpen=(row: Thread)=>row.session===current?.session;
    const open=openSections.has(section),head={section,count:tops.length,open};
    // The open thread stays visible in a collapsed section.
    let shown: object[]=open?tops:tops.filter(t=>has(t,isOpen));
    if(open && section==='active') {
      shown=tops.filter((t,i)=>i<limit || has(t,row=>threadStatus(row) || isOpen(row)));
      if(shown.length<tops.length) shown.push({more:tops.length});
    }
    return section==='active' && !groups.pinned.length?shown:[head,...shown];
  })];
}
// One state's threads, one row per family. Active ones with something to report come first.
function sectionThreads(threads: Thread[],section: Section,folds=new Map<Thread, Thread[]>()) {
  const byId=bySession(threads),found=families(threads.filter(t=>t.session && sectionOf(t,byId)===section)),tops=[...found.keys()];
  for(const [t,below] of found) if(below.length) folds.set(t,below);
  if(section==='pinned') return tops.sort((a,b)=>(a.pinnedAt || FOREVER)-(b.pinnedAt || FOREVER));
  if(section==='snoozed') return tops.sort((a,b)=>a.snoozedUntil!-b.snoozedUntil!);
  if(section==='settled') return tops;
  const rank=(t: Thread)=>Math.min(...[t,...found.get(t)!].map(row=>runs.get(row.session)==='Review'?0:threadStatus(row)?1:2));
  return tops.sort((a,b)=>rank(a)-rank(b));
}
// The line under a thread that sums up its subagents and unfolds to list them.
const unfolded=new Set<string>();
function foldSummary(below: Thread[]): [tone: string, text: string] {
  const count=(test: (t: Thread)=>unknown)=>below.filter(test).length;
  const waiting=count(t=>runs.get(t.session)==='Review'),failed=count(t=>!runs.has(t.session) && t.result==='Failed');
  return waiting?['review',waiting+' to review']:failed?['failed',failed+' failed']:
    count(t=>runs.has(t.session))?['working',count(t=>runs.has(t.session))+' running']:['','all done'];
}
function foldFamily(item: Node,t: Thread,below: Thread[],showCurrent: boolean) {
  const group=el('div','family'),fold=el('div','fold'),body=el('div','fold-body'),list=el('div'),note=el('b');
  const show=(open: boolean)=>{
    fold.classList.toggle('open',open);head.setAttribute('aria-expanded',String(open));body.inert=!open;
  };
  const head=button('',()=>{
    const open=!fold.classList.contains('open');
    if(open) unfolded.add(t.session);else unfolded.delete(t.session);
    show(open);
  },'fold-head');
  head.append(el('span','',below.length+' subagent'+(below.length===1?'':'s')),note,icon('down'));
  fold.refreshFold=()=>{
    const [tone,text]=foldSummary(below);
    note.textContent=text;note.className=tone?'tone-'+tone:'';
  };
  list.append(...below.map(child=>{
    const marked=showCurrent && child.session===current?.session;
    const state=el('b',child.result==='Failed'?'thread-state minus':'thread-state',threadStatus(child));
    state.dataset.session=child.session;
    const row=threadRow(child,'',marked);
    row.classList.add('fold-row');row.classList.toggle('deep',child.parent!==t.session);
    row.children[1]!.after(state);row.setAttribute('aria-description',agentLabel(child));
    return row;
  }));
  fold.refreshFold();show(unfolded.has(t.session) || showCurrent && below.some(child=>child.session===current?.session));
  body.append(list);fold.append(head,body);group.append(item,fold);return group;
}
function sectionRow({section,count,open}: {section: Section; count: number; open: boolean}) {
  const head=button('',()=>{
    if(open) openSections.delete(section);else openSections.add(section);
    store('sections',JSON.stringify([...openSections]));
    for(const list of document.querySelectorAll<HTMLElement>('.threads')) list.refreshThreads?.();
  },'section-head'+(SHELVES[section]?' shelf':''));
  const label=el('span','',SECTIONS[section]+' ');label.append(el('b','',String(count)));
  if(SHELVES[section]) head.append(icon(SHELVES[section]));
  head.append(label,icon(open?'down':'right'));
  head.setAttribute('aria-expanded',String(open));return head;
}
function updateInbox() {
  const threads=activeThreads();
  // Failures come first, so the row names the thread its warning is about.
  const attention=threads.filter(t=>inboxFilters.attention.match(t) && !snoozed(t))
    .sort((a,b)=>+(b.result==='Failed')-+(a.result==='Failed'));
  const failed=attention.filter(t=>t.result==='Failed').length;
  const working=threads.filter(inboxFilters.working.match),review=threads.filter(inboxFilters.inReview.match);
  // Only states with threads in them get a row.
  const show=(id: 'attention' | 'working' | 'inReview',counter: string,rows: Thread[],note='')=>{
    const item=$(id);item.hidden=!rows.length;$(counter).textContent=String(rows.length);
    item.querySelector('small')!.textContent=rows.length?(rows[0]!.title || 'New thread')+(rows.length>1?` +${rows.length-1} more`:''):'';
    item.setAttribute('aria-label',`${inboxFilters[id].title}: ${rows.length}${note}. ${item.querySelector('small')!.textContent}`);
  };
  show('attention','attentionCount',attention,` (${failed} failed, ${attention.length-failed} finished)`);
  show('working','workingCount',working);show('inReview','reviewCount',review);
  $('attention').querySelector('svg')!.replaceWith(failed?toneIcon('warningIcon','failed'):toneIcon('bellIcon','attention'));
  $('caughtUp').hidden=!!(attention.length || working.length || review.length);
  $('states').hidden=$('allAgents').hidden=!threads.length;$('allCount').textContent=String(threads.length);
  const archived=recent.length-threads.length;
  $('archived').hidden=!archived;$('archivedCount').textContent=String(archived);
  if(sheet==='agents') refreshAgents?.();
}
// Every pending approval, as a deck with the oldest on top. Cards that are still
// waiting stay in place, so a new one never interrupts a drag.
function showRequests(deck: HTMLElement) {
  const threads=activeThreads().filter(inboxFilters.inReview.match),order=[...requests.keys()],place=(t: Thread)=>requests.has(t.session)?order.indexOf(t.session):order.length;
  const cards=[...threads].sort((a,b)=>place(a)-place(b)).map(t=>{
    const key=requests.get(t.session) || t.session;
    return (Array.from(deck.children) as RequestCard[]).find(card=>card.request===key) || Object.assign(requestCard(t,deck),{request:key});
  });
  for(const card of Array.from(deck.children) as RequestCard[]) if(!cards.includes(card)) card.remove();
  cards.forEach((card,i)=>{
    if(deck.children[i]!==card) deck.insertBefore(card,deck.children[i] || null);
    card.inert=i>0;
  });
  deck.hidden=!cards.length;
}
function requestCard(t: Thread,deck: HTMLElement): RequestCard {
  const request=requests.get(t.session),card=el('div','request'),title=t.title || 'New thread';
  // After a restart only the waiting status is known, not what was asked.
  const note=request?request.title || (request.action?'Allow this action?':'Run this command?'):'Open the thread to answer';
  card.append(row(agentMark(t),title,`${placeName(t.cwd)} · ${note}`,()=>openThread(t)));
  if(!request) return card;
  const hint=el('div','swipe-hint');hint.append(el('span','','← Deny'),el('span','','Allow once →'));
  card.append(...requestBody(request),hint);
  for(const label of ['Allow','Deny']) {
    const stamp=el('b','stamp',label);stamp.setAttribute('aria-hidden','true');card.append(stamp);
  }
  swipeToAnswer(card,deck,t.session,request);return card;
}
// From its notification, while this page was out of sight.
function answeredElsewhere({session,id,value}: BridgeEvent) {
  if(requests.get(session!)?.id!==id) return;
  const mine=session===current?.session;
  if(mine) approval=null;
  setRun(session!,'Running');
  if(mine) updateActivity(value==='Deny'?'Denied':'Working…');
}
function answerRequest(session: string,request: Approval,value: string) {
  if(requests.get(session)!==request) return; // Answered or stopped meanwhile.
  const mine=session===current?.session;
  if(mine) approval=null;
  rpc('decision',{session,request:request.id,value});setRun(session,'Running');
  if(mine) updateActivity(value==='Deny'?'Denied':'Working…');
}
// Right allows once, left denies. Allowing can't be undone, so only distance
// counts here: a quick flick springs back.
const ANSWER_AT=110;
function swipeToAnswer(card: HTMLElement,deck: HTMLElement,session: string,request: Approval) {
  const move=(dx: number)=>{
    card.style.transform=`translateX(${dx}px) rotate(${dx/28}deg)`;
    card.dataset.side=dx>0?'right':dx<0?'left':'';
    card.style.setProperty('--pull',String(Math.min(1,Math.abs(dx)/ANSWER_AT)));deck.classList.toggle('dragging',!!dx);
  };
  dragSideways(card,{move,drop:dx=>{
    if(Math.abs(dx)<ANSWER_AT) {
      card.style.transform='';card.style.setProperty('--pull','0');return;
    }
    const answer=()=>{deck.classList.remove('dragging');answerRequest(session,request,dx>0?'Allow once':'Deny');};
    if(calmMotion()) return answer();
    card.inert=true;card.style.transform=`translateX(${Math.sign(dx)*130}%) rotate(${Math.sign(dx)*14}deg)`;
    setTimeout(answer,200);
  },settled:()=>deck.classList.remove('dragging')});
}
function showAgents(filter: InboxFilter,search=false) {
  modal('agents',search?'Search':filter.title);
  if(filter===inboxFilters.inReview) {
    const deck=el('div'),empty=el('p','notice',filter.empty);deck.id='requests';panel.append(deck,empty);
    refreshAgents=()=>{showRequests(deck);empty.hidden=!deck.hidden;};
    return refreshAgents();
  }
  const rows=el('div');panel.append(rows);
  const threads=()=>search?[...workspacePaths().map(cwd=>({cwd}) as Thread),...activeThreads()]:activeThreads();
  refreshAgents=historyRows(rows,threads,{...filter,search,flat:filter!==inboxFilters.allAgents});
  if(filter===inboxFilters.attention) {
    const deck=el('div'),refreshRows=refreshAgents;deck.id='requests';panel.prepend(deck);
    refreshAgents=()=>{showRequests(deck);refreshRows!();};showRequests(deck);
  }
  if(search) rows.querySelector('input')!.focus();
}
function workspacePaths() {
  return [...new Set([...pinned,...activeThreads().map(t=>projectOf(t.cwd))])];
}
function setPinned(cwd: string,add: boolean) {
  if(add) pinned.add(cwd);else pinned.delete(cwd);
  store('projects',JSON.stringify([...pinned]));
}
function pinProject(cwd: string,add: boolean) {
  setPinned(cwd,add);projects();
}
// A clone may outlive its sheet. Keep a single request and don't take over
// a different thread (or move a quick draft) if the user left the form.
let creating: NewProject | null | undefined;
function newProject(quick: boolean | undefined=false,values: {name: string; url: string} | null | undefined=creating,error='') {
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
    if(runs.size) return toast('Wait for active tasks to finish before importing.','blocked');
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
  function field(title: string,input: HTMLInputElement) {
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
function projectResult(e: BridgeEvent) {
  if(!creating || e.id!==creating.id) return;
  const request=creating;creating=null;
  const error=e.error || (!inProjects(e.cwd) || e.cwd===home?'Could not create this project.':'');
  if(error) {
    if(sheet==='newProject') newProject(request.quick,request,error);else toast(error,'failed');
    return;
  }
  setPinned(e.cwd!,true);refreshFolders();
  if(sheet!=='newProject') return toast('Project added: '+base(e.cwd!));
  if(request.quick) startQuick(e.cwd!);else openThread({cwd:e.cwd!,session:uuid()});
}
// Folders that share a name go by their path.
const folderLabel=(cwd: string)=>workspacePaths().some(p=>p!==cwd && base(p)===base(cwd))?pathLabel(cwd):base(cwd);
function folderRow(cwd: string,choose: (cwd: string)=>unknown=showWorkspace) {
  const count=activeThreads().filter(t=>projectOf(t.cwd)===cwd).length;
  const item=row(pinned.has(cwd)?'projectIcon':'folder',folderLabel(cwd),'',()=>choose(cwd));
  item.classList.add('folder-row');
  if(count>1) item.append(el('b','folder-total',String(count)));
  item.append(icon('right'));return item;
}
// A project's sheet: what to do in the folder, without opening a thread, and its threads by state.
let projectShown='';
const projectAsks=new Map<string, string>(); // Request -> its folder.
const projectSeen=new Map<string, {branch: string; count: number}>(); // Folder -> its last Git answer, shown until the next one.
function showWorkspace(cwd: string) {
  modal('workspace',folderLabel(cwd));projectShown=cwd;
  const pin=$('projectPin'),actions=el('div','project-actions'),tabs=el('div'),rows=el('div');
  const paintPin=()=>{pin.setAttribute('aria-pressed',String(pinned.has(cwd)));};
  pin.onclick=()=>{setPinned(cwd,!pinned.has(cwd));paintPin();refreshFolders();};paintPin();
  const action=(symbol: string,name: string,run: ()=>unknown)=>{
    const item=button('',run,''),mark=el('span','project-mark');
    mark.append(icon(symbol));item.append(mark,el('span','',name));actions.append(item);return item;
  };
  action('plus','New thread',()=>openThread({cwd,session:uuid()})).classList.add('main');
  action('diffIcon','Changes',()=>showChanges(cwd)).id='projectChanges';
  action('provider-github','GitHub',()=>showGithub(cwd));
  if(!inboxStandalone()) action('terminal','Terminal',()=>openTerminal(cwd));
  panel.append(actions,tabs,rows);
  const threads=()=>activeThreads().filter(t=>projectOf(t.cwd)===cwd);
  let chosen: Section | undefined;
  const count=(section: Section)=>sectionThreads(threads(),section).length;
  const paintTabs=()=>{
    const shown=(['active','pinned','snoozed','settled'] as Section[]).filter(section=>section!=='snoozed' || count(section));
    if(!chosen || !shown.includes(chosen)) chosen=shown.find(count) || 'active';
    tabs.replaceChildren(githubTabBar('Threads',shown.map(section=>[section,SECTIONS[section],count(section)]),chosen,pick));
  };
  const pick=(section: Section | undefined)=>{
    chosen=section;paintTabs();
    const refresh=historyRows(rows,threads,{section:chosen,empty:threads().length?`No ${chosen} threads.`:'No threads yet.'})!;
    // A thread may have moved to another tab, or emptied this one.
    rows.refreshThreads=()=>{
      const was=chosen;paintTabs();
      if(chosen===was) refresh();else pick(chosen);
    };
  };
  pick(chosen);paintProjectGit();
  askProjectGit(cwd);
}
function askProjectGit(cwd: string) {projectAsks.set(rpc('changes',{project:cwd}),cwd);}
function paintProjectGit() {
  const seen=projectSeen.get(projectShown),note=$('projectNote'),changes=$('projectChanges');
  note.replaceChildren(...seen?[icon('branch')]:[],el('span','',seen?seen.branch+(seen.count?` · ${seen.count} changed`:''):pathLabel(projectShown)));
  changes.querySelector('b')?.remove();
  if(seen?.count) changes.firstElementChild!.append(el('b','',seen.count>99?'99+':String(seen.count)));
}
// The answer to what a sheet asked. A folder without Git keeps its path.
function projectGit(e: BridgeEvent) {
  const cwd=projectAsks.get(e.id!);
  if(!cwd) return false;
  projectAsks.delete(e.id!);
  if(e.error) projectSeen.delete(cwd);
  else projectSeen.set(cwd,{branch:branchName(e.branch!),count:e.files!.length});
  if(sheet==='workspace' && cwd===projectShown) paintProjectGit();
  else if(sheet==='threads') paintIndexGit();
  return true;
}
// From the first line of `git status`, such as "main...origin/main [ahead 1]".
const branchName=(line: string)=>line.startsWith('HEAD (')?'Detached HEAD':line.replace(/^No commits yet on /,'').replace(/\.{3}.*$/,'');
function ageLabel(time: number) {
  const minutes=Math.max(1,Math.floor((Date.now()-time)/60000));
  return minutes<60?minutes+'m':minutes<1440?Math.floor(minutes/60)+'h':minutes<10080?Math.floor(minutes/1440)+'d':
    new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric'}).format(time);
}
function projects() {
  // A new thread with an unsent draft, or a first message still waiting, doesn't have a history row yet.
  if(current && (draft.value.trim() || queued()) && !recent.some(t=>t.session===current!.session)) saveThread();
  close();page('projects');updateInbox();
  paintUpdate();refreshFolders();historyRows($('recent'),inboxThreads,INBOX_THREADS);refreshRoutineSection();scheduleWake();
}
function refreshFolders() {
  $('projectList').replaceChildren(...[...pinned].map(cwd=>folderRow(cwd)));
  const paths=workspacePaths().filter(cwd=>!pinned.has(cwd));
  $('workspaceList').replaceChildren(...paths.map(cwd=>folderRow(cwd)));
  $('workspaceGroup').hidden=!paths.length;
}

// Keep the ancestors of retained threads reachable even at the recents cap.
function saveRecent() {
  const byId=new Map(recent.map(t=>[t.session,t])),keep=new Set<string>();
  let count=0;
  for(const t of recent) {
    if(!t.archivedAt && !t.pinnedAt && !t.snoozedUntil && count++>=80 && !runs.has(t.session) && current?.session!==t.session) continue;
    for(let p: Thread | undefined=t;p && !keep.has(p.session);p=byId.get(p.parent!)) keep.add(p.session);
  }
  recent=recent.filter(t=>keep.has(t.session));
  store('threads',JSON.stringify(recent));tellWidgets();
}
function rememberAgents(threads: Thread[]) {
  if(!threads.length) return;
  for(const t of threads) {
    const known=recent.find(row=>row.session===t.session);
    if(known) Object.assign(known,{parent:t.parent,depth:t.depth},t.harness && !known.harness?{harness:t.harness,model:t.model}:{});
    else recent.push(t);
    if(current?.session===t.session) {
      current=known || t;
      $('projectTitle').textContent=current.title || placeName(current.cwd);
    }
  }
  recent.sort((a,b)=>(b.time || 0)-(a.time || 0));saveRecent();
  updateLineage();
  if(!$('projects').hidden) {refreshFolders();updateInbox();}
  for(const list of document.querySelectorAll<HTMLElement>('.threads')) list.refreshThreads?.();
}
function parentTitle(t: Thread) {
  return recent.find(row=>row.session===t.parent)?.title || 'Parent thread';
}
function childrenOf(t: Thread) {return activeThreads().filter(row=>row.parent===t.session);}
// The badge beside the thread menu: a parent shows its subagents and how they're
// doing, a subagent shows its own harness.
function updateLineage() {
  if(!current) return;
  const children=childrenOf(current),count=children.length;
  const parts: string[]=[];
  if(current.parent) parts.push('Parent: '+parentTitle(current));
  let tone='';
  if(count) {
    parts.push(count+' subagent'+(count===1?'':'s'));
    const waiting=children.filter(t=>runs.get(t.session)==='Review').length;
    const active=children.filter(t=>runs.has(t.session)).length;
    if(waiting) parts.push(waiting+' to review');else if(active) parts.push(active+' running');
    tone=waiting?'review':active?'working':children.some(t=>t.result==='Failed')?'failed':'done';
  }
  const badge=$('lineage'),stack=el('div','agent-stack');
  stack.append(...(count?children:[current]).slice(0,3).map(t=>harnessMark(agentHarness(t))));
  badge.replaceChildren(stack);
  if(count>3) badge.append(el('small','','+'+(count-3)));
  if(tone) {const dot=el('i');dot.dataset.tone=tone;badge.append(dot);}
  badge.hidden=!parts.length;
  badge.setAttribute('aria-label',parts.join(' · '));
  if(!parts.length) closeFamily();
  else if(!$('family').hidden) $('familyCard').firstElementChild!.textContent=parts.join(' · ');
}
function familyTree() {
  const seen=new Set<string>();
  let root=current!;
  while(root.parent && !seen.has(root.session)) {
    seen.add(root.session);
    const parent=recent.find(t=>t.session===root.parent);
    if(!parent) {root={session:root.parent,cwd:root.cwd,title:'Parent thread'};break;}
    root=parent;
  }
  seen.clear();
  function branch(t: Thread): Thread[] {
    if(seen.has(t.session)) return [];
    seen.add(t.session);
    return [t,...childrenOf(t).flatMap(branch)];
  }
  return branch(root);
}
function closeFamily() {
  if($('family').hidden) return false;
  $('family').hidden=true;$('familyCard').replaceChildren();
  $('lineage').setAttribute('aria-expanded','false');
  return true;
}
function showLineage() {
  close();
  const card=$('familyCard'),list=el('div');
  // A root thread lists only what it started. A subagent also needs the way back.
  const root=!current!.parent;
  card.replaceChildren(el('p','',$('lineage').getAttribute('aria-label') || 'Subagents'),list);
  card.style.setProperty('--base',root?'1':'0');
  $('family').hidden=false;$('lineage').setAttribute('aria-expanded','true');
  historyRows(list,()=>familyTree().filter(t=>!root || t.session!==current!.session),{tree:true});
}
function subtree(t: Thread,seen=new Set<string>()): Thread[] {
  if(seen.has(t.session)) return [];
  seen.add(t.session);
  return [t,...recent.filter(row=>row.parent===t.session).flatMap(child=>subtree(child,seen))];
}
const threadWorking=(t: Thread)=>subtree(t).some(row=>runs.has(row.session));
function refreshThreadViews() {
  saveRecent();updateMenu();
  if(!$('projects').hidden) {refreshFolders();historyRows($('recent'),inboxThreads,INBOX_THREADS);refreshRoutineSection();updateInbox();}
  scheduleWake();
}
// Moves a thread out of Snoozed when its time comes while the app is open.
let wakeTimer: number | undefined;
function scheduleWake() {
  clearTimeout(wakeTimer);
  const next=Math.min(...activeThreads().filter(snoozed).map(t=>t.snoozedUntil!));
  if(next<FOREVER) wakeTimer=setTimeout(refreshThreadViews,Math.min(next-Date.now()+500,2**31-1));
}
function changeThread(message: string,change: ()=>unknown) {
  change();close();refreshThreadViews();
  for(const list of document.querySelectorAll<HTMLElement>('.threads')) list.refreshThreads?.();
  toast(message);
}
function pinThread(t: Thread) {
  changeThread('Thread pinned.',()=>{
    if(settled(t)) unsettle(t);
    wake(t);t.pinnedAt=Date.now();
  });
}
// Subagents settle with their parent. Ones settled earlier keep their own time.
function settleThread(t: Thread) {
  if(threadWorking(t)) return toast('Wait for this thread and its subagents to finish before settling.','blocked');
  changeThread('Thread settled.',()=>{
    const time=Date.now();
    delete t.pinnedAt;
    for(const row of subtree(t)) if(row===t || !row.settledAt && !row.archivedAt) {
      delete row.result;wake(row);row.settledAt=time;
    }
  });
}
function snoozeThread(t: Thread,until: number) {
  if(runs.get(t.session)==='Review') return toast('Answer the approval before snoozing.','blocked');
  if(!(until>Date.now())) return toast('Choose a time in the future.','blocked');
  changeThread('Thread snoozed.',()=>{t.snoozedAt=Date.now();t.snoozedUntil=until;delete t.settledAt;});
}
function snoozePresets(now=new Date()) {
  const at=(days: number,hour: number)=>new Date(now.getFullYear(),now.getMonth(),now.getDate()+days,hour).getTime();
  return ([['In 1 hour',now.getTime()+3600000],['In 3 hours',now.getTime()+3*3600000],
    ['This evening',at(0,18)],['Tomorrow',at(1,9)],['Next week',at((8-now.getDay())%7 || 7,9)]] as [label: string, until: number][])
    .filter(([,until])=>until>now.getTime()).sort((a,b)=>a[1]-b[1])
    .filter(([,until],i,all)=>!i || until!==all[i-1]![1]);
}
function showSnooze(t: Thread) {
  modal('snooze','Snooze until');
  const format=new Intl.DateTimeFormat(undefined,{weekday:'short',hour:'numeric',minute:'2-digit'});
  for(const [label,until] of snoozePresets()) panel.append(row('clock',label,format.format(until),()=>snoozeThread(t,until)));
  panel.append(row('clock','Indefinitely','Until you wake it',()=>snoozeThread(t,FOREVER)));
  const amount=el('input');amount.type='number';amount.min='1';amount.inputMode='numeric';
  amount.placeholder='Custom amount';amount.setAttribute('aria-label','Custom snooze amount');
  const line=el('div','line path-input');line.append(amount);
  for(const [unit,ms] of [['Hours',3600000],['Days',86400000]] as const)
    line.append(button(unit,()=>snoozeThread(t,Date.now()+Number(amount.value)*ms),''));
  panel.append(line);
}
// Subagents are archived with their parent.
function archiveThread(t: Thread) {
  if(threadWorking(t)) return toast('Wait for this thread and its subagents to finish before archiving.','blocked');
  const family=subtree(t).filter(row=>!row.archivedAt),time=Date.now(),results=family.map(row=>row.result);
  for(const row of family) {row.archivedAt=time;delete row.result;}
  close();
  if(family.some(row=>row.session===current?.session)) {
    // Stop its idle agent session. Opening it again starts a new one.
    leaveDictation();persistDraft();rpc('release');current=null;epoch++;store('active','');
    projects();
  }
  refreshThreadViews();
  toast('Thread archived.','done',['Undo',()=>{
    if(t.archivedAt!==time) return;
    family.forEach((row,i)=>{if(results[i] && row.archivedAt===time) row.result=results[i];});
    unarchiveThread(t);
  }]);
}
const calmMotion=()=>matchMedia('(prefers-reduced-motion:reduce)').matches;
// Follows the finger sideways and leaves vertical scrolling alone. `drop` gets the
// distance and the speed (px/ms) away from the start; `settled` runs once back in place.
function dragSideways(node: HTMLElement,{move,drop,settled}: {move(dx: number): unknown; drop(dx: number,toward: number): unknown; settled?(): unknown}) {
  let id: number | null=null,startX=0,startY=0,lastX=0,lastTime=0,speed=0,dx=0,active=false,dragged=false,away=false;
  node.addEventListener('pointerdown',e=>{
    if(id!==null || e.button) return;
    // Pick up a node that is still springing back from where it is.
    dx=away?new DOMMatrix(getComputedStyle(node).transform).m41:0;
    id=e.pointerId;lastX=e.clientX;startX=e.clientX-dx;startY=e.clientY;lastTime=e.timeStamp;speed=0;
    active=dragged=!!dx;
    if(active) {node.style.transition='none';move(dx);}
  });
  node.addEventListener('pointermove',e=>{
    if(e.pointerId!==id) return;
    const x=e.clientX-startX,y=Math.abs(e.clientY-startY);
    if(!active) {
      if(y>10 && y>Math.abs(x)) {id=null;return;} // Scrolling.
      if(Math.abs(x)<10) return;
      active=dragged=away=true;startX+=Math.sign(x)*10;node.setPointerCapture(id!);node.style.transition='none';
    }
    if(e.timeStamp>lastTime) speed=.6*(e.clientX-lastX)/(e.timeStamp-lastTime)+.4*speed;
    lastX=e.clientX;lastTime=e.timeStamp;dx=e.clientX-startX;move(dx);
  });
  const end=(e: PointerEvent)=>{
    if(e.pointerId!==id) return;
    id=null;if(!active) return;
    active=false;node.style.transition='';
    drop(e.type==='pointerup'?dx:0,e.timeStamp-lastTime>80?0:speed*Math.sign(dx));
  };
  node.addEventListener('pointerup',end);node.addEventListener('pointercancel',end);
  node.addEventListener('transitionend',e=>{if(e.target===node && !node.style.transform && !active) {away=false;settled?.();}});
  // Letting go of a drag isn't a tap.
  node.addEventListener('click',e=>{if(dragged) {dragged=false;e.stopPropagation();e.preventDefault();}},true);
}
// Drag an Inbox thread sideways to archive it. One that is still working only gives a little.
function swipeToArchive(item: HTMLElement,t: Thread) {
  const wrap=el('div','swipe'),under=el('div','swipe-under');
  under.setAttribute('aria-hidden','true');under.append(icon('archive'),el('span','','Archive'));wrap.append(under,item);
  const move=(dx: number)=>{
    const blocked=threadWorking(t);
    item.style.transform=`translateX(${blocked?dx/5:dx}px)`;
    wrap.dataset.side=blocked || !dx?'':dx>0?'right':'left';wrap.classList.toggle('armed',!blocked && Math.abs(dx)>=88);
  };
  dragSideways(item,{move,drop:(dx,toward)=>{
    const far=Math.abs(dx)>=88 && toward>-.2 || Math.abs(dx)>24 && toward>.5;
    if(!far || threadWorking(t)) {
      item.style.transform='';
      if(far) toast('Wait for this thread and its subagents to finish before archiving.','blocked');
      return;
    }
    if(calmMotion()) return archiveThread(t);
    const leaving=wrap.closest<HTMLElement>('.family') || wrap; // Its subagents go with it.
    leaving.inert=true;item.style.transform=`translateX(${Math.sign(dx)*100}%)`;
    leaving.style.height=leaving.offsetHeight+'px';void leaving.offsetHeight;
    leaving.classList.add('leaving');leaving.style.height='0px';
    setTimeout(()=>archiveThread(t),260);
  },settled:()=>{wrap.dataset.side='';}});
  return wrap;
}
// Restores the subagents archived along with it, and any archived parents so a
// visible thread never hangs off a hidden one.
function unarchiveThread(t: Thread) {
  const time=t.archivedAt;
  for(const row of subtree(t)) if(row.archivedAt===time) delete row.archivedAt;
  const seen=new Set();
  for(let p: Thread | undefined=t;p && !seen.has(p.session);p=recent.find(row=>row.session===p!.parent)) {
    seen.add(p.session);delete p.archivedAt;
  }
  refreshThreadViews();
}
function showThreadMenu(t: Thread,dropdown=false) {
  if(dropdown) {
    showThreadOptions('Manage thread');$('threadActions').hidden=true;
    const back=row('right','Manage thread','',()=>$('more').click());back.classList.add('menu-back');
    panel.append(back,el('hr'));back.focus({preventScroll:true});
  } else modal('threadMenu',t.title || 'New thread');
  const add=(image: string,title: string,note: string,action: ()=>unknown,disabled=false)=>{
    const item=row(image,title,note,action);item.disabled=disabled;panel.append(item);
  };
  const working=threadWorking(t);
  if(t.pinnedAt) add('pin','Unpin','',()=>changeThread('Thread unpinned.',()=>delete t.pinnedAt));
  else add('pin','Pin','Keep at the top',()=>pinThread(t));
  if(snoozed(t)) add('moonIcon','Wake thread','',()=>changeThread('Thread awake.',()=>wake(t)));
  else add('moonIcon','Snooze…','Hide until later',()=>showSnooze(t),runs.get(t.session)==='Review');
  if(settled(t)) add('settledIcon','Un-settle','Move back to Active',()=>changeThread('Thread is active.',()=>unsettle(t)));
  else add('settledIcon','Settle',working?'Available when the thread finishes':'Done for now',()=>settleThread(t),working);
  const auto=t.autoSettle!==false;
  add('layers','Auto-settle: '+(auto?'after 7 days':'never'),'Tap to change',()=>
    changeThread(auto?'This thread will not settle by itself.':'Auto-settle is on.',()=>{
      if(auto) t.autoSettle=false;else delete t.autoSettle;
    }));
  add('archive','Archive thread',working?'Available when the thread finishes':'Hide until unarchived',
    ()=>archiveThread(t),working);
}
function showArchived() {
  modal('archived','Archived');
  const list=el('div');
  panel.append(el('p','notice','Tap a thread to unarchive it.'),list);
  filterList(list,()=>recent.filter(t=>t.archivedAt).sort((a,b)=>b.archivedAt!-a.archivedAt!)
    .map(t=>({value:t,text:`${t.title || ''} ${pathLabel(t.cwd)}`.toLowerCase()})),
    'Search archived threads',t=>row('archive',t.title || 'New thread',pathLabel(t.cwd),()=>{
      unarchiveThread(t);toast('Thread unarchived.');showArchived();
    }),{empty:'No archived threads.'});
}

// The inbox draft is separate from the selected thread's editor. Always let
// the user choose the working directory and review the text before sending.
function updateQuickDraft() {
  const value=$('quickDraft').value;
  $('quickNext').hidden=!value.trim();
  $('quickMic').hidden=!globalThis.Device?.dictate || !!value.trim();
  store('inboxDraft',value);
}
function startQuick(cwd: string) {
  const quick=$('quickDraft');
  openThread({cwd,session:uuid()});
  draft.value=quick.value;persistDraft();resize();
  quick.value='';updateQuickDraft();takeShared();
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
function inboxDictation(e: BridgeEvent) {
  // Negative epochs distinguish speech from chat attachments, even when the
  // selected thread keeps running behind the inbox.
  if(e.epoch!==-epoch-1 || $('projects').hidden) return;
  if(e.error) toast(e.error,'failed');
  if(e.text) {
    const field=$('quickDraft');
    const text=[field.value,e.text].filter(Boolean).join(' ');
    if(text.length>64000) return toast('Message would exceed 64,000 characters.','blocked');
    field.value=text;
    updateQuickDraft();field.focus();
  }
}
function setupInbox() {
  $('lineage').onclick=()=>closeFamily() || showLineage();
  $('familyShade').onclick=closeFamily;
  $('archived').onclick=showArchived;
  $('threadState').onclick=()=>{
    const t=recent.find(row=>row.session===current?.session);
    if(t) showThreadMenu(t,true);
  };
  for(const [id,filter] of Object.entries(inboxFilters)) $(id).onclick=()=>showAgents(filter);
  $('update').onclick=showUpdate;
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
  $('quickAdd').onclick=$('quickNext').onclick=chooseWorkspace;
}

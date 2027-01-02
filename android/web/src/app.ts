'use strict';
// Every id asked for is in index.html.
function $<K extends keyof PageElements>(id: K): PageElements[K];
function $(id: string): HTMLElement;
function $(id: string) { return document.getElementById(id)!; }
const embedded=globalThis.Device?.embedded?.()===true;
const runtimeMode=()=>embedded?(Device.runtime?.()||'bundled'):'termux';
const standalone=()=>embedded && runtimeMode()!=='termux';
const termuxRuntime=()=>!standalone();
const accessNote='Commands and edits have Sonic’s access. Only use code you trust.';
const storageNote='Projects are private to Sonic. Uninstalling removes them.';
let provider='';
// Only Pi uses Sonic's provider sign-in. The other harnesses bring their own.
const needsProvider=()=>standalone() && !provider && ownHarness()==='pi';
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls='', text=''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (cls) node.className=cls;
  node.textContent=text;
  return node;
};
function icon(name: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  const use = document.createElementNS(svg.namespaceURI,'use');
  svg.setAttribute('aria-hidden','true');
  use.setAttribute('href','#'+name);svg.append(use);return svg;
}
function button(text: string, action: (e: MouseEvent)=>unknown, cls='secondary') {
  const b=el('button',cls,text);b.onclick=action;return b;
}
function row(image: string | Node, title: string, note: string | Node, action: ()=>unknown, selected=false) {
  const item=button('',action,'row'+(selected?' selected':''));
  const label=el('span','',title);
  if (note) label.append(typeof note==='string'?el('small','',note):note);
  item.append(typeof image==='string'?icon(image):image,label);
  if (selected) {item.append(icon('check'));item.setAttribute('aria-current','true');}
  return item;
}
const panel=$('content'), log=$('messages'), draft=$('draft'), scroller=$('transcript');
const veil=$('veil'), drawer=$('sheet'), grip=$('grip'), shade=$('shade');
let recent: Thread[]=JSON.parse(localStorage.getItem('threads') || '[]');
const runs=new Map<string, string>(); // Session -> status, independent of the displayed transcript.
const requests=new Map<string, BridgeEvent>(); // Session -> the approval it waits for, oldest first.
// The open thread. A turn only runs in an open one, so 'idle', 'running' and 'stopping' are all ready.
type Stage='offline' | 'connected' | 'choose' | 'starting' | 'failed' | 'idle' | 'running' | 'stopping';
let stage: Stage='offline';
const isReady=()=>stage==='idle' || stage==='running' || stage==='stopping';
const isBusy=()=>stage==='running' || stage==='stopping';
function endTurn() {if(isBusy()) stage='idle';}
let home='', current: Thread | null=null, epoch=0, seq=0, sheet='', selectedModel: Model | null | undefined, level: string | null | undefined, levels: string[] | null | undefined;
let cursorAuthSnapshot: CursorAuth | null=null, cursorAuthUrl='', cursorAuthFlowId: string | null=null, lastAutoOpenedCursorUrl='';
const HARNESSES: Record<string, string>={pi:'Pi Durable',cursor:'Cursor',opencode:'OpenCode',claude:'Claude',codex:'Codex',antigravity:'Antigravity'};
// The bundled tools ship Pi only. The other harnesses run from Termux.
const harnessIds=()=>termuxRuntime()?Object.keys(HARNESSES):['pi'];
// 'ready', 'signed_out' or 'missing' for each agent. Saved, so the picker is
// right before the runtime has answered again.
let agentStates: Record<string, string>=JSON.parse(localStorage.getItem('agents') || '{}');
const agentState=(id: string): string=>standalone()?(id==='pi' && provider?'ready':'missing'):agentStates[id] || '';
// Agents switched off in Settings. One you set up is on until you say otherwise.
let agentsOff: string[]=JSON.parse(localStorage.getItem('agentsOff') || '[]');
const agentOff=(id: string)=>termuxRuntime() && agentsOff.includes(id);
const agentOn=(id: string)=>agentState(id)==='ready' && !agentOff(id);
function switchAgent(id: string, on: boolean) {
  agentsOff=agentsOff.filter(other=>other!==id);
  if(!on) agentsOff.push(id);
  store('agentsOff',JSON.stringify(agentsOff));
  delete catalog[id]; // It may only say that the agent was off.
  if(stage==='offline') return; // Sent on connecting.
  sendAgentsOff();
  if(on) checkAgents();
  else if(current && ownHarness()===id && (stage==='idle' || stage==='starting')) turnedOff();
}
// The runtime must refuse them too: routines and subagents don't go through these lists.
function sendAgentsOff() {if(termuxRuntime()) rpc('agents_off',{off:agentsOff});}
const readyIds=()=>harnessIds().filter(agentOn);
// The picker offers the agents that are on, plus the open thread's so its problem shows.
const threadIds=()=>harnessIds().filter(id=>agentOn(id) || id===ownHarness() && !agentOff(id));
// A tab already open stays, even if its agent turns out to need signing in.
const pickerIds=()=>harnessIds().filter(id=>threadIds().includes(id) || id===pickerTab);
function checkAgents() {
  if(!standalone() && stage!=='offline') rpc('harness_status');
}
function setAgent(id: string, state: string) {
  if(standalone() || agentStates[id]===state) return;
  agentStates={...agentStates,[id]:state};store('agents',JSON.stringify(agentStates));
  refreshSettings(id);refreshPicker();
}
const harnessNotes: Record<string, string>={
  pi:'Uses your Pi model provider.',
  cursor:'Uses your Cursor account and its models.',
  opencode:'Uses the model providers set up in OpenCode.',
  claude:'Uses the Claude CLI you signed in to in Termux.',
  codex:'Uses your ChatGPT account or Codex’s own setup in Termux.',
  antigravity:'Uses your Google account and its Antigravity models.'
};
// What an agent may do without asking. A thread keeps its own mode; new ones start with the default.
const APPROVALS: Record<string, [name: string, image: string, note: string]>={
  ask:['Ask','help','Asks before edits and commands.'],
  edits:['Accept edits','edit','Edits files freely. Asks before commands.'],
  auto:['Auto','settledIcon','Claude checks each action itself and blocks risky ones. It seldom asks.'],
  full:['Full access','warningIcon','Never asks. Commands can reach everything Sonic can.']
};
const defaultApprovals=()=>APPROVALS[localStorage.getItem('approvals')!]?localStorage.getItem('approvals')!:'edits';
let approvals=''; // The open thread's mode, once its harness reports it.
function approvalRows(modes: string[], selected: string, pick: (id: string)=>unknown) {
  const list=el('div','access-list');
  for(const id of modes) {
    const [name,image,note]=APPROVALS[id];
    list.append(row(image,name,note,()=>pick(id),id===selected));
  }
  return list;
}
function showApprovals() {
  modal('access','Approvals');
  const session=current!.session,modes=Object.keys(APPROVALS).filter(id=>id!=='auto' || ownHarness()==='claude' && selectedModel?.auto!==false);
  panel.append(el('p','','For this thread and the subagents it starts.'),approvalRows(modes,approvals,mode=>{
    close();if(current?.session===session && mode!==approvals) rpc('set_approvals',{mode});
  }));
}
$('access').onclick=showApprovals;
let preview: AnswerNode | null | undefined, following=true, startupTimer: number | undefined, pendingText='', streamFrame: number | null | undefined, approval: Approval | null | undefined, activity='';
let thoughtStart: number | null=null, thoughtTimer: number | undefined;
const outputAsks=new Map<string, (bodies: (string | null)[])=>unknown>();
const tools=operationLog(log,add,previewFile,(numbers,use)=>outputAsks.set(rpc('outputs',{numbers}),use)), steering=new Map<string, Payload>();
let pendingImages: PromptImage[]=[], reconnectImages: {session: string; images: PromptImage[]} | null | undefined, threadTokens=0, outcome='Ready';
setupAttachments();setupSuggest();setupTerminal();setupEditor();setupChanges();setupFiles();setupToast();setupDictation();
function store(key: string, value: string) {
  try {localStorage.setItem(key,value);return;} catch {}
  forgetKept(); // Drafts and threads matter more than saved answers.
  try {localStorage.setItem(key,value);} catch {toast('Local storage is full. Changes may not persist.','failed');}
}
// Answers saved between launches, so a view opens with what it last showed and
// updates in place. Every view still asks again: these are never the final word.
const KEPT_SIZE=1.5e6,KEPT_COUNT=200;
const keptValues=new Map<string, any>(); // Whatever each view saved, parsed once. Treat them as read-only.
let keptIndex: [name: string, length: number][]=[]; // [name, length], oldest first.
try {keptIndex=JSON.parse(localStorage.getItem('kept') || '[]');} catch {}
function kept(name: string) {
  if(!keptValues.has(name)) {
    let value=null;
    try {value=JSON.parse(localStorage.getItem('kept:'+name) || 'null');} catch {}
    keptValues.set(name,value);
  }
  return keptValues.get(name);
}
function keep(name: string, value: unknown) {
  const text=JSON.stringify(value);
  if(text===JSON.stringify(kept(name))) return;
  if(text.length>KEPT_SIZE/2) return forgetKept(name); // Never push out everything else for one.
  keptValues.set(name,value);
  keptIndex=[...keptIndex.filter(([other])=>other!==name),[name,text.length]];
  let size=keptIndex.reduce((sum,[,length])=>sum+length,0);
  while(size>KEPT_SIZE || keptIndex.length>KEPT_COUNT) {
    const [old,length]=keptIndex.shift()!;size-=length;
    localStorage.removeItem('kept:'+old);keptValues.delete(old);
  }
  try {
    localStorage.setItem('kept:'+name,text);
    localStorage.setItem('kept',JSON.stringify(keptIndex));
  } catch {forgetKept();}
}
// One answer, or all of them.
function forgetKept(name?: string) {
  for(const [other] of keptIndex) if(!name || other===name) localStorage.removeItem('kept:'+other);
  keptIndex=name?keptIndex.filter(([other])=>other!==name):[];
  if(name) keptValues.delete(name);else keptValues.clear();
  try {localStorage.setItem('kept',JSON.stringify(keptIndex));} catch {}
}
// What the composer and header last showed for a thread: {model, level, tokens, ring, context}.
const keptThread=()=>current && kept('thread:'+current.session) || {};
function keepThread(props: object) {if(current) keep('thread:'+current.session,{...keptThread(),...props});}
// The end of each recent thread. Reopening one shows it while the real history loads.
const CHAT_ROWS=40,CHAT_SIZE=6e4,CHAT_THREADS=12,CHAT_OUTPUT=2000;
const REPLAYED=['history','user','answer','tool','result','notice','delta','activity','thought'];
let chatRows: ChatRow[]=[]; // What the open thread shows, as it is saved.
let replay: BridgeEvent[] | null=null; // The real history, held until it is whole. Null unless saved messages stand in for it.
function noteRow(e: BridgeEvent) {
  const {kind,id,body,timestamp,error}=e;
  if(kind==='user') chatRows.push({kind,body,timestamp,history:true,imageCount:e.images?.length || e.imageCount}); // Never image bytes.
  else if(kind==='answer' && (body || error)) chatRows.push({kind,body,timestamp,error,history:true});
  else if(kind==='notice') chatRows.push({kind,body});
  else if(kind==='tool') chatRows.push({kind,id,name:e.name,label:e.label,title:e.title,tasks:e.tasks,from:e.from,diff:e.diff?.slice(0,CHAT_OUTPUT)});
  else if(kind==='result') chatRows.push({kind,id,failed:e.failed,pictures:e.pictures,body:body && body.length>CHAT_OUTPUT?body.slice(0,CHAT_OUTPUT)+'\n…':body});
  if(chatRows.length>400) chatRows=chatRows.slice(-200);
}
function keepChat() {
  const name='chat:'+current!.session,done=new Set(chatRows.filter(e=>e.kind==='result').map(e=>e.id)),tail: ChatRow[]=[];
  let size=0;
  for(const e of chatRows.slice().reverse()) {
    if(e.kind==='tool' && !done.has(e.id)) continue; // It would look as if it were still running.
    size+=JSON.stringify(e).length;
    if(tail.length===CHAT_ROWS || size>CHAT_SIZE) break;
    tail.unshift(e);
  }
  forgetKept(name); // Saved again as the newest.
  if(tail.length) keep(name,tail);
  for(const [old] of keptIndex.filter(([other])=>other.startsWith('chat:')).slice(0,-CHAT_THREADS)) forgetKept(old);
}
function showSavedChat() {
  chatRows=[];replay=null;
  const saved=kept('chat:'+current!.session);
  if(!Array.isArray(saved) || !saved.length) return;
  replay=[];drawRows(saved);
  tools.reset();
}
// Messages as they were, with nothing about them still going on.
function drawRows(rows: ChatRow[]) {
  for(const e of rows) {
    if(e.kind==='user') add(userMessage(e));
    else if(e.kind==='tool') tools.start(e);
    else if(e.kind==='result') tools.finish(e);
    else if(e.kind==='notice') add(el('div','notice',e.body));
    else {
      if(e.body) renderAnswer(answer(),e);
      if(e.error) add(el('div','error',e.error));
    }
  }
}
// A thread opens with its newest messages. The ones before them are added as they are scrolled to.
let older: {button: HTMLButtonElement; id?: string; events: BridgeEvent[]} | null=null, firstAsked='';
let drawnApart: DocumentFragment | null=null; // Where messages are drawn, if not at the end of the chat.
// What is being read stays where it is while the chat grows above it.
function growAbove(change: ()=>void) {
  const below=scroller.scrollHeight-scroller.scrollTop;
  change();scroller.scrollTop=scroller.scrollHeight-below;
}
function offerOlder(count=0) {
  older?.button.remove();older=null;
  if(!count) return;
  const more=button('Show earlier messages',askOlder,'earlier');
  older={button:more,events:[]};
  growAbove(()=>log.prepend(more));
  if(!window.IntersectionObserver) return;
  const near=new window.IntersectionObserver(entries=>{
    if(!more.isConnected) near.disconnect();
    else if(entries.some(entry=>entry.isIntersecting)) {near.disconnect();askOlder();}
  },{root:scroller,rootMargin:'1200px'});
  near.observe(more);
}
function askOlder() {
  if(!older || older.id || !isReady()) return;
  older.button.disabled=true;older.button.textContent='Loading…';
  older.events=[];older.id=rpc('older');
}
function olderResult(e: BridgeEvent) {
  if(!older || e.id!==older.id) return;
  if(e.kind==='error') {older.id='';older.button.disabled=false;older.button.textContent='Show earlier messages';return;}
  older.events.push(...e.events!);
  if(e.part) return;
  const {events}=older,drawn=drawnApart=document.createDocumentFragment();
  try {tools.aside(drawn,()=>drawRows(events));} finally {drawnApart=null;}
  growAbove(()=>{log.prepend(drawn);offerOlder(e.older);});
}
// Replaces the saved messages in one step, so the chat never empties or flickers.
function showReplay() {
  const held=replay!,below=following?null:scroller.scrollHeight-scroller.scrollTop;
  replay=null;tools.reset();log.replaceChildren();
  for(const e of held) window.receive(e);
  // Someone reading further up stays where they were.
  if(below!==null) scroller.scrollTop=scroller.scrollHeight-below;
}
// Android handles uiMode changes without recreating this WebView or losing drafts.
const systemTheme=matchMedia('(prefers-color-scheme: dark)');
let appearance=globalThis.Device?.appearance?.() || localStorage.getItem('appearance') || 'system';
const CODE_THEMES: Record<string, string>={sonic:'Sonic',github:'GitHub',vscode:'VS Code','tokyo-night':'Tokyo Night',one:'One',catppuccin:'Catppuccin',dracula:'Dracula'};
let codeTheme=localStorage.getItem('codeTheme') || 'sonic';
if(!CODE_THEMES[codeTheme]) codeTheme='sonic';
function applyCodeTheme() {
  if(codeTheme==='sonic') delete document.documentElement.dataset.codeTheme;
  else document.documentElement.dataset.codeTheme=codeTheme;
}
// Code size in px at the default font scale. Wrap is shared with the editor's own button.
const CODE_SIZES={min:11,base:13,max:17};
let codeSize=Number(localStorage.getItem('codeSize')) || CODE_SIZES.base;
codeSize=Math.min(CODE_SIZES.max,Math.max(CODE_SIZES.min,codeSize));
function applyCodeStyle() {
  const root=document.documentElement;
  if(codeSize===CODE_SIZES.base) root.removeAttribute('style');
  else root.setAttribute('style',`--code-size:${codeSize/16}rem`);
  if(localStorage.getItem('wrapCode')==='1') root.dataset.codeWrap='';
  else delete root.dataset.codeWrap;
}
window.systemThemeChanged=()=>{
  const dark=globalThis.Device?.systemDark?.() ?? systemTheme.matches;
  document.documentElement.dataset.theme=appearance==='system'?(dark?'dark':'light'):appearance;
  applyCodeTheme();
  refreshPicker();
  if(terminal) terminal.options.theme=terminalTheme();
  themeVisuals();
};
systemTheme.addEventListener?.('change',window.systemThemeChanged);
window.systemThemeChanged();applyCodeStyle();
function appearanceOptions() {
  const wrap=el('div','line levels appearance');
  wrap.setAttribute('role','group');wrap.setAttribute('aria-label','Appearance');
  for(const label of ['System','Light','Dark']) {
    const mode=label.toLowerCase();
    const option=button(label,()=>{
      appearance=mode;
      if(globalThis.Device?.setAppearance) Device.setAppearance!(mode);else store('appearance',mode);
      window.systemThemeChanged();
      for(const b of wrap.children) {
        b.classList.toggle('selected',b===option);b.setAttribute('aria-pressed',String(b===option));
      }
    },mode===appearance?'selected':'');
    option.setAttribute('aria-pressed',String(mode===appearance));wrap.append(option);
  }
  return wrap;
}
$('theme').onclick=()=>{modal('appearance','Appearance');panel.append(appearanceOptions());};
function persistDraft() {if(current) store('draft:'+current.session,draft.value);}
const rootLabel=standalone()?'Projects':'~';
const pathLabel=(p: string)=>p===home?rootLabel:p.startsWith(home+'/')?rootLabel+p.slice(home.length):p;
const base=(p: string)=>p===home?(standalone()?'Projects':'Home'):p.split('/').pop() || '/';
function rpc(type: string, props: object={}) {
  const id=String(++seq);
  Device.send(JSON.stringify({type,epoch,id,session:current?.session,...props}));return id;
}
// Git, GitHub and the editor work in the open thread's folder, or in this one when a project's sheet opened them.
let gitFolder='';
const folderRpc=(type: string,props: object={})=>rpc(type,gitFolder?{project:gitFolder,...props}:props);
function page(id: string) {
  if(id!=='editor' && id!=='repo' && id!=='git') gitFolder='';
  if(rolling) id='onboard'; // The app loads behind the first run.
  closeFamily();leaveDictation();
  for(const item of ['setup','projects','chat','shell','editor','files','git','preferences','info','repo','onboard']) $(item).hidden=item!==id;
  if(id==='projects' || id==='chat') store('inboxOpen',id==='projects'?'1':'');
  placeToast();tellWidgets();
}
let trigger: HTMLElement | null | undefined;
let drag: {id: number; height: number; start: number; last: number; time: number; velocity: number; y: number} | null | undefined;
let spring: number | null | undefined;
function backSheet() {
  if(sheet==='call') tools.back(); else if(sheet==='artifact' && reviewBack) reviewBack(); else if(sheet==='options' && $('threadActions').hidden) $('more').click(); else close();
}
function modal(id: string, title: string) {
  closeFamily();
  if(sheet==='provider' && id!=='provider') endLogin();
  if(!sheet) trigger=document.activeElement as HTMLElement | null;
  resetDrag();
  sheet=id;veil.dataset.view=id;$('sheetTitle').textContent=title;
  const deeper=id==='call'; // Its button goes back instead.
  $('close').setAttribute('aria-label',deeper?'Back':'Close');$('close').querySelector('use')!.setAttribute('href',deeper?'#right':'#cross');
  $('threadSearch')?.remove();
  $('projectPin').hidden=$('projectNote').hidden=id!=='workspace';
  grip.hidden=id==='quick' || id==='options';$('threadActions').hidden=id!=='options';
  panel.replaceChildren();panel.scrollTop=0;
  veil.inert=false;veil.setAttribute('aria-hidden','false');veil.classList.add('open');
  $('close').focus({preventScroll:true});
  for(const page of document.querySelectorAll<HTMLElement>('body > section')) page.inert=true;
  placeToast();
}
function close() {
  if(!sheet) return;
  if(!editorOpen() && !githubOpen() && !changesOpen()) gitFolder='';
  if(sheet==='provider') endLogin();
  const quick=sheet==='quick';sheet='';effort=null;resetDrag();veil.classList.remove('open');veil.inert=true;
  for(const page of document.querySelectorAll<HTMLElement>('body > section')) page.inert=false;
  if(quick) resize();
  placeToast();
  trigger?.focus({preventScroll:true});trigger=null;
  veil.setAttribute('aria-hidden','true');
}
veil.addEventListener('transitionend',e=>{
  if(e.target===veil && !sheet) panel.replaceChildren();
});
$('close').onclick=()=>sheet==='call' ? tools.back() : close();
shade.onclick=close;
document.addEventListener('pointerdown',()=>document.documentElement.classList.remove('keyboard'),true);
document.addEventListener('keydown',e=>{
  if(e.target!==draft) document.documentElement.classList.add('keyboard');
  if(!sheet) {if(e.key==='Escape' && closeFamily()) e.preventDefault();return;}
  if(e.key==='Escape') {e.preventDefault();backSheet();}
  if(e.key==='Tab') {
    const items=[...drawer.querySelectorAll<HTMLElement>('button:enabled,input:enabled,summary,[tabindex="0"]')].filter(item=>!item.closest('[hidden]'));
    const first=items[0], last=items[items.length-1];
    if(document.activeElement===(e.shiftKey?first:last)) {
      e.preventDefault();(e.shiftKey?last:first).focus();
    }
  }
});
// Track only the header, leaving lists, text selection and scroll gestures native.
function resetDrag() {
  if(spring) {cancelAnimationFrame(spring);spring=null;}
  drag=null;veil.classList.remove('dragging');
  drawer.style.transform='';shade.style.opacity='';
}
grip.onpointerdown=e=>{
  if(!sheet || drag || e.button!==0 || !e.isPrimary || (e.target as Element).closest('button,label') || matchMedia('(min-width: 740px)').matches) return;
  const rect=drawer.getBoundingClientRect();
  const offset=rect.bottom-veil.getBoundingClientRect().bottom;
  if(spring) {cancelAnimationFrame(spring);spring=null;}
  drag={id:e.pointerId,height:rect.height,start:e.clientY-offset,last:e.clientY,time:e.timeStamp,velocity:0,y:offset};
  grip.setPointerCapture(e.pointerId);
  veil.classList.add('dragging');
  drawer.style.transform=`translateY(${offset}px)`;
  shade.style.opacity=String(1-offset/rect.height);
};
grip.onpointermove=e=>{
  if(drag?.id!==e.pointerId) return;
  const delta=e.clientY-drag.start;
  drag.y=delta<0 ? delta*.42/(1-delta/drag.height) : delta;
  const elapsed=e.timeStamp-drag.time;
  if(elapsed>0) drag.velocity=(e.clientY-drag.last)/elapsed;
  drag.last=e.clientY;drag.time=e.timeStamp;
  drawer.style.transform=`translateY(${drag.y}px)`;
  shade.style.opacity=String(Math.max(0,1-drag.y/drag.height));
};
grip.onpointerup=e=>{
  if(drag?.id!==e.pointerId) return;
  const {y,height}=drag;
  const velocity=e.timeStamp-drag.time<80?drag.velocity:0;
  if(y>10 && y+velocity*170>height*.4) {close();return;}
  if(matchMedia('(prefers-reduced-motion: reduce)').matches) {resetDrag();return;}
  drag=null;
  // Critically damped return, starting with the finger's release velocity.
  const start=performance.now();
  function settle(now: number) {
    const t=now-start, offset=(y+(velocity+.024*y)*t)*Math.exp(-.024*t);
    drawer.style.transform=`translateY(${offset}px)`;
    shade.style.opacity=String(1-offset/height);
    if(t>400 || (t>100 && Math.abs(offset)<.25)) resetDrag();
    else spring=requestAnimationFrame(settle);
  }
  spring=requestAnimationFrame(settle);
};
grip.onlostpointercapture=grip.onpointercancel=e=>{if(drag?.id===e.pointerId) resetDrag()};
window.goBack=()=>{
  if(sheet){backSheet();return true;}
  if(closeFamily() || discardDictation()) return true;
  if(rolling) {
    if($('rollBack').hidden) return false;
    $('rollBack').click();return true;
  }
  if(terminalOpen()){leaveTerminal();return true;}
  if(editorOpen()){backEditor();return true;}
  if(filesOpen()){backFiles();return true;}
  if(changesOpen()){backChanges();return true;}
  if(settingsOpen()){backSettings();return true;}
  if(infoOpen()){closeInfo();return true;}
  if(githubOpen()){githubBack();return true;}
  if(!$('suggest').hidden){dismissed=suggestion!.start;hideSuggest();return true;}
  if(editing){draft.blur();return true;}
  if(!$('chat').hidden){projects();return true;}
  return false;
};
$('install').onclick=()=>{
  modal('install','Install Pi');
  panel.append(el('p','','Install Termux from F-Droid or GitHub. Run this line in Termux, answer any questions with Enter, then run pi and type /login.'),
    block('Termux',setupCommand),
    button('Open Termux',()=>Device.termux(),'primary'));
};
function copied(control: HTMLElement & {resetTimer?: number}, label?: string) {
  clearTimeout(control.resetTimer);
  const image=control.querySelector('use')!;
  image.setAttribute('href','#check');control.classList.add('copied');
  if(label) control.querySelector('span')!.textContent='Copied';
  control.resetTimer=setTimeout(()=>{
    control.classList.remove('copied');image.setAttribute('href','#copy');
    if(label) control.querySelector('span')!.textContent=label;
  },2200);
}
$('copySetup').onclick=()=>{
  Device.copy(setupCommand);copied($('copySetup'),'Copy setup');toast('Paste and run the command in Termux.');
};
$('report').onclick=()=>Device.diagnostics();
$('settings').onclick=()=>Device.settings();$('termux').onclick=()=>Device.termux();
function connecting() {
  $('connect').disabled=true;$('problem').hidden=true;$('report').hidden=true;
  if(standalone()) {
    $('connect').querySelector('span')!.textContent='Starting Sonic…';
    $('settings').hidden=true;
    $('setupTitle').textContent='Getting ready';
    $('setupNote').textContent=localStorage.getItem('configured')?'Opening your projects…':'Setting up the tools included with Sonic. This may take a moment the first time.';
  } else $('connect').querySelector('span')!.textContent='Connecting…';
}
$('connect').onclick=()=>{connecting();Device.connect();};
function manageProvider() {
  if(!standalone()) return;
  if(isBusy() || runs.size) return toast('Wait for all tasks to finish before changing providers.','blocked');
  if(creating) return toast('Wait for project creation to finish first.','blocked');
  persistDraft();startLogin();
}
function chooseRuntime(next: string) {
  if(next===runtimeMode()) return;
  if(isBusy() || runs.size) return toast('Wait for all tasks to finish before changing runtime.','blocked');
  if(creating) return toast('Wait for project creation to finish first.','blocked');
  settingsConfirm(next==='termux'?'Switch to Termux?':'Switch to bundled tools?',
    'Your thread and project lists will be cleared, because each runtime uses its own folders. Your files stay on this phone.',
    'Switch',()=>switchRuntime(next),'primary');
}
function switchRuntime(next: string, quiet=false) {
  Device.setRuntime(next);provider='';agentStates={};store('agents','{}');forgetKept();limits={answers:{}};usageData=null;
  // Saved threads point into the other runtime's folders, which this one can't open.
  recent=[];store('threads','[]');for(const cwd of Object.keys(copies)) delete copies[cwd];store('copies','{}');pinned.clear();store('projects','[]');store('inboxOpen','');current=null;
  disconnect();applyRuntimeUI();
  if(next==='termux' && !quiet && canOnboard()) {
    // Termux may already be set up from before, so try it before asking for anything.
    const at=rollNext(),probe=at==='run';
    startRolling(at,{run:probe?{step:'probing'}:undefined});if(probe) rollTry();
    return;
  }
  if(!quiet) toast(next==='termux'?'Switched to Termux. Finish setup, then connect.':'Switched to bundled tools.');
  if(next==='bundled') $('connect').click();
}
const settingsLabel=()=>standalone()?'Sonic settings and providers':'Sonic settings and runtime';
function applyRuntimeUI() {
  if(!embedded) return;
  const stand=standalone();
  document.title=$('setup').querySelector('header b')!.textContent='Sonic';
  $('setup').classList.toggle('standalone',stand);
  for(const id of ['steps','copySetup','termux']) {const node=$(id);if(node) node.hidden=stand;}
  $('install').hidden=stand;
  $('settings').textContent=stand?'Manage providers':'Appearance';
  $('settings').onclick=stand?manageProvider:()=>{modal('appearance','Appearance');panel.append(appearanceOptions());};
  $('settings').hidden=false;
  $('disconnect').setAttribute('aria-label',settingsLabel());
  $('disconnect').classList.toggle('settings-link',stand);
  if(stand && !$('disconnect').querySelector('span')) $('disconnect').append(el('span','','Settings'));
  else if(!stand) $('disconnect').querySelector('span')?.remove();
  $('addProvider').onclick=$('chatProvider').onclick=manageProvider;
  $('providerIntro').hidden=termuxRuntime() || !!provider;
  $('chatProvider').hidden=termuxRuntime() || !!provider;
  $('openTerminal').hidden=$('threadTerminal').hidden=stand; // The bundled tools have no terminal.
  $('welcomeNote').textContent=accessNote;$('welcomeNote').hidden=!stand;
  if($('exportZip')) $('exportZip').hidden=termuxRuntime();
  if(!stand) {
    $('setupTitle').textContent='Code from your phone';
    $('setupNote').textContent='Connect Pi to your local projects in Termux using your existing Pi login.';
    $('connect').querySelector('span')!.textContent='Connect to Termux';
  }
}
if(embedded) {
  const archive=row('folder','Export project ZIP','',()=>{
    if(runs.size) return toast('Wait for active tasks to finish before exporting.','blocked');
    const cwd=current!.cwd;
    modal('export','Export '+base(cwd));
    panel.append(el('p','','Includes hidden files such as .env that may contain secrets. Save to a trusted location.'),
      el('p','','Excludes Git history, node_modules and symbolic links. Up to 128 MiB and 10,000 entries.'),
      button('Choose where to save',()=>{close();Device.exportZip(cwd);},'primary'));
  });
  archive.id='exportZip';$('threadActions').append(archive);
  applyRuntimeUI();
}
function disconnect(){store('active','');store('configured','');Device.disconnect();close();}
// A thread without a harness is waiting for the user to pick one. There is no
// default. Stored threads that predate the choice ran on Pi.
function ownHarness() {
  return current ? current.harness || (stage==='choose'?'':'pi') : '';
}
// Each harness keeps its own history, so a thread can only change harness
// until its first message.
function threadStarted() {
  return !!current && !!(current.title || log.querySelector('.user,.earlier'));
}
function harnessMark(id: string) {
  const mark=el('div','harness-icon harness-logo');mark.append(icon('harness-'+id));return mark;
}
function openCursorSignIn(url: string) {
  if(!url) return;
  Device.copy(url);
  if(Device.openUrl) Device.openUrl(url);
  toast(Device.openUrl?
    'Sign-in link copied. Finish in your browser, then return to Sonic.':
    'Sign-in link copied. Paste it in a browser to continue.');
}
function refreshCursorViews() {
  refreshSettings('cursor');
  if(pickerShows('cursor')) {if(!catalog.cursor && harnessWanted('cursor')) loadHarness('cursor');renderPicker();}
}
function deliverCursorEvent(e: BridgeEvent) {
  applyCursorSnapshot(e.kind==='cursor_auth'?e:e.cursor);
  const done=e.kind==='cursor_auth_start';
  // The sign-in reply is built while sign-in is still closing. Ask once more.
  if(done) rpc('cursor_auth_status');
  if(done && e.cursor?.phase==='idle' || e.kind==='cursor_auth_logout') forgetAccount('cursor');
  refreshCursorViews();
}
function isCursorDelivery(e: BridgeEvent) {
  return e.kind==='cursor_auth' || (typeof e.kind==='string' && e.kind.startsWith('cursor_'));
}
function cursorAuthNote() {
  const fallback='Sign in to use Cursor in a thread.';
  return el('p','',cursorAuthSnapshot?.message || (cursorAuthUrl?
    'Finish signing in in your browser, then return to Sonic.':fallback));
}
function cursorAuthActions() {
  const start=button('Sign in to Cursor',()=>rpc('cursor_auth_start'),'primary');
  start.hidden=!cursorAuthSnapshot?.canSignIn;
  const cancel=button('Cancel sign-in',()=>rpc('cursor_auth_cancel',{flowId:cursorAuthFlowId}),'secondary');
  cancel.hidden=!cursorAuthSnapshot?.canCopyLink;
  const openLink=button('Open browser',()=>openCursorSignIn(cursorAuthUrl),'primary');
  openLink.hidden=!cursorAuthSnapshot?.canCopyLink;
  const copyLink=button('Copy sign-in link',()=>{
    if(cursorAuthUrl) {Device.copy(cursorAuthUrl);toast('Sign-in link copied.');}
  },'secondary');
  copyLink.hidden=!cursorAuthSnapshot?.canCopyLink;
  const logout=button('Sign out of Cursor',()=>rpc('cursor_auth_logout'),'secondary danger');
  logout.hidden=!cursorAuthSnapshot?.canSignOut;
  return [start,cancel,openLink,copyLink,logout];
}
function applyCursorSnapshot(data: CursorAuth | undefined) {
  if(!data) return;
  // Progress events carry only the phase, so derive the actions from it.
  const inFlow=['starting','waiting','verifying'].includes(data.phase!);
  cursorAuthSnapshot={...data,inFlow,canCopyLink:data.phase==='waiting' && !!data.authorizationUrl,
    canSignIn:!!data.sdkReady && !data.signedIn && !data.usesApiKey && !inFlow};
  cursorAuthFlowId=data.flowId || null;
  const url=data.authorizationUrl || '';
  if(data.phase!=='waiting') lastAutoOpenedCursorUrl='';
  else if(url && url!==lastAutoOpenedCursorUrl) {
    lastAutoOpenedCursorUrl=url;
    openCursorSignIn(url);
    if(!cursorAuthSnapshot?.message?.includes('browser')) {
      cursorAuthSnapshot={...cursorAuthSnapshot,message:'Finish signing in in your browser, then return to Sonic.'};
    }
  }
  cursorAuthUrl=url;
  if(data.signedIn || data.usesApiKey) setAgent('cursor','ready');
  else if(data.signedIn===false && data.sdkReady && data.phase==='idle') setAgent('cursor','signed_out');
}
// Google shows a code after sign-in. It is pasted back here.
let agyLogin: {url?: string; busy?: string} | null=null; // {url} while waiting for the code, {busy} between steps.
function refreshAgyViews() {
  refreshSettings('antigravity');
  if(pickerShows('antigravity')) renderPicker();
}
function agyAuth(action: string, extra: object={}) {
  agyLogin={...agyLogin,busy:action};rpc('agy_auth',{action,...extra});refreshAgyViews();
}
function agyResult(e: BridgeEvent) {
  delete harnessWork.antigravity;
  if(e.error) {agyLogin=agyLogin?.url && e.action!=='code'?{url:agyLogin.url}:null;toast(e.error,'failed');}
  else if(e.url) {
    agyLogin={url:e.url};Device.copy(e.url);if(Device.openUrl) Device.openUrl(e.url);
  } else {
    agyLogin=null;if(e.action==='cancel') delete catalog.antigravity;else forgetAccount('antigravity');
    if(e.action!=='cancel') setAgent('antigravity',e.signedIn?'ready':'signed_out');
    if(e.action!=='cancel') toast(e.signedIn?'Signed in to Antigravity.':'Signed out of Antigravity.');
    if(pickerShows('antigravity') && harnessWanted('antigravity')) loadHarness('antigravity');
  }
  refreshAgyViews();
}
let codexLogin: {url?: string; busy?: string} | null=null; // {url} while the browser signs in, {busy} between steps.
function refreshCodexViews() {
  refreshSettings('codex');
  if(pickerShows('codex')) renderPicker();
  if(rolling) drawRoll();
}
function codexAuth(action: string) {
  codexLogin={...codexLogin,busy:action};rpc('codex_auth',{action});refreshCodexViews();
}
function codexResult(e: BridgeEvent) {
  delete harnessWork.codex;
  if(e.error) {codexLogin=null;toast(e.error,'failed');}
  else if(e.url) {
    codexLogin={url:e.url};openCodexSignIn();
  } else {
    codexLogin=null;if(e.action==='cancel') delete catalog.codex;else forgetAccount('codex');
    if(e.action!=='cancel') setAgent('codex',e.signedIn?'ready':'signed_out');
    if(e.action!=='cancel') toast(e.signedIn?'Signed in to Codex.':'Signed out of Codex.');
    if((pickerShows('codex') || rollShows('codex')) && harnessWanted('codex')) loadHarness('codex');
  }
  refreshCodexViews();
}
function openCodexSignIn() {
  Device.copy(codexLogin!.url!);if(Device.openUrl) Device.openUrl(codexLogin!.url!);
}
function codexSignIn() {
  if(codexLogin?.busy && harnessWork.codex) return [progressBar('codex',harnessWork.codex),button('Cancel sign-in',()=>codexAuth('cancel'))];
  if(codexLogin?.busy) return [el('p','',codexLogin.busy==='start'?'Preparing sign-in… The first time, this installs Codex.':'Working…')];
  if(!codexLogin?.url) return [button('Sign in to Codex',()=>codexAuth('start'),'primary')];
  return [el('p','','Sign in with ChatGPT in your browser, then come back. The link is copied too.'),
    button('Open browser',openCodexSignIn,'secondary'),
    button('Cancel sign-in',()=>codexAuth('cancel'),'secondary')];
}
function agySignIn() {
  if(agyLogin?.busy && harnessWork.antigravity) return [progressBar('antigravity',harnessWork.antigravity),button('Cancel sign-in',()=>agyAuth('cancel'))];
  if(agyLogin?.busy) return [el('p','',agyLogin.busy==='start'?'Preparing sign-in… The first time, this downloads Antigravity.':'Working…')];
  if(!agyLogin?.url) return [button('Sign in to Antigravity',()=>agyAuth('start'),'primary')];
  const code=el('input');code.type='text';code.placeholder='Paste the code';code.setAttribute('aria-label','Sign-in code');
  code.autocomplete='off';
  return [el('p','','Sign in with Google, then paste the code it shows. The sign-in link is copied.'),code,
    button('Finish sign-in',()=>{if(code.value.trim()) agyAuth('code',{code:code.value.trim()});},'primary'),
    button('Open browser',()=>{Device.copy(agyLogin!.url!);if(Device.openUrl) Device.openUrl(agyLogin!.url!);},'secondary'),
    button('Cancel sign-in',()=>agyAuth('cancel'),'secondary')];
}
$('disconnect').onclick=()=>openSettings();
function saveThread(title?: string) {
  const thread=current!;
  if(!thread.title && title) thread.title=title.trim().replace(/\s+/g,' ').slice(0,80);
  thread.time=Date.now();recent=[thread,...recent.filter(t=>t.session!==thread.session)];
  saveRecent();store('active',JSON.stringify(thread));
}
interface FilterOptions<T> {search?: boolean | null; match?: (value: T)=>unknown; empty?: string; onQuery?: (query: string)=>unknown}
type FilterItem<T>={value: T; text: string};
function filterList<T>(container: HTMLElement, items: FilterItem<T>[] | (()=>FilterItem<T>[]), placeholder: string, render: (value: T)=>Node, {search=false,match,empty,onQuery}: FilterOptions<T>={}) {
  const list=el('div');
  let query='';
  function update() {
    const all=typeof items==='function'?items():items;
    const rows=all.filter(item=>item.text.includes(query) && (!match || match(item.value)));
    list.replaceChildren();
    if(!rows.length) list.append(el('p','notice',!query && empty ? empty : 'No matches. Try another search.'));
    let offset=0;
    function more() {
      const chunk=rows.slice(offset,offset+100);
      offset+=chunk.length;list.append(...chunk.map(({value})=>render(value)));
      if(offset<rows.length) {
        const buttonMore=button('Show more',()=>{buttonMore.remove();more()});list.append(buttonMore);
      }
    }
    more();
  }
  // `search:null` leaves the field out: the Inbox has its own search button.
  if(search || search!==null && (typeof items==='function'?items():items).length>5) {
    const wrap=el('label','search-field'),field=el('input');
    field.type='search';field.enterKeyHint='search';field.placeholder=placeholder;field.setAttribute('aria-label',placeholder);
    field.autocapitalize='off';field.spellcheck=false;
    field.oninput=()=>{query=field.value.trim().toLowerCase();onQuery?.(query);update();};
    wrap.append(icon('search'),field);container.append(wrap);
  }
  container.append(list);update();return update;
}
// Running state is live only. A final result stays in the inbox until the
// thread is reopened or starts a new task.
function setRun(session: string, status?: string | null, result: string | null=null) {
  if(status) runs.set(session,status);else runs.delete(session);
  if(status!=='Review') requests.delete(session);
  dropToasts(session);
  const thread=recent.find(t=>t.session===session);
  // Activity reopens a settled thread. Approvals and failures wake a snoozed one.
  let moved=false;
  if(thread && status && thread.settledAt) {unsettle(thread);moved=true;}
  if(thread?.snoozedUntil && (status==='Review' || result==='Failed')) {wake(thread);moved=true;}
  if(thread && (thread.result || null)!==result) {
    if(result) thread.result=result;else delete thread.result;
    store('threads',JSON.stringify(recent));
  } else if(moved) store('threads',JSON.stringify(recent));
  if(moved) for(const list of document.querySelectorAll<HTMLElement>('.threads')) list.refreshThreads?.();
  // Update in place so a background approval doesn't reset search or scroll.
  for(const label of document.querySelectorAll<HTMLElement>('.thread-state')) {
    if(label.dataset.session===session) {
      label.textContent=thread?threadStatus(thread):status || '';
      label.classList.toggle('minus',thread?.result==='Failed');label.dataset.run=runs.get(session) || thread?.result || '';
      if(thread) label.closest('.row')!.firstElementChild!.replaceWith(threadIcon(thread));
    }
  }
  for(const fold of document.querySelectorAll<HTMLElement>('.fold')) fold.refreshFold?.();
  paintRail();updateMenu();
  if(!$('projects').hidden) updateInbox();
}
function updateMenu() {
  updateLineage();
  const waiting=[...runs].some(([id,state])=>id!==current?.session && state==='Review');
  $('menu').classList.toggle('waiting',waiting);
  $('menu').setAttribute('aria-label','Workspaces and threads'+(waiting?', approval needed':''));
}
function visitThread(t: Thread) {
  if(terminalOpen()) {detachTerminal();dropTerminal();}
  // Opening a thread that woke up acknowledges it.
  if(woke(t)) {wake(t);saveRecent();}
  if(current?.session===t.session && isReady()){
    if(!isBusy()) setRun(t.session);
    dropEditor();close();page('chat');return;
  }
  openThread(t);
}
function threadRow(t: Thread, details: Node | string, marked: boolean) {
  const item=row(threadIcon(t),t.title || 'New thread',details,()=>visitThread(t),marked);
  item.oncontextmenu=e=>{e.preventDefault();showThreadMenu(t);};
  return item;
}
interface HistoryOptions {search?: boolean; tree?: boolean; flat?: boolean; inbox?: boolean; limit?: number; section?: Section; empty?: string}
/** A thread, or one of the list's own rows between them. */
type HistoryRow=Thread & {section?: string; more?: number};
function historyRows(container: HTMLElement, threads: ()=>Thread[]=activeThreads, options: HistoryOptions={}) {
  container.replaceChildren();container.classList.add('threads');
  if(!threads().length && !options.search && !options.section) {
    const empty=el('div','empty');
    empty.append(icon('bubble'),el('b','','No threads yet'),el('p','','Open a folder and send a message to start your first thread.'));
    container.append(empty);return;
  }
  const dates=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric'});
  const today=new Date().toDateString();
  let query='',folds: Map<Thread, any>;
  const items=()=>{
    folds=new Map();
    return ((options.tree || options.flat?threads():options.section?sectionThreads(threads(),options.section,folds):sectioned(threads(),query,options.limit,folds)) as HistoryRow[]).map(t=>
      ({value:t,text:t.section || t.more?'':`${t.title || ''} ${pathLabel(t.cwd)}`.toLowerCase()}));
  };
  return container.refreshThreads=filterList<HistoryRow>(container,items,options.section?'Search threads':'Search threads or folders',t=>{
    if(t.section) return sectionRow(t as unknown as Parameters<typeof sectionRow>[0]);
    if(t.more) return button(`Show all ${t.more} active`,()=>showAgents(inboxFilters.allAgents),'show-all');
    if(!t.session) return folderRow(t.cwd);
    const marked=current?.session===t.session && !options.inbox;
    const note=t.parent?(options.tree?agentLabel(t):`${HARNESSES[agentHarness(t)]} subagent of ${parentTitle(t)}`):options.tree?'Root thread':copies[t.cwd]?pathLabel(copies[t.cwd]!)+' · separate copy':pathLabel(t.cwd);
    const details=el('small','thread-details');
    const status=el('b',t.result==='Failed'?'thread-state minus':'thread-state',threadStatus(t));
    status.dataset.session=t.session;
    details.append(el('span','',note),status);
    if(options.section) {
      // The sheet already names the folder, so a thread takes one line.
      const item=threadRow(t,'',marked),below=folds.get(t);
      item.children[1]!.after(status,el('time','',t.time?ageLabel(t.time):''));item.setAttribute('aria-description',agentLabel(t));
      return below?foldFamily(item,t,below,true):item;
    }
    const date=new Date(t.time!);
    if(!marked && !Number.isNaN(date.getTime())) details.append(el('time','',date.toDateString()===today?'Today':dates.format(date)));
    const item=threadRow(t,details,marked);
    if(options.tree) item.style.setProperty('--depth',String(t.depth || 0));
    const shown=options.inbox?swipeToArchive(item,t):item,below=folds.get(t);
    return below?foldFamily(shown,t,below,!options.inbox):shown;
  },{...options,search:options.inbox || options.section && options.section!=='settled'?null:options.search,onQuery:value=>query=value});
}
function uuid(){
  const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  return Array.from(bytes,(b,i)=>([4,6,8,10].includes(i)?'-':'')+b.toString(16).padStart(2,'0')).join('');
}
let folderMode='', folderRequest='';
function inProjects(path: unknown) {
  return typeof path==='string' && (path===home || path.startsWith(home+'/')) && !path.split('/').includes('..');
}
function browse(path='~', mode='open') {
  if(standalone()) {
    if(path==='~') path=home;
    if(!inProjects(path)) return toast('Choose a folder inside Projects.','blocked');
  }
  folderMode=mode;
  modal('folders',mode==='project'?'Add project folder':'Open folder');
  panel.append(el('p','loading','Reading folders…'));folderRequest=rpc('browse',{path});
}
$('browse').onclick=()=>browse();
function showFolders(data: FolderList | null) {
  if(sheet!=='folders' || (data?.id && data.id!==folderRequest)) return;
  panel.replaceChildren();
  const line=el('div','line path-input'), field=el('input');
  field.enterKeyHint='go';field.autocomplete='off';
  if(standalone() && data && !inProjects(data.cwd)) {
    panel.append(el('p','error','Choose a folder inside Projects.'),button('Back to Projects',()=>browse(home,folderMode)));return;
  }
  field.value=standalone()?(data?.cwd || home).slice(home.length+1):data?pathLabel(data.cwd):'~';
  field.spellcheck=false;field.autocapitalize='off';
  field.setAttribute('aria-label',standalone()?'Folder inside Projects':'Termux folder path');
  if(standalone()) line.append(el('small','','Projects /'));
  const navigate=(path: string)=>browse(path,folderMode);
  const go=()=>{
    const path=field.value.trim();
    navigate(standalone()?(path?home+'/'+path:home):path || '~');
  };
  field.onkeydown=e=>{if(e.key==='Enter' && !e.isComposing) go()};
  line.append(field,button('Go',go,''));panel.append(line);
  if(!data) return;
  const list=el('div','dirs scroll'),root=standalone() && data.cwd===home;
  const termuxHome=termuxRuntime() && data.cwd===home;
  if(data.cwd!==data.parent && (!standalone() || !root && inProjects(data.parent))) list.append(row('up','Parent folder','',()=>navigate(data.parent)));
  for(const name of data.names) {
    const item=row('folder',name,'',()=>navigate(data.cwd+'/'+name));
    item.append(icon('right'));list.append(item);
  }
  if(!data.names.length) list.append(el('p','notice',root?'No projects yet. Create one to get started.':'No visible subfolders. You can open this folder.'));
  if(data.more) list.append(el('p','','Showing 500 folders. Type a path above for others.'));
  if(root || termuxHome && folderMode==='project') {
    panel.append(list,button('New Project',()=>newProject(folderMode==='quick'),'primary'));return;
  }
  const select=button('',()=>{
    if(folderMode==='project') return pinProject(data.cwd,true);
    if(folderMode==='quick') return startQuick(data.cwd);
    openThread({cwd:data.cwd,session:uuid()});
  },'primary path-open');
  select.append(icon('folder'),el('span','',(folderMode==='project'?'Add ':'Open ')+base(data.cwd)));
  panel.append(list,select);
}
function openThread(thread: Thread, resume=false, model: Model | null=null) {
  if(standalone() && !thread.harness) thread.harness='pi'; // Nothing to choose.
  const choosing=!resume && !thread.harness && !thread.title;
  unqueue();
  const kept=thread===current?[...images]:[]; // Retrying or changing harness.
  leaveDictation();persistDraft();dropEditor();dropToasts(thread.session);current=thread;epoch++;store('active',JSON.stringify(current));
  const session=current.session;
  for(const id of Object.keys(catalog)) if(catalog[id].live) delete catalog[id];
  endTurn();followUp='';levels=level=null;switching=false;approvals='';syncThought();updateMenu();
  draft.value=localStorage.getItem('draft:'+session) || '';loadPicks();loadNotes();
  pendingText=localStorage.getItem('pending:'+session) || '';
  close();page('chat');stage=choosing?'choose':'starting';selectedModel=null;preview=approval=null;tools.reset();
  $('projectTitle').textContent=current.title || placeName(current.cwd);log.replaceChildren();following=true;$('latest').hidden=true;
  activity='';outcome='Ready';setTokens(keptThread().tokens || 0);ringRequest='';cached=null;drawRing(keptThread().ring || 0);
  opening=model?{model,level:model.level}:keptThread();
  importing=false;pendingImages=[];setImages(kept);showSavedChat();sync();scroll();
  clearTimeout(startupTimer);
  if(!resume && !thread.title) askWork(thread.cwd);
  if(choosing) return showPicker();
  // One still running can be watched until it finishes.
  if(agentOff(ownHarness()) && !runs.has(current.session)) return turnedOff();
  // Keep the picked model until the thread is ready, so a retry asks for it too.
  if(model) picked.set(current.session,{provider:model.provider,id:model.id});
  rpc('open',{cwd:current.cwd,session:current.session,resume,harness:current.harness,model:picked.get(current.session),
    ...(current.title?{}:{approvals:defaultApprovals()})});
  startupTimer=setTimeout(()=>failed(
    standalone()?'The workspace took too long to open. Try again.':
    `${HARNESSES[ownHarness()]} did not start. Check Termux setup and reconnect.`
  ),ownHarness()==='opencode'?75000:30000); // OpenCode's local server may take a minute.
}
function turnedOff() {
  const id=ownHarness();
  failed(HARNESSES[id]+' is turned off.',button('Turn on '+HARNESSES[id],()=>{switchAgent(id,true);openThread(current!);}));
}
function failed(error: string, fix?: Node) {
  clearTimeout(startupTimer);stage='failed';approval=null;replay=null;unqueue();close();tools.reset();sync();
  log.append(el('div','error',error),fix || button(standalone() || ownHarness()!=='pi'?'Try again':'Restart Pi',()=>openThread(current!)));
  if(!threadStarted()) log.append(button('Choose another harness',()=>showPicker()));
  log.append(button('Choose a folder',()=>browse()));
  if(termuxRuntime()) log.append(button('Disconnect',disconnect));
  $('welcome').hidden=true;
}
// The thread menu drops from its button. The composer and header already hold
// the model, approvals and context usage.
function showThreadOptions(title='Thread options') {
  modal('options',title);
  const {bottom,right}=$('more').getBoundingClientRect?.() || {};
  if(bottom) {veil.style.setProperty('--menu-top',bottom+'px');veil.style.setProperty('--menu-right',Math.max(8,innerWidth-right)+'px');}
}
$('more').onclick=()=>{
  showThreadOptions();
  $('showInfo').hidden=stage==='choose';
  $('separateCopy').hidden=!copies[current!.cwd];
  $('threadState').hidden=!recent.some(t=>t.session===current!.session);
  $('new').focus({preventScroll:true});
};
$('new').onclick=()=>openThread({cwd:projectOf(current!.cwd),session:uuid()});
$('separateCopy').onclick=showCopy;
$('separate').onclick=startCopy;
$('menu').onclick=showIndex;
$('artifacts').onclick=openFiles;
paintWork();
const FAVORITES_KEY='favoriteModels';
// Models per harness: {loading}, {models} or {error}. `live` marks a request
// answered by the open thread rather than by the picker's own listing.
let catalog: Record<string, Catalog>={}, pickerTab='', pickerProvider='', pickerQuery='';
let effort: (HTMLElement & {sync(): void}) | null=null, wantedLevel: {session: string; id: string; level: string} | null=null, quietLevel=''; // The open slider, a favorite's level to restore, and that request.
let switching=false; // A model change the thread hasn't confirmed.
const picked=new Map<string, {provider: string; id: string}>(); // Session -> model to set once its harness opens.
function favoriteHarness(f: Model): string {
  // Favorites saved before harnesses were recorded: infer from the id format.
  return HARNESSES[f.harness!]?f.harness!:f.provider==='cursor'?'cursor':f.id.startsWith(f.provider+':')?'opencode':'pi';
}
function readFavoriteModels(): HarnessModel[] {
  try {
    const list=JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    return Array.isArray(list)?(list as Model[]).filter(x=>typeof x?.provider==='string' && typeof x.id==='string').map(f=>({...f,harness:favoriteHarness(f)})):[];
  } catch {return [];}
}
const sameModel=(a: Model, b: Model)=>a.harness===b.harness && a.provider===b.provider && a.id===b.id;
function isFavoriteModel(m: Model) {
  return readFavoriteModels().some(f=>sameModel(f,m));
}
function toggleFavoriteModel(m: HarnessModel) {
  const list=readFavoriteModels(),on=!list.some(f=>sameModel(f,m));
  const {harness,provider,id,name,vision}=m,saved=isActiveModel(m) && level || undefined;
  store(FAVORITES_KEY,JSON.stringify(on?[...list,{harness,provider,id,name,vision,level:saved}]:list.filter(f=>!sameModel(f,m))));
  return on;
}
function harnessTab(tabs: HTMLElement, {id,label,iconNode}: {id: string; label: string; iconNode?: Node}) {
  const selected=pickerTab===id;
  const tab=button('',()=>showTab(id),'harness-tab'+(selected?' selected':''));
  tab.dataset.tab=id;tab.setAttribute('role','tab');tab.setAttribute('aria-selected',String(selected));
  if(iconNode) tab.append(iconNode);
  tab.append(el('span','',label));tabs.append(tab);
}
function effortLabel(level?: string | null) {
  return !level?'Default':level==='xhigh'?'Extra high':level.charAt(0).toUpperCase()+level.slice(1);
}
function providerLabel(id: string) {
  return typeof harnessLabel==='function'?harnessLabel(id):
    (id || 'model').replace(/-/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
}
function providerIcon(id: string) {
  if(HARNESSES[id]) return harnessMark(id); // Cursor and OpenCode also provide models.
  return typeof harnessIcon==='function'?harnessIcon(id):icon('layers');
}
const modelsKey=(id: string)=>'models:'+id+(id==='pi' && provider?':'+provider:'');
// The current list, or the last one while it loads.
const shownModels=(id: string): Model[] | null | undefined=>catalog[id]?.models || (catalog[id]?.error?null:kept(modelsKey(id)));
function keepModels(id: string, models?: Model[]) {
  if(models?.length) keep(modelsKey(id),models);else if(models) forgetKept(modelsKey(id));
}
// Signing in or out can change everything an account offers.
function forgetAccount(id: string) {
  delete catalog[id];forgetKept(modelsKey(id));
  forgetLimits(id);
}
const levelsKey=(m: Model)=>`levels:${ownHarness()}:${m.provider}:${m.id}`;
function loadHarness(id: string) {
  if(catalog[id] && !catalog[id].error) return;
  if(id==='pi' && standalone() && !provider || id==='cursor' && cursorAuthSnapshot?.inFlow) return;
  if(agentOff(id)) {catalog[id]={error:HARNESSES[id]+' is turned off in Settings → Agents.'};return;}
  catalog[id]={loading:true};rpc('harness_models',{harness:id});
}
const pickerOpen=()=>sheet==='models' || sheet==='quick';
// Whether the picker is listing this harness's models, alone or among all.
const pickerShows=(id: string)=>sheet==='models' && (pickerTab===id || pickerTab==='all') || rollShows(id);
const harnessWanted=(id: string)=>pickerTab===id || ownHarness()===id || rollShows(id);
function refreshPicker() {
  if(sheet==='models') renderPicker();else if(sheet==='quick') renderQuick();
}
// The usual changes: reasoning and favorites, in a small menu above the composer.
function showQuick() {
  modal('quick','Model and reasoning');placeQuick();resize();
  rpc('get_available_thinking_levels');renderQuick();
}
function placeQuick() {
  if(sheet!=='quick') return;
  // Keep the composer's bottom row, with the model's name, in view.
  const {bottom}=$('composer').getBoundingClientRect?.() || {};
  if(bottom) veil.style.setProperty('--quick',Math.max(0,innerHeight-bottom)+58+'px');
}
globalThis.addEventListener?.('resize',placeQuick);
function showPicker(tab=ownHarness()) {
  pickerTab=!tab || tab==='all' || tab==='favorites' || threadIds().includes(tab)?tab:'';pickerProvider=pickerQuery='';
  modal('models','Harness and model');
  if(isReady()) {
    // The open thread already has its engine running. Ask it directly.
    catalog[ownHarness()]={loading:true,live:true};
    rpc('get_available_models');rpc('get_available_thinking_levels');
  }
  if(HARNESSES[pickerTab]) loadHarness(pickerTab);
  renderPicker();
}
function showTab(id: string) {
  pickerTab=id;pickerProvider='';
  if(HARNESSES[id]) loadHarness(id);
  renderPicker();
  const tab=panel.querySelector<HTMLElement>('.harness-tab.selected');
  tab?.focus({preventScroll:true});tab?.scrollIntoView?.({block:'nearest',inline:'nearest'});
}
const showAllModels=()=>showPicker(threadIds().length>1?'all':ownHarness());
$('model').onclick=()=>isReady()?showQuick():showPicker();
function catalogResult(e: BridgeEvent & {harness: string}) {
  if(!HARNESSES[e.harness]) return;
  const before=JSON.stringify(shownModels(e.harness));
  delete harnessWork[e.harness];keepModels(e.harness,e.models);
  if(!catalog[e.harness]?.live) catalog[e.harness]=e.error?{error:e.error}:{models:e.models};
  // Installing Cursor can change whether sign-in is the missing step.
  if(e.error && e.harness==='cursor') rpc('cursor_auth_status');
  if(e.models?.length) setAgent(e.harness,'ready');
  else if(/not signed in/i.test(e.error || '')) setAgent(e.harness,'signed_out');
  else checkAgents(); // Listing may have just installed it.
  refreshSettings(e.harness);
  routineCatalog();
  // An unchanged list stays as it is, under the finger that may be scrolling it.
  if(pickerShows(e.harness) && (rolling || !e.models?.length || before!==JSON.stringify(e.models))) renderPicker();
}
function liveModels(result: Catalog) {
  const id=ownHarness(),before=JSON.stringify(shownModels(id));
  catalog[id]=result;keepModels(id,result.models);
  if(pickerShows(id) && (rolling || !result.models?.length || before!==JSON.stringify(result.models))) renderPicker();
}
const activeModel=()=>selectedModel && {harness:ownHarness(),provider:selectedModel.provider,id:selectedModel.id};
const isActiveModel=(m: Model)=>!!selectedModel && sameModel(activeModel()!,m);
// Reasoning is saved with a favorite, so picking it later restores both.
function commitLevel(value: string) {
  level=value;wantedLevel=null;sync();
  const own=activeModel(),list=readFavoriteModels();
  if(own && list.some(f=>sameModel(f,own))) store(FAVORITES_KEY,JSON.stringify(list.map(f=>sameModel(f,own)?{...f,level:value}:f)));
  return rpc('set_thinking_level',{level:value});
}
// A favorite's level can only be set once its model is running.
function applyWantedLevel() {
  if(!wantedLevel || !isReady() || isBusy() || wantedLevel.session!==current!.session || selectedModel?.id!==wantedLevel.id) return;
  const value=wantedLevel.level;wantedLevel=null;
  if(value!==level) quietLevel=rpc('set_thinking_level',{level:value});
}
function pickModel(m: HarnessModel) {
  const own=ownHarness(),model={provider:m.provider,id:m.id,name:m.name,level:m.level},started=threadStarted();
  if(isActiveModel(m) && isReady()) {
    if(m.level && m.level!==level && levels?.includes(m.level)) commitLevel(m.level);
    return close();
  }
  if(own===m.harness && isReady()) {
    levels=null;switching=true;rpc('set_model',{provider:m.provider,modelId:m.id});
    // The list stays open to adjust reasoning for the new model.
    if(sheet==='models') renderPicker();else close();
  } else if(own!==m.harness && started) {
    close();openThread({cwd:current!.cwd,session:uuid(),harness:m.harness},false,model);
    toast(`New ${HARNESSES[m.harness]} thread in ${base(current!.cwd)}.`);
  } else {close();current!.harness=m.harness;openThread(current!,false,model);}
  wantedLevel=m.level?{session:current!.session,id:m.id,level:m.level}:null;
}
function effortPanel(note=false) {
  effort=null;
  if(!levels) {
    const wait=el('div','effort waiting'),top=el('div','effort-top');
    top.append(el('span','','Reasoning'),el('span','','Loading…'));wait.append(top,el('div','effort-track'));return wait;
  }
  if(levels.length<2) return note?el('p','effort-none','This model has no reasoning levels.'):null;
  const session=current!.session;
  effort=effortControl({levels,get:()=>level!,change:(value: string)=>{level=value;sync();},
    commit:(value: string)=>{if(current?.session===session) commitLevel(value);},visible:pickerOpen}) as NonNullable<typeof effort>;
  return effort;
}
function renderQuick() {
  if(sheet!=='quick') return;
  const list=el('div','quick-favorites'),own=ownHarness(),started=threadStarted(),top=panel.querySelector('.quick-favorites')?.scrollTop || 0;
  const favorites=readFavoriteModels().filter(m=>threadIds().includes(m.harness));
  for(const m of favorites) {
    const active=isActiveModel(m),name=HARNESSES[m.harness];
    const item=row(harnessMark(m.harness),m.name || m.id,started && m.harness!==own?name+' · new thread':name,()=>pickModel(m),active);
    if(m.level) item.querySelector('span')!.after(el('span','quick-level',effortLabel(m.level)));
    list.append(item);
  }
  if(!favorites.length) list.append(el('p','picker-note','Star a model to keep it here.'));
  const all=button('All models',showAllModels,'quick-all');all.append(icon('right'));
  panel.replaceChildren(el('div','caption','Favorites'),list,all,effortPanel(true)!);list.scrollTop=top;
}
function modelRow(m: HarnessModel) {
  const active=isActiveModel(m);
  const item=button('',()=>pickModel(m),'model-row row'+(active?' selected':''));
  const body=el('div','model-row-body');
  body.append(el('span','model-title',m.name || m.id));
  const badge=el('span','model-badge'),harness=pickerTab==='favorites';
  // The heading already names a harness that is its own provider.
  if(harness || m.provider!==m.harness) badge.append(harness?harnessMark(m.harness):providerIcon(m.provider),el('span','',harness?HARNESSES[m.harness]:providerLabel(m.provider)));
  if(m.vision) badge.append(el('span','model-tag','Images'));
  if(badge.childElementCount) body.append(badge);
  const fav=button('',e=>{
    e.stopPropagation();
    const on=toggleFavoriteModel(m);
    if(pickerTab==='favorites') renderPicker();else paint(on);
  },'model-fav icon-btn');
  function paint(on: boolean) {
    fav.setAttribute('aria-label',on?'Remove favorite':'Add favorite');
    fav.replaceChildren(icon(on?'starOn':'star'));
  }
  paint(isFavoriteModel(m));
  if(active) {item.append(icon('check'));item.setAttribute('aria-current','true');}
  item.prepend(body);item.append(fav);
  return item;
}
// Setup and sign-in live in Settings.
function openAgentSettings(id='') {
  close();openSettings();showSettings('agents');
  if(id && SETTINGS_PAGES[id] && !standalone()) showSettings(id);
}
function harnessList() {
  const list=el('div','harness-list'),ids=readyIds();
  const checking=!ids.length && harnessIds().some(id=>!agentState(id) && !agentOff(id));
  list.append(el('p','picker-note',ids.length?'Choose a harness for this thread.':checking?'Checking your agents…':'No agents are on yet.'));
  for(const id of ids) {
    const item=row(harnessMark(id),HARNESSES[id],harnessNotes[id],()=>showTab(id));
    item.append(icon('right'));list.append(item);
  }
  const manage=row('promptIcon','Manage agents','Turn agents on or sign in, in Settings',()=>openAgentSettings());
  manage.append(icon('right'));list.append(manage);
  return list;
}
// Whatever stands between the user and this harness's models, or null.
function harnessSetup(id: string) {
  const box=el('div','picker-setup'),entry=catalog[id],name=HARNESSES[id],state=agentState(id);
  const fix=(text: string)=>{box.append(el('p','',text),button('Open Settings',()=>openAgentSettings(id),'primary'));return box;};
  if(state==='missing' || id==='claude' && claudeSteps()) return fix(`${name} isn’t set up yet.`);
  if(state==='signed_out' || /not signed in|sign in to/i.test(entry?.error || '')) return fix(`Sign in to ${name} to use it.`);
  if(entry?.error) {
    box.append(el('p','error',entry.error),button('Try again',()=>showTab(id)));return box;
  }
  const models=shownModels(id);
  if(!models) {
    if(harnessWork[id]) box.append(progressBar(id,harnessWork[id]));else box.append(el('p','','Loading models…'));
    return box;
  }
  if(!models.length) return fix(`${name} returned no models.`);
  return null;
}
function harnessHeading(id: string) {
  const heading=el('div','harness-heading');
  heading.append(harnessMark(id),el('b','',HARNESSES[id]));
  if(threadStarted()) heading.append(el('small','',id===ownHarness()?'This thread':'Starts a new thread'));
  return heading;
}
function renderPicker() {
  if(rolling?.at==='pick') drawRoll();
  if(sheet!=='models') return;
  const own=ownHarness(),tab=pickerTab,all=tab==='all',favorites=tab==='favorites',ids=pickerIds();
  const old=panel.querySelector<HTMLElement>('.model-list'),top=old?.dataset.tab===tab?old.scrollTop:0;
  const chipsLeft=panel.querySelector('.harness-tabs')?.scrollLeft || 0,typing=(document.activeElement as HTMLInputElement | null)?.type==='search';
  const tabs=el('div','harness-tabs'),list=el('div','model-list');list.dataset.tab=tab;
  tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Harnesses');
  if(own && ids.length>1) harnessTab(tabs,{id:'all',label:'All'});
  harnessTab(tabs,{id:'favorites',label:'Favorites',iconNode:icon(favorites?'starOn':'star')});
  for(const id of ids) harnessTab(tabs,{id,label:HARNESSES[id],iconNode:harnessMark(id)});
  panel.replaceChildren(tabs,list);tabs.scrollLeft=chipsLeft;
  const dock=isReady() && effortPanel();
  if(dock) panel.append(dock);
  if(!tab) {list.append(harnessList());return;}
  const setup=favorites?null:harnessSetup(all?own:tab);
  if(setup) list.append(harnessHeading(all?own:tab),setup);
  if(setup && !all) return;
  const order=all?[own,...ids.filter(id=>id!==own)]:[tab];
  const models: HarnessModel[]=favorites?readFavoriteModels().filter(m=>ids.includes(m.harness)):
    order.flatMap(id=>(shownModels(id) || []).map(m=>({...m,harness:id})));
  const providers=all || favorites?[]:[...new Set(models.map(m=>m.provider))].sort((a,b)=>providerLabel(a).localeCompare(providerLabel(b)));
  if(models.length || favorites) {
    const box=el('div');let group='';
    const update=filterList<HarnessModel>(box,()=>{
      group='';
      return models.filter(m=>pickerQuery || !pickerProvider || m.provider===pickerProvider)
        .map(m=>({value:m,text:`${m.name || ''} ${m.id} ${m.provider} ${providerLabel(m.provider)} ${HARNESSES[m.harness]}`.toLowerCase()}));
    },favorites?'Search favorites…':all?'Search models…':`Search ${HARNESSES[tab]} models…`,m=>{
      const item=modelRow(m);
      if(favorites || group===m.harness) return item;
      group=m.harness;
      const start=document.createDocumentFragment();start.append(harnessHeading(group),item);return start;
    },{search:true,onQuery:value=>{pickerQuery=value;},empty:'No favorite models yet. Star a model to keep it here.'});
    const [search,rows]=box.children,field=search.querySelector('input')!;
    panel.prepend(search);list.append(rows);
    if(pickerQuery) {field.value=pickerQuery;(field.oninput as ()=>void)();}
    if(typing) field.focus({preventScroll:true});
    if(providers.length>1) {
      const chips=el('div','provider-chips');
      chips.setAttribute('role','group');chips.setAttribute('aria-label','Providers');
      for(const id of ['',...providers]) {
        const chip=button(id?providerLabel(id):'All',()=>{
          pickerProvider=id;
          for(const b of chips.children) b.setAttribute('aria-pressed',String(b===chip));
          update();
        },'');
        chip.setAttribute('aria-pressed',String(id===pickerProvider));chips.append(chip);
      }
      tabs.after(chips);
    }
  }
  // Listing another harness can start or download it, so wait to be asked.
  if(all) for(const id of order) if(id!==own && !shownModels(id)) {
    const more=row(harnessMark(id),HARNESSES[id],'Show models',()=>showTab(id));
    more.append(icon('right'));list.append(more);
  }
  if(tab==='pi' && standalone()) panel.prepend(button('Provider: '+provider,manageProvider,'picker-provider'));
  list.scrollTop=top;
}
$('changes').onclick=()=>showChanges();
$('github').onclick=()=>showGithub();
function setTokens(count: number) {
  threadTokens=count;
  if(count) keepThread({tokens:count});
  const usage=$('usage');
  usage.hidden=!count;
  const short=count>=1e6?(count/1e6).toFixed(1)+'M':count>=1000?(count/1000).toFixed(1)+'k':String(count);
  usage.textContent=short;
  usage.append(el('span','',' tokens'));
  usage.setAttribute('aria-label',`${count.toLocaleString()} tokens in this thread. Show context usage`);
}
function thoughtDuration() {
  const seconds=Math.floor((Date.now()-thoughtStart!)/1000);
  return seconds<1?'<1s':seconds+'s';
}
function syncThought(thinking=false) {
  if(thinking===(thoughtStart!==null)) return;
  $('thought').hidden=!thinking;
  if(!thinking) {
    if(musing) musing.title.textContent='Thought '+thoughtDuration();
    musing=null;clearTimeout(thoughtTimer);thoughtStart=null;return;
  }
  thoughtStart=Date.now();
  const tick=()=>{
    $('thoughtElapsed').textContent=thoughtDuration();paintJump();
    thoughtTimer=setTimeout(tick,1000);
  };
  tick();
}
// What the model is thinking, folded away until tapped. It is never saved, so it is gone once the thread reloads.
let musing: {title: HTMLElement; box: HTMLDetailsElement; body: HTMLElement; text: string; waiting: boolean} | null=null;
function paintThought(thought: NonNullable<typeof musing>) {
  if(!thought.box.open || thought.waiting) return;
  thought.waiting=true;
  requestAnimationFrame(()=>{thought.waiting=false;markdown(thought.body,thought.text.trim(),false,true);scroll();});
}
function muse(text: string) {
  if(thoughtStart===null) return;
  if(!musing) {
    if(!text.trim()) return;
    const box=el('details','thought'),title=el('summary','','Thinking'),body=el('div');
    box.append(title,body);
    const thought=musing={title,box,body,text:'',waiting:false};
    box.ontoggle=()=>paintThought(thought);
    add(box);
  }
  musing.text+=text;paintThought(musing);
}
function updateActivity(next?: string, thinking=false) {
  // A state refresh isn't a new activity. Preserve the current clock, but
  // never infer thinking from a busy task, model choice or replayed history.
  if(next===undefined) thinking=thoughtStart!==null;
  else activity=next;
  const state=stage==='failed'?'Unavailable':stage==='choose'?'Choose a harness':stage==='starting'?'Starting':stage==='stopping'?'Stopping':approval?'Review':isBusy()?'Running':outcome;
  if($('status').textContent!==state) {
    $('status').textContent=state;
    $('workspace').dataset.state=state==='Failed'||state==='Unavailable'?'error':'normal';
  }
  const tool=tools.describe();
  const title=stage==='starting'?'Opening workspace…':stage==='stopping'?'Stopping…':approval?'Waiting for approval':tool || activity;
  syncThought(thinking && isReady() && isBusy() && stage!=='stopping' && !approval && !tool);
  const label=$('activityLabel');
  if(label.textContent!==title) label.textContent=title;
  syncApproval();paintJump();scroll();
}
// Scrolled up, the status line is out of view, so the jump button says what's going on.
function paintJump() {
  const state=!isBusy() || approval?'':stage==='stopping'?'Stopping':thoughtStart!==null?'Thinking '+thoughtDuration():
    tools.describe()?'Working':activity==='Writing a reply…'?'Writing':'Working';
  const label=$('latest').querySelector('span')!;
  if(label.textContent!==state) label.textContent=state;
}
// Approvals sit above the composer, so the conversation stays readable.
let docked: Approval | null | undefined=null;
const draftState=()=>images.length+':'+notes.map(note=>`${note.id}\x1f${note.body}`).join('\x1e')+':'+draft.value;
// Text already in the editor when the question arrived isn't a reason to deny it.
const hasReason=()=>!!approval && !$('steer').hidden && draftState()!==approval.draft;
function decide(request: Approval, value: string) {
  if(request!==approval) return;
  // The agent is still blocked, so it reads the reason with the denial.
  if(value==='Deny' && hasReason() && !steer()) return;
  rpc('decision',{request:request.id,value});setRun(current!.session,'Running');approval=null;
  updateActivity(value==='Deny'?(request.action?'Denied':'Command denied'):request.action?'Working…':'Running command…');
}
function syncApproval() {
  const dock=$('approval');
  // A running tool's row, a streaming reply and the approval card already show
  // what's happening, so the status line is only read aloud.
  const shown=!!approval || stage!=='stopping' && (!!tools.describe() || !!preview && activity==='Writing a reply…');
  document.querySelector('.activity-line')!.classList.toggle('quiet',shown);
  if(docked!==approval) {
    docked=approval;dock.hidden=!approval;dock.replaceChildren();
    if(approval) approvalCard(dock,approval);
    scroll();
  }
  if(approval) $('deny').textContent=hasReason()?'Deny and send':'Deny';
}
function requestBody({body='',action}: Approval) {
  const command=tools.commandBox(body,!action);
  if(body.length<=150 && body.split('\n').length<=3) return [command];
  // Never cut a command short without saying so.
  command.classList.add('clipped');
  const full=action?'Show all':'Show full command';
  const more=button(full,()=>{
    const clipped=command.classList.toggle('clipped');
    more.textContent=clipped?full:'Show less';more.setAttribute('aria-expanded',String(!clipped));
  },'approval-more');
  more.setAttribute('aria-expanded','false');return [command,more];
}
function approvalCard(dock: HTMLElement, request: Approval) {
  const {title,action,grant='commands'}=request;
  request.draft=draftState();
  const question=action?'Allow this action?':'Run this command?';
  const heading=el('h2','',title || question),actions=el('div','approval-actions');
  heading.id='approvalTitle';
  if(title) dock.append(el('small','',question));
  dock.append(heading,...requestBody(request));
  const deny=button('Deny',()=>decide(request,'Deny'),'secondary');deny.id='deny';
  actions.append(deny,button('Allow once',()=>decide(request,'Allow once'),'primary'));
  dock.append(actions,button(`Allow all ${grant} for this task`,()=>decide(request,'Allow for task'),'approval-all'));
}
// Keep the keyboard open until the tap lands, or the buttons move under it.
$('approval').onmousedown=e=>{if(document.activeElement===draft && (e.target as Element).closest('button')) e.preventDefault();};
let opening: {model?: Model; level?: string | null}={}; // Stands in for the model's name until the thread reports it.
function sync() {
  const ready=isReady(),choosing=stage==='choose',harness=ownHarness();
  const model=selectedModel || opening.model,effortNow=selectedModel?level:opening.level;
  const modelName=choosing?'Choose harness':model?.name || model?.id || 'Model';
  const shownLevel=!choosing && effortNow && effortNow!=='off'?effortLabel(effortNow):'';
  try {
    $('model').replaceChildren(harness?harnessMark(harness):icon('layers'),el('span','',modelName),...(shownLevel?[el('em','',shownLevel)]:[]),icon('down'));
    $('model').setAttribute('aria-label',choosing?'Choose a harness and model':
      `${HARNESSES[harness] || 'Harness'}, model and reasoning: ${modelName}${shownLevel?', '+shownLevel:''}`);
    $('model').disabled=isBusy() || !(ready || choosing || stage==='failed');$('changes').disabled=$('github').disabled=$('artifacts').disabled=$('usage').disabled=!ready;
    const [modeName,modeIcon]=APPROVALS[approvals] || APPROVALS.edits;
    $('access').replaceChildren(icon(modeIcon));$('access').dataset.mode=approvals;
    $('access').setAttribute('aria-label','Approvals: '+modeName);
    $('access').disabled=!ready || !approvals;
    $('chatProvider').hidden=!needsProvider();
    $('welcome').hidden=!(ready || choosing || stage==='starting' && !threadStarted()) || !!log.childElementCount || isBusy();
    $('activity').hidden=!isBusy() && stage!=='starting';
    $('send').replaceChildren(icon(isBusy()?'stop':'up'));
    $('send').setAttribute('aria-label',isBusy()?'Stop':'Send');
  } finally {
    updateActivity();resize();
  }
}
// One editor and one set of actions throughout focus, IME and task changes.
// Do not reset textarea height on every keystroke: that scrolls long drafts.
let editing=false;
const hasMessage=()=>!!(draft.value.trim() || images.length || notes.length);
// The agent's guess at your next message. It is only ever inserted, never sent.
let followUp='';
const suggested=()=>!!followUp && isReady() && !isBusy() && !importing && !draft.value && !images.length && !notes.length;
function acceptFollowUp() {
  if(!suggested()) return;
  draft.value=followUp;followUp='';persistDraft();resize();
  draft.setSelectionRange?.(draft.value.length,draft.value.length);
}
function resize() {
  const filled=!!(draft.value || images.length || notes.length || importing);
  const choosing=stage==='choose';
  // Keep the harness button in view until one is chosen.
  const mode=editing?'editing':filled || choosing || sheet==='quick'?'filled':'compact';
  const composer=$('composer');
  if(composer.dataset.mode!==mode) {composer.dataset.mode=mode;scroll();}
  $('collapse').hidden=!editing;
  $('model').hidden=mode==='compact';
  $('ring').hidden=mode==='compact';
  const canSend=!importing && hasMessage();
  $('attachMenu').disabled=$('dictate').disabled=!isReady() || importing;
  $('attach').disabled=$('attachMenu').disabled || images.length>=imageLimit;
  $('ring').disabled=!isReady();
  $('send').hidden=!isBusy() && !canSend;
  $('send').disabled=!choosing && !isReady() && !canQueue() || stage==='stopping' || (!isBusy() && (!canSend || needsProvider()));
  $('steer').hidden=!isBusy() || !canSend || stage==='stopping' || needsProvider();
  $('access').hidden=mode==='compact' || !approvals || !$('steer').hidden; // Steer needs the room.
  $('dictate').hidden=!Device.dictate || !$('steer').hidden || (mode==='compact' && isBusy());
  const offered=suggested(),harness=ownHarness();
  composer.classList.toggle('suggested',offered);$('accept').hidden=!offered;
  draft.placeholder=offered?followUp:isBusy() || log.childElementCount || current?.title?'Follow up…':harness?`What should ${harness==='pi'?'Pi':HARNESSES[harness]} do?`:'What should we build?';
  paintPills();syncApproval();paintCache();
}
$('accept').onclick=acceptFollowUp;
draft.onfocus=()=>{editing=true;resize();updateSuggest()};
draft.onblur=()=>{editing=false;resize();hideSuggest()};
$('collapse').onclick=()=>draft.blur();
draft.oninput=()=>{resize();persistDraft();updateSuggest()};
// Keep the insertion point and IME when tapping inline actions. Keyboard
// navigation can still move focus to the buttons normally.
for(const id of ['send' as const,'steer','ring','access','attachMenu','model','dictate','collapse','accept']) $(id).onmousedown=e=>{
  if(document.activeElement===draft) e.preventDefault();
};
draft.onkeydown=e=>{
  if(suggestKey(e)) return;
  if(e.isComposing || e.keyCode===229) return;
  if(suggested() && !(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) && ['Tab','ArrowRight','Escape'].includes(e.key)) {
    e.preventDefault();
    if(e.key!=='Escape') return acceptFollowUp();
    followUp='';resize();return;
  }
  if(!(e.ctrlKey || e.metaKey)) return;
  if(e.key==='Enter') {
    e.preventDefault();
    if(!e.repeat && stage!=='stopping' && !importing && hasMessage()) $(isBusy()?'steer':'send').click();
  }
  if(e.key==='v' && !e.shiftKey) {e.preventDefault();pasteClipboard();}
};
scroller.onscroll=()=>{
  following=scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<65;
  $('latest').hidden=following || !log.childElementCount;
};
// Batch history and token bursts into one layout read per frame. Recheck
// following at paint time so a user scrolling up always wins.
function scroll() {
  if(!following || streamFrame || !log.childElementCount || stage==='starting' && !replay && !queued()) return;
  streamFrame=requestAnimationFrame(()=>{
    streamFrame=null;
    if(following) {scroller.scrollTop=scroller.scrollHeight;$('latest').hidden=true;}
  });
}
$('latest').onclick=()=>{following=true;$('latest').hidden=true;scroll()};
// Rotation, resizing a split-screen window and changing keyboard height are
// not dismissals. Only collapse on blur or an actual IME visibility change.
window.imeDismissed=()=>{
  if(terminalOpen()) terminal?.blur(); // So the next tap brings the keyboard back.
  else if(editorOpen()) {
    let at=document.activeElement;
    while(at?.shadowRoot?.activeElement) at=at.shadowRoot.activeElement; // The code editor types inside one.
    (at as HTMLElement | null)?.blur();
  }
  else if(filesOpen() || changesOpen()) $(filesOpen()?'filesQuery':'gitQuery').blur();
  else if(!sheet) (editing?draft:$('quickDraft')).blur();
};
// Follow the latest message through the composer transition, unless the user scrolled up.
if(window.ResizeObserver) new window.ResizeObserver(scroll).observe(scroller);
else window.addEventListener('resize',()=>{if(!$('chat').hidden) scroll()});
function add<T extends Node>(node: T): T{
  if(drawnApart) {drawnApart.append(node);return node;}
  $('welcome').hidden=true;log.append(node);scroll();return node;}
function copyButton(label: string, value: ()=>string) {
  const copy=button('',()=>{Device.copy(value());copied(copy);toast('Copied to clipboard')},'');
  copy.setAttribute('aria-label',label);copy.append(icon('copy'));return copy;
}
function block(title: string, value: unknown, allowPreview=false) {
  const text=typeof value==='function' ? value() : String(value ?? '');
  const box=el('div','block'),bar=el('div','line'),pre=el('pre','code');
  paintCode(pre,text,languageFromTitle(title));
  bar.append(el('small','',title),copyButton('Copy code',()=>codeText(pre)!));
  if(allowPreview && /^(html?|md|markdown)$/i.test(title)) bar.append(button('Preview',()=>previewSnippet(title,text),'preview-link'));
  box.append(bar,pre);return box;
}
function messageTime({timestamp,history}: Pick<ChatRow, 'timestamp' | 'history'>) {
  const time=el('time');
  const date=new Date(timestamp ?? (history?NaN:Date.now()));
  if(!Number.isFinite(date.getTime())) {time.hidden=true;return time;}
  time.dateTime=date.toISOString();
  const clock=date.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
  const remaining=date.getTime()+60000-Date.now();
  if(!history && remaining>0 && remaining<=60000) {
    time.textContent='Just now';setTimeout(()=>time.textContent=clock,remaining);
  } else time.textContent=clock;
  return time;
}
function answer() {
  // Without its text, how long it thought is all there is to show.
  if(thoughtStart!==null && !musing && !drawnApart) add(el('div','thought-line','Thought '+thoughtDuration()));
  const node: AnswerNode=el('div','answer');node.append(el('div'));return add(node);
}
// Markdown is rendered from tokens; model text never becomes application HTML.
// A reply is formatted as it arrives, at most once a frame.
function stream(answerNode: AnswerNode, text: string) {
  const waiting=answerNode.written!=null;
  answerNode.text=(answerNode.text || '')+text;answerNode.written=answerNode.text;
  if(!waiting) requestAnimationFrame(()=>{
    // The whole reply may have been drawn meanwhile.
    if(answerNode.written==null) return;
    markdown(answerNode.firstElementChild as HTMLElement,answerNode.written,false,true);answerNode.written=null;scroll();
  });
}
function renderAnswer(answerNode: AnswerNode, event: ChatRow) {
  answerNode.written=null;
  const author=el('div','author');
  markdown(answerNode.firstElementChild as HTMLElement,event.body,true);
  author.append(copyButton('Copy reply',()=>event.body!),messageTime(event));
  answerNode.append(author);
}
function clearPending() {pendingText='';pendingImages=[];store('pending:'+current!.session,'');}
function recover(text?: string, photos: PromptImage[]=[]) {
  if(!text && !photos.length) return;
  draft.value=[text,draft.value].filter(Boolean).join('\n');persistDraft();setImages([...photos,...images]);
}
// A new thread takes its first message before its agent is ready, and sends it then.
// `node` stands in for the message until the agent repeats it.
let outgoing: {step: 'queued'; session: string; payload: Payload; node: HTMLElement} | {step: 'sent'; node: HTMLElement} | null=null;
const queued=()=>outgoing?.step==='queued'?outgoing:null;
function dropStandIn() {if(outgoing?.step==='sent') {outgoing.node.remove();outgoing=null;}}
const canQueue=()=>stage==='starting' && !threadStarted() && !queued() && !pendingText;
function queue(payload: Payload) {
  const {session}=current!;
  pendingText=payload.message;pendingImages=payload.images || [];store('pending:'+session,pendingText);following=true;
  outgoing={step:'queued',session,payload,node:add(userMessage({body:payload.message,images:payload.images}))};
  sync();
}
// The thread didn't open, or was left first. Nothing was sent, so it is a draft again.
function unqueue() {
  const waiting=queued();
  if(!waiting) return;
  outgoing=null;
  if(current?.session!==waiting.session) return;
  waiting.node.remove();clearPending();recover(waiting.payload.message,waiting.payload.images);
  if(!recent.some(t=>t.session===waiting.session)) saveThread(); // Listed, so the draft can be found.
}
function submit(payload: Payload) {
  dropTurn();
  const thread=current!;
  pendingText=payload.message;pendingImages=payload.images || [];store('pending:'+thread.session,pendingText);following=true;
  stage='running';outcome='Ready';activity='Sending task…';reactivate(thread.session);setRun(thread.session,'Running');saveThread(pendingText || 'Image');
  $('projectTitle').textContent=thread.title!;sync();rpc('prompt',payload);
}
function takeDraft(): Payload | undefined {
  const typed=draft.value.trim(),message=withNotes(typed);
  if(importing || !isReady() && !canQueue() || !hasMessage() || needsProvider()) return;
  if(message.length>64000) return void toast('Message would exceed 64,000 characters.','blocked');
  if(images.length>imageLimit) return void toast('Remove images to send up to three at once.','blocked');
  if(images.length && selectedModel?.vision===false) return void toast('Choose a model that supports images.','blocked');
  const payload={message,...(images.length?{images}:{}),...messageExtras(typed)};
  // A submitted draft is finished: release focus/IME and return to the bottom bar.
  // Only collapse after validation so rejected drafts remain editable.
  draft.value='';editing=false;draft.blur();persistDraft();images=[];setNotes([]);return payload;
}
$('send').onclick=()=>{
  if(!isBusy() && runCommand()) return;
  if(stage==='choose') return showPicker(); // The draft stays in the editor.
  if(isBusy()){stage='stopping';approval=null;setRun(current!.session,'Stopping');rpc('abort');sync();return;}
  const payload=takeDraft();if(!payload) return;
  if(!localStorage.getItem('askedAlerts')) {Device.notifications();store('askedAlerts','1');}
  if(stage==='starting') queue(payload);else submit(payload);
};
function steer() {
  if(!isBusy() || stage==='stopping' || runCommand()) return;
  const payload=takeDraft();if(!payload) return;
  reactivate(current!.session);saveRecent();steering.set(rpc('steer',payload),payload);
  return true;
}
$('steer').onclick=steer;
function problem(e: BridgeEvent) {
  const error=e.error!;
  if(e.command==='subagent') {toast(error,'failed');return;}
  if(e.command==='browse'){if(sheet==='folders' && (!e.id || e.id===folderRequest)){showFolders(null);panel.append(el('p','error',error));}return;}
  if(['open','get_messages','get_state'].includes(e.command!)){failed(error);return;}
  if(e.command==='artifact' && (markdownImageResult(e) || thumbnailResult(e))) return;
  if(e.command==='artifacts') return filesListed(e);
  if(e.command==='changes') return changesListed(e);
  if(e.command==='artifact') return reviewResult(e);
  if(e.command==='file') return fileResult(e);
  if(e.command==='save_file') return saveResult(e);
  if(e.command==='undo_turn') return turnResult(e);
  if(e.command==='turn_file') return void reviewFile(e);
  if(e.command==='context') return contextResult(e);
  if(e.command==='info') return infoResult(e);
  if(e.command==='set_approvals') refreshInfo();
  if(e.command==='commands') return offersResult(e);
  if(e.command==='files') return filesResult(e);
  if(e.command?.startsWith('cursor_')) {
    refreshCursorViews();
    if(e.error) toast(e.error,'failed');
    return;
  }
  if(e.command==='get_available_models') return liveModels({error:e.error});
  if(e.command==='get_available_thinking_levels') {levels=[];refreshPicker();return;}
  if(e.command==='set_thinking_level') {
    if(e.id!==quietLevel) toast(error,'failed');
    rpc('get_state');return;
  }
  if(e.command==='set_model') {wantedLevel=null;switching=false;if(pickerOpen()) rpc('get_available_thinking_levels');}
  if(e.command==='steer') {
    const payload=steering.get(e.id!);steering.delete(e.id!);
    if(payload) recover(payload.message,payload.images);
  }
  if(e.command==='prompt') {
    dropStandIn();
    endTurn();setRun(current!.session,null,'Failed');outcome='Failed';recover(pendingText,pendingImages);clearPending();sync();
  }
  add(el('div','error',error));
}
// Only lifecycle events cross views. Never render another thread's command,
// message, or tool output in this transcript, even during a rapid switch.
function background(e: BridgeEvent) {
  const session=e.session!;
  if(e.kind==='ready' && e.busy) setRun(session,'Running');
  if(e.kind==='approval') {
    requests.set(session,e);setRun(session,'Review');threadToast(session,'Needs your approval','blocked','Review');
  }
  if(e.kind==='idle' || e.kind==='closed' || (e.kind==='error' && e.command==='prompt')) {
    setRun(session,null,e.aborted?null:e.failed || e.error?'Failed':'Finished');
    if(e.kind==='idle') store('pending:'+session,'');
    if(e.aborted) threadToast(session,'Stopped');else if(e.failed || e.error) threadToast(session,'Failed','failed');else threadToast(session,'Finished');
  }
  if(e.kind==='error' && e.command==='decision') threadToast(session,e.error!,'failed');
  if(e.kind==='steered') steering.delete(e.id!);
  if(e.kind==='error' && e.command==='steer') {
    const payload=steering.get(e.id!);steering.delete(e.id!);
    const key='draft:'+session;
    if(payload?.message) store(key,[payload.message,localStorage.getItem(key)].filter(Boolean).join('\n'));
    threadToast(session,'Direction not queued','failed');
  }
}
window.receive=e=>{
  if(standalone() && e.kind==='provider') return loginEvent(e);
  if(e.kind==='subagent') {
    const t=e.thread!;
    rememberAgents([t]);
    if(e.busy && !runs.has(t.session)) setRun(t.session,'Running');
    if(e.busy) threadToast(t.session,`${HARNESSES[agentHarness(t)]} subagent started`);
    return;
  }
  if(e.kind==='answered') return answeredElsewhere(e);
  if(e.kind==='copy' || e.kind==='error' && e.command==='copy') return copyResult(e);
  if(e.kind==='commit' || e.kind==='error' && e.command==='commit') return commitResult(e);
  if(e.kind==='update' || e.kind==='error' && e.command==='update') return updateResult(e);
  if(e.kind==='app_update') return installStep(e);
  if(e.kind==='routines') return routinesChanged();
  if(e.kind==='custom_widgets') return refreshSettings('widgets');
  if(e.kind==='render' || e.kind==='error' && e.command==='render') return visualResult(e);
  if(e.kind==='picture') return visualResult(e);
  if(e.kind==='project_icon' || e.kind==='error' && e.command==='project_icon') return projectIconResult(e);
  if(e.kind==='attachment' && e.epoch===TERMINAL_PASTE) return pasteTerminal(e);
  if(e.kind==='attachment' && e.epoch!<0) return inboxDictation(e);
  if(e.kind==='dictation') return dictationEvent(e);
  if(e.kind==='speech_model') return speechModelEvent(e);
  if((standalone() || termuxRuntime()) && (e.kind==='createProject' || (e.kind==='error' && e.command==='createProject'))) return projectResult(e);
  if(isCursorDelivery(e)) {deliverCursorEvent(e);return;}
  if(e.kind==='agy_auth' || e.kind==='error' && e.command==='agy_auth') return agyResult(e);
  if(e.kind==='codex_auth' || e.kind==='error' && e.command==='codex_auth') return codexResult(e);
  if(e.kind==='claude_setup' || e.kind==='error' && e.command==='claude_setup') return claudeResult(e);
  if(/^github/.test(e.kind) || e.kind==='error' && /^github/.test(e.command!)) return githubResult(e);
  if(e.kind==='usage' || e.kind==='error' && e.command==='usage') return usageResult(e);
  if(e.kind==='limits' || e.kind==='error' && e.command==='limits') return limitsResult(e);
  if(e.kind==='terminal' || e.kind==='terminal_exit' || e.kind==='error' && e.command?.startsWith('terminal_')) return terminalEvent(e);
  if(e.kind==='termux_access') return rollAccess(e);
  if(e.kind==='termux_setup') return rollSetup(e);
  if(e.kind==='harness_progress') return harnessProgress(e);
  if(e.kind==='harness_status') return setAgent(e.harness!,e.state!);
  if(e.kind==='error' && e.command?.startsWith('cursor_')) {problem(e);return;}
  // Model lists belong to the harness, not to the thread that asked.
  if(e.kind==='harness_models' || e.kind==='error' && e.command==='harness_models') return catalogResult(e as BridgeEvent & {harness: string});
  if(e.session && e.session!==current?.session) return background(e);
  if(e.epoch!=null && e.epoch!==epoch) return;
  if(e.kind==='rows') {for(const row of e.events!) window.receive(row);return;}
  if(e.kind==='older' || e.kind==='error' && e.command==='older') return olderResult(e);
  if(e.kind==='outputs' || e.kind==='error' && e.command==='outputs') {
    const use=outputAsks.get(e.id!);outputAsks.delete(e.id!);use?.(e.bodies || []);return;
  }
  if(replay && stage==='starting' && REPLAYED.includes(e.kind)) {replay.push(e);return;}
  noteRow(e);
  switch(e.kind) {
    case 'connecting':connecting();break;
    case 'offline':
      unqueue();replay=null;copyAsks.clear();turnAsks.clear();
      // Keep unsent photos in memory for the same thread across a key change.
      if(standalone() && current && images.length) reconnectImages={session:current.session,images};
      clearTimeout(startupTimer);stage='offline';runs.clear();requests.clear();syncThought();leaveDictation();persistDraft();dropEditor();current=null;notes=[];close();dropTerminal();page('setup');
      log.replaceChildren();draft.value='';tools.reset();steering.clear();importing=false;pendingImages=[];setImages([]);
      $('setup').classList.remove('reconnecting');
      creating=null;codexLogin=agyLogin=null;iconsAsked.clear();projectAsks.clear();
      cursorAuthSnapshot=null;cursorAuthFlowId=null;cursorAuthUrl=lastAutoOpenedCursorUrl='';
      if(standalone()) {
        // A key change restarts the runtime natively; don't start a second connection.
        if(!e.error) {connecting();break;}
        $('setupTitle').textContent=e.retrying?'Restarting Sonic':'Couldn’t start Sonic';
        $('setupNote').textContent=e.retrying?`Trying again in ${e.retrying} seconds.`:'Check the details below, then try again.';
        $('settings').hidden=false;
      } else if(embedded) applyRuntimeUI();
      $('connect').disabled=false;
      $('connect').querySelector('span')!.textContent=e.retrying?'Try now':standalone()?'Try again':'Connect to Termux';
      $('report').hidden=!e.error;
      $('problem').textContent=e.error!+(e.retrying && !standalone()?` Trying again in ${e.retrying} seconds.`:'');$('problem').hidden=!e.error;
      if(e.error) $('problem').scrollIntoView({block:'nearest'});
      dropGithub();claudeWork=null; // Installs ran in the bridge that just stopped.
      for(const id of Object.keys(harnessWork)) delete harnessWork[id];
      rollLink(e);break;
    case 'connected': {
      home=e.home!;stage='connected';store('configured','1');
      if(e.cursor) applyCursorSnapshot(e.cursor);
      if(!suggestionsOn()) rpc('suggestions',{on:false});
      catalog={}; // Providers may have changed with the runtime.
      sendAgentsOff();checkAgents();
      if(standalone()) {
        provider=Device.provider();
        if(loginComplete) {
          loginComplete=false;
          toast(provider?'Active provider: '+provider:'Signed out');
        }
        $('providerIntro').hidden=!!provider;
      }
      runs.clear();requests.clear();
      rememberAgents(e.subagents || []);
      for(const [session,result] of Object.entries(e.results || {})) setRun(session,null,result);
      for(const [session,waiting] of Object.entries(e.runs || {})) setRun(session,waiting?'Review':'Running');
      syncRoutines();
      const saved=JSON.parse(localStorage.getItem('active') || 'null');
      // A thread still waiting for its harness never reached the bridge, so the
      // live thread is an earlier one. Return to the choice.
      const waiting=saved && !saved.harness && !saved.title && saved.session!==e.live?.session;
      const last=waiting?saved:e.live || saved;
      const target=last && (recent.find(t=>t.session===last.session) || {cwd:last.cwd,session:last.session,harness:last.harness});
      if(e.live?.epoch) epoch=e.live.epoch;
      if(followWidget()) {} // A tap says where to go.
      else if(target && !localStorage.getItem('inboxOpen')) {
        openThread(target,!!e.live && !waiting);
        if(reconnectImages && reconnectImages.session===target.session) setImages(reconnectImages.images);
      } else {
        projects();
        // Most likely the next to open.
        if(recent.length) rpc('preload',{harness:recent[0].harness || 'pi'});
      }
      reconnectImages=null;rollLink(e);
      if(globalThis.Device?.widgetsShowUsage) setTimeout(refreshWidgets,5000); // Once the thread has opened.
      if(globalThis.Device?.openUrl) setTimeout(checkUpdate,10000);
      break;
    }
    case 'folders':showFolders(e as unknown as FolderList);break;
    case 'artifacts':filesListed(e);break;
    case 'changes':changesListed(e);break;
    case 'artifact':
      if(!markdownImageResult(e) && !thumbnailResult(e)) reviewResult(e);break;
    case 'file':fileResult(e);break;
    case 'save_file':saveResult(e);break;
    case 'context':contextResult(e);break;
    case 'info':infoResult(e);break;
    case 'cache':cacheResult(e);break;
    case 'commands':offersResult(e);break;
    case 'files':filesResult(e);break;
    case 'closed':setRun(current!.session,null,'Failed');failed(e.error!);break;
    case 'error':problem(e);break;
    case 'state':
      if(e.lineage) rememberAgents([e.lineage.self,...e.lineage.children].filter(Boolean) as Thread[]);
      if(e.harness) current!.harness=e.harness;
      if(current!.parent && e.model) current!.model={id:e.model.id,name:e.model.name};
      {
        const moved=selectedModel?.id!==e.model?.id || selectedModel?.provider!==e.model?.provider;
        selectedModel=e.model;level=e.level;opening={};
        if(moved) switching=false;
        if(e.model) {
          keepThread({model:{provider:e.model.provider,id:e.model.id,name:e.model.name},level:e.level});
          if(moved) levels=levels || kept(levelsKey(e.model));
        }
        approvals=APPROVALS[e.approvals!]?e.approvals!:'';sync();refreshInfo();
        if(moved) {refreshPicker();if(isReady()) requestRing();}else effort?.sync();
        applyWantedLevel();
      }
      break;
    case 'changed':rpc('get_state');if(!levels && pickerOpen()) rpc('get_available_thinking_levels');break;
    case 'models':liveModels({models:e.models});break;
    case 'levels': {
      const same=levels && levels.join()===e.levels!.join();
      levels=e.levels;
      // Mid-switch, these could belong to either model.
      if(selectedModel && !switching) keep(levelsKey(selectedModel),levels);
      if(!same) refreshPicker();break;
    }
    case 'history':
      chatRows=[];firstAsked='';syncThought();activity='';setTokens(e.tokens || 0);
      if(e.partial) add(el('p','notice','Showing recent messages only.'));break;
    case 'ready': {
      const reading=!!replay && !following,first=queued();
      if(replay) showReplay();
      clearTimeout(startupTimer);stage=!e.busy?'idle':e.stopping?'stopping':'running';picked.delete(current!.session);
      if(isBusy()) followUp='';
      setRun(current!.session,stage==='stopping'?'Stopping':isBusy()?'Running':null);
      if(!isBusy()) {
        tools.reset();
        if(!first && pendingText && e.asked!==pendingText && !Array.from(log.querySelectorAll('.user')).some(user=>user.textContent===pendingText)) {
          recover(pendingText);toast('Unfinished message restored to drafts.');
        }
        if(!first) clearPending();
        keepChat();
      }
      if(!reading) following=true;
      if(e.older) {firstAsked=e.first || '';offerOlder(e.older);}
      sync();scroll();applyWantedLevel();
      if(first && (isBusy() || first.payload.images && selectedModel?.vision===false)) {
        unqueue();sync();
        if(!isBusy()) toast('Choose a model that supports images.','blocked');
      } else if(first) {
        outgoing={step:'sent',node:first.node};submit(first.payload);refreshThreadViews();
      }
      requestRing();threadReady();break;
    }
    case 'approval':
      if(stage==='stopping') {rpc('decision',{request:e.id,value:'Deny'});break;}
      approval=e;requests.set(current!.session,e);setRun(current!.session,'Review');updateActivity();
      if(editorOpen()) toast('Needs your approval','blocked',['Review',()=>leaving(()=>{dropEditor();returnToPage({...editorFrom!,chat:true});})]);
      else if(filesOpen() || changesOpen()) toast('Needs your approval','blocked',['Review',()=>{close();returnToPage({chat:true,repo:false,top:scroller.scrollTop});}]);break;
    case 'turn':showTurn(e as unknown as TurnChange);break;
    case 'undo_turn':turnResult(e);break;
    case 'turn_file':reviewFile(e);break;
    case 'steered':steering.delete(e.id!);toast(e.queued?'Direction queued for the next turn.':'Direction received.');break;
    case 'activity':updateActivity(e.body,e.thinking ?? e.body==='Thinking…');break;
    case 'thought':muse(e.body!);break;
    case 'attachment':attachmentResult(e);break;
    case 'user':followUp='';dropTurn();dropStandIn();add(userMessage(e));updateActivity('Waiting for the model…');resize();break;
    case 'suggestion':followUp=e.body!;resize();break;
    case 'delta':
      if(!preview || thoughtStart!==null) {
        if(!preview) preview=answer();
        updateActivity('Writing a reply…');
      }
      stream(preview!,e.body!);break;
    case 'answer':
      if(!e.history) {
        if(e.tokens) setTokens(threadTokens+e.tokens);
        outcome=e.error?'Failed':'Done';
      }
      if(e.body) renderAnswer(preview || answer(),e);
      else if(preview) preview.remove();
      if(!e.history) {updateActivity('Working…');requestRingMidRun();}
      preview=null;if(e.error) add(el('div','error',e.error));scroll();break;
    case 'notice':add(el('div','notice',e.body));updateActivity('Working…');break;
    case 'tool':tools.start(e);updateActivity();scroll();break;
    case 'output':tools.output(e);break;
    case 'result':tools.finish(e);updateActivity('Reviewing results…');scroll();break;
    case 'idle':
      endTurn();
      setRun(current!.session,null,e.aborted?null:e.failed || outcome==='Failed'?'Failed':$('chat').hidden?'Finished':null);
      preview=approval=null;tools.reset();clearPending();
      if(!replay) keepChat();
      requestRing();refreshWidgets();
      if(sheet==='context') requestContext();
      refreshEditor();refreshFiles();refreshChanges();
      if(e.aborted) {outcome='Stopped';add(el('p','notice','Stopped.'));}
      sync();scroll();
      if(agentOff(ownHarness())) turnedOff(); // It was only finishing its task.
      break;
  }
};
$('setup').hidden=false;
setupRolling();
// New installs start here, and an unfinished first run picks up where it was.
if(canOnboard() && (localStorage.getItem('onboarding')==='1' || standalone() && localStorage.getItem('configured')==null && !recent.length))
  startRolling(standalone()?'hello':rollNext());
try { setupInbox();setupRoutines(); }
catch(err) {
  $('problem').textContent=(err as Error | undefined)?.message || String(err);
  $('problem').hidden=false;
}
function startBridge() {
  if(standalone()) $('connect').click();
  else if(localStorage.getItem('configured')) {
    $('setup').classList.add('reconnecting');$('connect').click();
  }
}
if(typeof requestAnimationFrame==='function') requestAnimationFrame(()=>startBridge());
else setTimeout(startBridge,0);

'use strict';
function $(id) { return document.getElementById(id); }
const embedded=globalThis.Device?.embedded?.()===true;
const runtimeMode=()=>embedded?(Device.runtime?.()||'bundled'):'termux';
const standalone=()=>embedded && runtimeMode()!=='termux';
const termuxRuntime=()=>!standalone();
const accessNote='Shell commands and file edits have the same access as Sonic. Only work with code you trust.';
const storageNote='Projects are private to Sonic and removed when you uninstall the app.';
let provider='';
const needsProvider=()=>standalone() && !provider;
const el = (tag,cls='',text='') => {
  const node = document.createElement(tag);
  if (cls) node.className=cls;
  node.textContent=text;
  return node;
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  const use = document.createElementNS(svg.namespaceURI,'use');
  svg.setAttribute('aria-hidden','true');
  use.setAttribute('href','#'+name);svg.append(use);return svg;
}
function button(text, action, cls='secondary') {
  const b=el('button',cls,text);b.onclick=action;return b;
}
function row(image,title,note,action,selected=false) {
  const item=button('',action,'row'+(selected?' selected':''));
  const label=el('span','',title);
  if (note) label.append(typeof note==='string'?el('small','',note):note);
  item.append(typeof image==='string'?icon(image):image,label);
  if (selected) {item.append(icon('check'));item.setAttribute('aria-current','true');}
  return item;
}
const panel=$('content'), log=$('messages'), draft=$('draft'), scroller=$('transcript');
const veil=$('veil'), drawer=$('sheet'), grip=$('grip'), shade=$('shade');
const ideas=[['plus','Implement a feature','Implement the following feature: '],['edit','Fix a bug','Find and fix the cause of this issue: '],['check','Run project checks','Find the project’s test commands and run the checks. Report any failures.']];
let recent=JSON.parse(localStorage.getItem('threads') || '[]');
const runs=new Map(); // Session -> status, independent of the displayed transcript.
let home='', current=null, epoch=0, seq=0, phase='offline', sheet='', busy=false, selectedModel, level, models, levels;
let cursorAuthSnapshot=null, cursorAuthUrl='', cursorAuthFlowId=null, lastAutoOpenedCursorUrl='';
let opencodeSnapshot=null;
const HARNESSES={pi:'Pi Durable',cursor:'Cursor SDK',opencode:'OpenCode'};
let preview, following=true, toastTimer, startupTimer, pendingText='', streamFrame, approval, activity='', stopping=false;
let thoughtStart=null, thoughtTimer;
const tools=operationLog(log,add,previewFile), steering=new Map();
let pendingImages=[], reconnectImages, threadTokens=0, outcome='Ready';
setupAttachments();
function store(key,value) {
  try {localStorage.setItem(key,value);} catch {toast('Local storage is full. Changes may not persist.');}
}
// Android handles uiMode changes without recreating this WebView or losing drafts.
const systemTheme=matchMedia('(prefers-color-scheme: dark)');
let appearance=globalThis.Device?.appearance?.() || localStorage.getItem('appearance') || 'system';
window.systemThemeChanged=()=>{
  const dark=globalThis.Device?.systemDark?.() ?? systemTheme.matches;
  document.documentElement.dataset.theme=appearance==='system'?(dark?'dark':'light'):appearance;
  if(typeof clearHarnessIcons==='function') clearHarnessIcons();
  if(sheet==='models' && models && levels) showModels();
};
systemTheme.addEventListener?.('change',window.systemThemeChanged);
window.systemThemeChanged();
function appearanceOptions() {
  const wrap=el('div','line levels appearance');
  wrap.setAttribute('role','group');wrap.setAttribute('aria-label','Appearance');
  for(const label of ['System','Light','Dark']) {
    const mode=label.toLowerCase();
    const option=button(label,()=>{
      appearance=mode;
      if(globalThis.Device?.setAppearance) Device.setAppearance(mode);else store('appearance',mode);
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
const pathLabel=p=>p===home?rootLabel:p.startsWith(home+'/')?rootLabel+p.slice(home.length):p;
const base=p=>p===home?(standalone()?'Projects':'Home'):p.split('/').pop() || '/';
function rpc(type, props={}) {
  const id=String(++seq);
  Device.send(JSON.stringify({type,epoch,id,session:current?.session,...props}));return id;
}
function page(id) {
  for(const item of ['setup','projects','chat']) $(item).hidden=item!==id;
  if(id!=='setup') store('inboxOpen',id==='projects'?'1':'');
}
function toast(text) {
  clearTimeout(toastTimer);
  $('toast').textContent=text;$('toast').classList.add('show');
  toastTimer=setTimeout(()=>$('toast').classList.remove('show'),3000);
}
let trigger, drag, spring;
function backSheet() {
  if(sheet==='artifact' && reviewBack) reviewBack(); else close();
}
function modal(id,title) {
  if(sheet==='provider' && id!=='provider') endLogin();
  if(!sheet) trigger=document.activeElement;
  resetDrag();
  sheet=id;veil.dataset.view=id;$('sheetTitle').textContent=title;
  $('workspaceSettings').hidden=id!=='threads';
  $('sheetExtra').hidden=id!=='models';$('threadActions').hidden=id!=='options';
  panel.replaceChildren();panel.scrollTop=0;
  veil.inert=false;veil.setAttribute('aria-hidden','false');veil.classList.add('open');
  $('close').focus({preventScroll:true});
  for(const page of document.querySelectorAll('body > section')) page.inert=true;
}
function close() {
  if(!sheet) return;
  if(sheet==='provider') endLogin();
  sheet='';$('sheetExtra').hidden=true;resetDrag();veil.classList.remove('open');veil.inert=true;
  for(const page of document.querySelectorAll('body > section')) page.inert=false;
  trigger?.focus({preventScroll:true});trigger=null;
  veil.setAttribute('aria-hidden','true');
}
veil.addEventListener('transitionend',e=>{
  if(e.target===veil && !sheet) panel.replaceChildren();
});
$('close').onclick=close;
shade.onclick=close;
document.addEventListener('pointerdown',()=>document.documentElement.classList.remove('keyboard'),true);
document.addEventListener('keydown',e=>{
  if(e.target!==draft) document.documentElement.classList.add('keyboard');
  if(!sheet) return;
  if(e.key==='Escape') {e.preventDefault();backSheet();}
  if(e.key==='Tab') {
    const items=drawer.querySelectorAll('button:enabled,input:enabled,summary');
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
  if(!sheet || drag || e.button!==0 || !e.isPrimary || e.target.closest('button') || matchMedia('(min-width: 740px)').matches) return;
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
  function settle(now) {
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
  if(editing){draft.blur();return true;}
  if(!$('chat').hidden){projects();return true;}
  return false;
};
const setupCommand=`mkdir -p ~/.termux && (grep -Eq '^allow-external-apps[[:space:]]*=[[:space:]]*true' ~/.termux/termux.properties 2>/dev/null || printf '\\nallow-external-apps = true\\n' >> ~/.termux/termux.properties) && termux-reload-settings`;
$('install').onclick=()=>{
  modal('install','Install Pi');
  panel.append(el('p','','Install Termux from F-Droid or GitHub. Run these commands in Termux, then type /login in Pi.'),
    block('Termux','pkg install nodejs git\nnpm i -g --ignore-scripts @earendil-works/pi-coding-agent\npi'),
    button('Open Termux',()=>Device.termux(),'primary'));
};
function copied(control,label) {
  clearTimeout(control.resetTimer);
  const image=control.querySelector('use');
  image.setAttribute('href','#check');control.classList.add('copied');
  if(label) control.querySelector('span').textContent='Copied';
  control.resetTimer=setTimeout(()=>{
    control.classList.remove('copied');image.setAttribute('href','#copy');
    if(label) control.querySelector('span').textContent=label;
  },2200);
}
$('copySetup').onclick=()=>{
  Device.copy(setupCommand);copied($('copySetup'),'Copy setup');toast('Paste and run the command in Termux.');
};
$('settings').onclick=()=>Device.settings();$('termux').onclick=()=>Device.termux();
function connecting() {
  $('connect').disabled=true;$('problem').hidden=true;
  if(standalone()) {
    $('connect').querySelector('span').textContent='Starting Sonic…';
    $('settings').hidden=true;
    $('setupTitle').textContent='Getting ready';
    $('setupNote').textContent=localStorage.getItem('configured')?'Opening your projects…':'Setting up the tools included with Sonic. This may take a moment the first time.';
  } else $('connect').querySelector('span').textContent='Connecting…';
}
$('connect').onclick=()=>{connecting();Device.connect();};
function manageProvider() {
  if(!standalone()) return;
  if(busy || runs.size) return toast('Wait for all tasks to finish before changing providers.');
  if(creating) return toast('Wait for project creation to finish first.');
  persistDraft();startLogin();
}
function runtimeOptions() {
  const wrap=el('div','line levels');
  wrap.setAttribute('role','group');wrap.setAttribute('aria-label','Runtime');
  const mode=runtimeMode();
  for(const [value,label] of [['bundled','Bundled tools'],['termux','Termux']]) {
    const option=button(label,()=>chooseRuntime(value),value===mode?'selected':'');
    option.setAttribute('aria-pressed',String(value===mode));wrap.append(option);
  }
  return wrap;
}
function chooseRuntime(next) {
  if(next===runtimeMode()) return;
  if(busy || runs.size) return toast('Wait for all tasks to finish before changing runtime.');
  if(creating) return toast('Wait for project creation to finish first.');
  Device.setRuntime(next);provider='';disconnect();applyRuntimeUI();
  toast(next==='termux'?'Switched to Termux. Finish setup, then connect.':'Switched to bundled tools.');
  if(next==='bundled') $('connect').click();
}
function applyRuntimeUI() {
  if(!embedded) return;
  const stand=standalone();
  document.title=$('setup').querySelector('header b').textContent='Sonic';
  $('setup').classList.toggle('standalone',stand);
  for(const id of ['steps','copySetup','termux']) {const node=$(id);if(node) node.hidden=stand;}
  $('install').hidden=stand;
  $('settings').textContent=stand?'Manage providers':'Appearance';
  $('settings').onclick=stand?manageProvider:()=>{modal('appearance','Appearance');panel.append(appearanceOptions());};
  $('settings').hidden=false;
  const settingsLabel=stand?'Sonic settings and providers':'Sonic settings and runtime';
  for(const id of ['disconnect','workspaceSettings']) $(id).setAttribute('aria-label',settingsLabel);
  $('disconnect').classList.toggle('settings-link',stand);
  if(stand && !$('disconnect').querySelector('span')) $('disconnect').append(el('span','','Settings'));
  else if(!stand) $('disconnect').querySelector('span')?.remove();
  $('addProvider').onclick=$('chatProvider').onclick=manageProvider;
  $('providerIntro').hidden=termuxRuntime() || !!provider;
  $('chatProvider').hidden=termuxRuntime() || !!provider;
  $('welcomeNote').textContent=stand?accessNote:'Pi can edit files directly. You’ll review commands before they run in Termux.';
  if($('exportZip')) $('exportZip').hidden=termuxRuntime();
  if(!stand) {
    $('setupTitle').textContent='Code from your phone';
    $('setupNote').textContent='Connect Pi to your local projects in Termux using your existing Pi login.';
    $('connect').querySelector('span').textContent='Connect to Termux';
  }
}
if(embedded) {
  const archive=row('folder','Export project ZIP','',()=>{
    if(runs.size) return toast('Wait for active tasks to finish before exporting.');
    const cwd=current.cwd;
    modal('export','Export '+base(cwd));
    panel.append(el('p','','Includes hidden files such as .env that may contain secrets. Save to a trusted location.'),
      el('p','','Excludes Git history, node_modules and symbolic links. Up to 128 MiB and 10,000 entries.'),
      button('Choose where to save',()=>{close();Device.exportZip(cwd);},'primary'));
  });
  archive.id='exportZip';$('threadActions').append(archive);
  applyRuntimeUI();
}
function disconnect(){store('active','');store('configured','');Device.disconnect();close();}
function harnessDefault() {
  return localStorage.getItem('defaultHarness') || 'pi';
}
function harnessRow(id) {
  const selected=(current?.harness || harnessDefault())===id;
  const hint=id==='cursor'?'Uses Cursor agent.':id==='opencode'?'Uses OpenCode CLI + SDK.':'';
  return row('layers',HARNESSES[id],hint,()=>{
    if(busy) {toast('Wait for the thread to finish before changing harness.');return;}
    if(current) {current.harness=id;saveThread(current.title || '');}
    else store('defaultHarness',id);
    close();toast(`${HARNESSES[id]} ${current?'for this thread':'for new threads'}.`);
  },selected);
}
function cursorAgentOn() {
  return harnessDefault()==='cursor';
}
function opencodeAgentOn() {
  return harnessDefault()==='opencode';
}
function setCursorAgent(on,{quiet=false}={}) {
  if(busy) {toast('Wait for the thread to finish before changing the agent.');return;}
  if(on && opencodeAgentOn()) setOpencodeAgent(false,{quiet:true});
  store('defaultHarness',on?'cursor':'pi');
  if(on) rpc('cursor_ensure_sdk');
  else if(!quiet) toast('Pi is the default agent for new threads.');
  connectionOptions();
}
function setOpencodeAgent(on,{quiet=false}={}) {
  if(busy) {toast('Wait for the thread to finish before changing the agent.');return;}
  if(on && cursorAgentOn()) setCursorAgent(false,{quiet:true});
  store('defaultHarness',on?'opencode':'pi');
  if(on) rpc('opencode_ensure_sdk');
  else if(!quiet) toast('Pi is the default agent for new threads.');
  connectionOptions();
}
function opencodeAgentRow() {
  const on=opencodeAgentOn();
  const snap=opencodeSnapshot;
  let hint=on?'New threads use OpenCode. Sonic downloads the SDK and CLI when you turn this on.':'Off — new threads use Pi Durable.';
  if(on && snap && !snap.ready) hint=snap.sdkReady===false || snap.cliReady===false?'Installing OpenCode…':'Preparing OpenCode…';
  return row('layers','OpenCode agent',hint,()=>setOpencodeAgent(!on),on);
}
function cursorAgentRow() {
  const on=cursorAgentOn();
  const hint=on?'New threads use Cursor. Sonic installs the SDK when you turn this on.':
    'Off — new threads use Pi Durable.';
  return row('layers','Cursor agent',hint,()=>setCursorAgent(!on),on);
}
function openCursorSignIn(url) {
  if(!url) return;
  Device.copy(url);
  if(Device.openUrl) Device.openUrl(url);
  toast(Device.openUrl?
    'Sign-in link copied. Finish in your browser, then return to Sonic.':
    'Sign-in link copied. Paste it in a browser to continue.');
}
function deliverCursorEvent(e) {
  if(e.kind==='cursor_auth') applyCursorSnapshot(e);
  else handleCursorResponse(e);
  if(sheet==='connection') connectionOptions();
  if(e.kind==='cursor_ensure_sdk' && cursorAgentOn()) {
    toast(e.cursor?.signedIn?'Cursor is ready.':'Cursor enabled. Sign in to continue.');
  }
}
function isCursorDelivery(e) {
  return e.kind==='cursor_auth' || (typeof e.kind==='string' && e.kind.startsWith('cursor_'));
}
function applyOpencodeSnapshot(data) {
  if(data) opencodeSnapshot=data;
}
function handleOpencodeResponse(e) {
  if(e.opencode) applyOpencodeSnapshot(e.opencode);
  if(sheet==='connection') connectionOptions();
}
function isOpencodeDelivery(e) {
  return typeof e.kind==='string' && e.kind.startsWith('opencode_');
}
function cursorAuthNote() {
  const fallback=cursorAgentOn()?
    (cursorAuthSnapshot?.sdkReady===false?'Turning on Cursor installs the SDK automatically.':'Sign in to use Cursor on new threads.'):
    'Turn on Cursor above to sign in.';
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
function applyCursorSnapshot(data) {
  if(!data) return;
  cursorAuthSnapshot=data;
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
}
function handleCursorResponse(e) {
  if(e.cursor) applyCursorSnapshot(e.cursor);
  if(sheet==='connection') connectionOptions();
}
function connectionOptions() {
  modal('connection',embedded?'Settings':'Termux connected');
  const permissions=row('shield','Notification permissions','',()=>Device.settings());
  permissions.append(icon('external'));
  if(embedded) {
    panel.append(el('div','caption','Runtime'),runtimeOptions(),
      el('p','','Bundled tools use Sonic’s private Projects folder and in-app sign-in. Termux uses your existing Pi login, tools and folders.'));
  }
  if(standalone()) {
    const key=row('layers',provider || 'Sign in or add API key',provider?'Switch provider, add an account or sign out':'Connect a model provider to send tasks',manageProvider);
    key.append(icon('right'));panel.append(el('div','caption','Model provider'),key);
  }
  if(termuxRuntime() || standalone()) {
    panel.append(el('div','caption','Agent'),cursorAgentRow(),opencodeAgentRow(),
      el('div','caption','Cursor sign-in'),cursorAuthNote(),...cursorAuthActions());
    rpc('cursor_auth_status');
    rpc('opencode_status');
  }
  panel.append(el('div','caption','Appearance'),appearanceOptions(),permissions);
  if(standalone()) panel.append(el('div','caption','Project access'),el('p','',accessNote),el('p','',storageNote));
  if(termuxRuntime()) panel.append(el('p','','Disconnecting closes the bridge and stops agents in all threads.'),button('Disconnect',disconnect,'secondary danger'));
}
$('disconnect').onclick=$('workspaceSettings').onclick=connectionOptions;
function saveThread(title) {
  if(!current.title && title) current.title=title.trim().replace(/\s+/g,' ').slice(0,80);
  current.time=Date.now();recent=[current,...recent.filter(t=>t.session!==current.session)];
  saveRecent();store('active',JSON.stringify(current));
}
function filterList(container,items,placeholder,render,{search=false,match,empty,onQuery}={}) {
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
  if(search || (typeof items==='function'?items():items).length>5) {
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
function setRun(session,status,result=null) {
  if(status) runs.set(session,status);else runs.delete(session);
  const thread=recent.find(t=>t.session===session);
  if(thread && (thread.result || null)!==result) {
    if(result) thread.result=result;else delete thread.result;
    store('threads',JSON.stringify(recent));
  }
  // Update in place so a background approval doesn't reset search or scroll.
  for(const label of document.querySelectorAll('.thread-state')) {
    if(label.dataset.session===session) {
      label.textContent=status || thread?.result || '';
      label.classList.toggle('minus',thread?.result==='Failed');
    }
  }
  updateMenu();
  if(!$('projects').hidden) updateInbox();
}
function updateMenu() {
  updateLineage();
  const waiting=[...runs].some(([id,state])=>id!==current?.session && state==='Review');
  $('menu').classList.toggle('waiting',waiting);
  $('menu').setAttribute('aria-label','Workspaces and threads'+(waiting?', approval needed':''));
}
function historyRows(container,threads=()=>recent,options={}) {
  container.replaceChildren();container.classList.add('threads');
  if(!threads().length && !options.search) {
    const empty=el('div','empty');
    empty.append(icon('bubble'),el('b','','No threads yet'),el('p','','Open a folder and send a message to start your first thread.'));
    container.append(empty);return;
  }
  const dates=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric'});
  const today=new Date().toDateString();
  const items=()=>threads().map(t=>({value:t,text:`${t.title || ''} ${pathLabel(t.cwd)}`.toLowerCase()}));
  return container.refreshThreads=filterList(container,items,'Search threads or folders',t=>{
    if(!t.session) return folderRow(t.cwd);
    const active=current?.session===t.session;
    const note=t.parent?'Subagent of '+parentTitle(t):options.tree?'Root thread':pathLabel(t.cwd);
    const details=el('small','thread-details');
    const status=el('b',t.result==='Failed'?'thread-state minus':'thread-state',runs.get(t.session) || t.result || '');
    status.dataset.session=t.session;
    details.append(el('span','',note),status);
    const date=new Date(t.time);
    if(!active && !Number.isNaN(date.getTime())) details.append(el('time','',date.toDateString()===today?'Today':dates.format(date)));
    const item=row(t.parent?'branch':'bubble',t.title || 'New thread',details,()=>{
      if(active && phase==='ready'){
        if(!busy) setRun(t.session);
        close();page('chat');showApproval();return;
      }
      open(t);
    },active);
    if(options.tree) item.style.setProperty('--depth',String(t.depth || 0));
    return item;
  },options);
}
function uuid(){
  const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  return Array.from(bytes,(b,i)=>([4,6,8,10].includes(i)?'-':'')+b.toString(16).padStart(2,'0')).join('');
}
let folderMode,folderRequest;
function inProjects(path) {
  return typeof path==='string' && (path===home || path.startsWith(home+'/')) && !path.split('/').includes('..');
}
function browse(path='~',mode='open') {
  if(standalone()) {
    if(path==='~') path=home;
    if(!inProjects(path)) return toast('Choose a folder inside Projects.');
  }
  folderMode=mode;
  modal('folders',mode==='project'?'Add project folder':'Open folder');
  panel.append(el('p','loading','Reading folders…'));folderRequest=rpc('browse',{path});
}
$('browse').onclick=()=>browse();
function showFolders(data) {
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
  const navigate=path=>browse(path,folderMode);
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
    open({cwd:data.cwd,session:uuid()});
  },'primary path-open');
  select.append(icon('folder'),el('span','',(folderMode==='project'?'Add ':'Open ')+base(data.cwd)));
  panel.append(list,select);
}
function open(thread,resume=false) {
  if(!thread.harness) thread.harness=thread.harness || harnessDefault();
  persistDraft();current=thread;epoch++;store('active',JSON.stringify(current));
  busy=stopping=false;syncThought();updateMenu();
  draft.value=localStorage.getItem('draft:'+current.session) || '';
  pendingText=localStorage.getItem('pending:'+current.session) || '';
  close();page('chat');phase='starting';selectedModel=null;preview=approval=null;tools.reset();
  $('projectTitle').textContent=current.title || base(current.cwd);log.replaceChildren();following=true;$('latest').hidden=true;
  activity='';outcome='Ready';setTokens(0);
  importing=false;pendingImages=[];setImages([]);sync();
  rpc('open',{cwd:current.cwd,session:current.session,resume,harness:current.harness});
  const agentLabel=current.harness==='cursor'?'Cursor':current.harness==='opencode'?'OpenCode':'Pi';
  clearTimeout(startupTimer);startupTimer=setTimeout(()=>failed(
    standalone()?'The workspace took too long to open. Try again.':
    `${agentLabel} did not start. Check Termux setup and reconnect.`
  ),30000);
}
function failed(error) {
  clearTimeout(startupTimer);phase='failed';busy=false;approval=null;close();tools.reset();sync();
  log.append(el('div','error',error),button(standalone()?'Try again':'Restart Pi',()=>open(current)),button('Choose a folder',()=>browse()));
  if(termuxRuntime()) log.append(button('Disconnect',disconnect));
  $('welcome').hidden=true;
}
$('more').onclick=()=>{
  modal('options',base(current.cwd));
  panel.append(el('div','caption','Harness'),harnessRow('pi'),harnessRow('cursor'),harnessRow('opencode'),
    el('p','',current.harness==='cursor'?
      'Cursor runs through @cursor/sdk with project rules and command approval for shell tools.':
      current.harness==='opencode'?
      'OpenCode runs a local server via @opencode-ai/sdk. Configure model providers with the OpenCode CLI.':
      'Pi Durable is Sonic’s default local agent runtime.'));
};
$('chooseModel').onclick=()=>$('model').click();
$('new').onclick=()=>open({cwd:current.cwd,session:uuid()});
$('menu').onclick=()=>{
  modal('threads','Workspaces');
  const nav=el('nav','workspace-nav'),cwd=current.cwd;
  const inbox=row('panel','Inbox','',projects);
  const folder=row(pinned.has(cwd)?'projectIcon':'folder',base(cwd),pathLabel(cwd),()=>showWorkspace(cwd));
  inbox.append(icon('right'));folder.append(icon('right'));
  nav.append(inbox,folder,row('addFolder','Open another folder','',()=>browse()));
  const heading=el('div','line group-title'),rows=el('div');
  heading.append(el('h2','','Recent threads'));
  historyRows(rows);
  panel.append(nav,heading,rows);
  // Keep results above the software keyboard even when only one row matches.
  const search=rows.querySelector('input');
  if(search) search.onfocus=()=>rows.scrollIntoView({block:'start'});
};
$('artifacts').onclick=()=>reviewRequest('artifacts','Artifacts');
$('ideas').replaceChildren(...ideas.map(([symbol,title,text])=>{
  const item=row(symbol,title,'',()=>{draft.value=text;persistDraft();resize();draft.focus()});
  item.append(icon('insert'));return item;
}));
const FAVORITES_KEY='favoriteModels';
let modelProvider='', modelPickerScope='';
function readFavoriteModels() {
  try {
    const list=JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    return Array.isArray(list)?list.filter(x=>x?.provider && x?.id):[];
  } catch {return [];}
}
function isFavoriteModel(m) {
  return readFavoriteModels().some(f=>f.provider===m.provider && f.id===m.id);
}
function toggleFavoriteModel(m) {
  let list=readFavoriteModels(),on=false;
  if(list.some(f=>f.provider===m.provider && f.id===m.id)) {
    list=list.filter(f=>f.provider!==m.provider || f.id!==m.id);
  } else {list.push({provider:m.provider,id:m.id});on=true;}
  store(FAVORITES_KEY,JSON.stringify(list));
  if(!on && modelPickerScope==='favorites' && sheet==='models') {
    const left=models.some(x=>list.some(f=>f.provider===x.provider && f.id===x.id));
    if(!left) modelPickerScope='';
  }
  if(sheet==='models') showModels();
}
function favoriteModelRows() {
  const keys=new Set(readFavoriteModels().map(f=>`${f.provider}\0${f.id}`));
  return models.filter(m=>keys.has(`${m.provider}\0${m.id}`));
}
function harnessSideTab(rail,{id,label,iconNode,selected,onSelect}) {
  const tab=button('',onSelect,'harness-side'+(selected?' selected':''));
  tab.setAttribute('role','tab');tab.setAttribute('aria-selected',String(selected));
  tab.setAttribute('aria-label',label);tab.append(iconNode);rail.append(tab);
}
function providerLabel(id) {
  return typeof harnessLabel==='function'?harnessLabel(id):
    (id || 'model').replace(/-/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
}
function providerIcon(id) {
  return typeof harnessIcon==='function'?harnessIcon(id):icon('layers');
}
$('model').onclick=()=>{
  if(needsProvider()) return manageProvider();
  modelProvider='';modelPickerScope='';
  modal('models','Model');
  models=null;levels=null;panel.append(el('p','','Loading models…'));
  rpc('get_available_models');rpc('get_available_thinking_levels');
};
function modelRow(m) {
  const active=selectedModel?.id===m.id && selectedModel.provider===m.provider;
  const item=button('',()=>{close();rpc('set_model',{provider:m.provider,modelId:m.id});},'model-row row'+(active?' selected':''));
  const body=el('div','model-row-body');
  body.append(el('span','model-title',m.name || m.id));
  const badge=el('span','model-badge');
  badge.append(providerIcon(m.provider),el('span','',providerLabel(m.provider)));
  if(m.vision) badge.append(el('span','model-tag','Images'));
  body.append(badge);
  const fav=button('',e=>{e.stopPropagation();toggleFavoriteModel(m);},'model-fav icon-btn');
  fav.setAttribute('aria-label',isFavoriteModel(m)?'Remove favorite':'Add favorite');
  fav.append(icon(isFavoriteModel(m)?'starOn':'star'));
  item.append(body,fav);
  if(active) {item.append(icon('check'));item.setAttribute('aria-current','true');}
  return item;
}
function showModels() {
  if(sheet!=='models' || !models || !levels) return;
  panel.replaceChildren();
  if(threadTokens) panel.append(el('p','path',`${threadTokens.toLocaleString()} tokens in this thread`));
  if(levels.length>1) {
    panel.append(el('div','caption','Reasoning'));
    const wrap=el('div','line levels');
    for(const l of levels) {
      const option=button(l,()=>{close();rpc('set_thinking_level',{level:l})},l===level?'selected':'');
      option.setAttribute('aria-pressed',String(l===level));wrap.append(option);
    }
    panel.append(wrap);
  }
  if(!models.length) {
    if(standalone()) panel.append(el('p','','No models available. Try reconnecting your provider.'),button('Manage providers',manageProvider));
    else if(current?.harness==='cursor') panel.append(el('p','','Turn on Cursor in Settings and sign in, or set CURSOR_API_KEY.'));
    else if(current?.harness==='opencode') panel.append(el('p','','Turn on OpenCode in Settings and wait for install to finish. Configure model providers in OpenCode after the first thread opens.'));
    else panel.append(el('p','','No models from Pi yet. In Termux run `pi`, use /login, pick a default with /model if needed, then tap Settings and reconnect Sonic.'));
    return;
  }
  if(standalone()) panel.append(row('layers',provider,'Switch or manage providers',manageProvider));
  const byProvider=new Map();
  for(const m of models) {
    if(!byProvider.has(m.provider)) byProvider.set(m.provider,[]);
    byProvider.get(m.provider).push(m);
  }
  const providers=[...byProvider.keys()].sort((a,b)=>providerLabel(a).localeCompare(providerLabel(b)));
  const active=selectedModel && models.find(m=>m.id===selectedModel.id && m.provider===selectedModel.provider);
  if(modelPickerScope==='favorites' && !favoriteModelRows().length) modelPickerScope='';
  if(modelPickerScope!=='favorites' && (!modelProvider || !byProvider.has(modelProvider)))
    modelProvider=active?.provider || providers[0] || '';
  const favorites=favoriteModelRows();
  const picker=el('div','model-picker'),body=el('div','model-picker-body'),main=el('div','model-picker-main');
  picker.append(body);panel.append(picker);
  const showSidebar=providers.length>1 || favorites.length;
  if(showSidebar) {
    const rail=el('div','harness-sidebar');
    rail.setAttribute('role','tablist');rail.setAttribute('aria-label','Providers');
    harnessSideTab(rail,{id:'favorites',label:'Favorites',iconNode:icon('star'),
      selected:modelPickerScope==='favorites',onSelect:()=>{modelPickerScope='favorites';showModels();}});
    for(const id of providers) {
      harnessSideTab(rail,{id,label:providerLabel(id),iconNode:providerIcon(id),
        selected:modelPickerScope!=='favorites' && id===modelProvider,onSelect:()=>{modelPickerScope='';modelProvider=id;showModels();}});
    }
    body.append(rail);
  }
  body.append(main);
  let query='';
  const items=()=>{
    const pool=query?models:modelPickerScope==='favorites'?favorites:byProvider.get(modelProvider) || [];
    return pool.map(m=>({value:m,text:`${m.name || ''} ${m.id} ${m.provider} ${providerLabel(m.provider)}`.toLowerCase()}));
  };
  filterList(main,items,'Search models…',modelRow,{
    search:true,
    onQuery:value=>{query=value;},
    empty:modelPickerScope==='favorites'?'No favorite models yet. Star a model to pin it here.':'No models for this provider.'
  });
}
$('sheetExtra').onclick=()=>{
  if(sheet!=='models') return;
  panel.append(el('div','caption','Appearance'),appearanceOptions());
  panel.lastElementChild.scrollIntoView({block:'nearest'});
};
$('changes').onclick=()=>reviewRequest('changes','Git changes');
function setTokens(count) {
  threadTokens=count;
  const usage=$('usage');
  usage.hidden=!count;
  const short=count>=1e6?(count/1e6).toFixed(1)+'M':count>=1000?(count/1000).toFixed(1)+'k':String(count);
  usage.textContent=short;
  usage.append(el('span','',' tokens'));
  usage.setAttribute('aria-label',`${count.toLocaleString()} tokens in this thread`);
}
function thoughtDuration() {
  const seconds=Math.floor((Date.now()-thoughtStart)/1000);
  return seconds<1?'<1s':seconds+'s';
}
function syncThought(thinking=false) {
  if(thinking===(thoughtStart!==null)) return;
  $('thought').hidden=!thinking;
  if(!thinking) {
    clearTimeout(thoughtTimer);thoughtStart=null;return;
  }
  thoughtStart=Date.now();
  const tick=()=>{
    $('thoughtElapsed').textContent=thoughtDuration();
    thoughtTimer=setTimeout(tick,1000);
  };
  tick();
}
function updateActivity(next,thinking=false) {
  // A state refresh isn't a new activity. Preserve the current clock, but
  // never infer thinking from a busy task, model choice or replayed history.
  if(next===undefined) thinking=thoughtStart!==null;
  else activity=next;
  const state=phase==='failed'?'Unavailable':phase==='starting'?'Starting':stopping?'Stopping':approval?'Review':busy?'Running':outcome;
  if($('status').textContent!==state) {
    $('status').textContent=state;
    $('workspace').dataset.state=state==='Failed'||state==='Unavailable'?'error':'normal';
  }
  const tool=tools.describe();
  const title=phase==='starting'?'Opening workspace…':stopping?'Stopping…':approval?'Waiting for approval':tool || activity;
  syncThought(thinking && phase==='ready' && busy && !stopping && !approval && !tool);
  const label=$('activityLabel');
  if(label.textContent!==title) label.textContent=title;
  $('review').hidden=!approval;
}
function showApproval() {
  if(!approval) return;
  const request=approval.id;
  modal('approval','Run this command?');
  if(current.title) panel.append(el('p','',current.title));
  panel.append(el('p','path',pathLabel(current.cwd)),el('pre','command',approval.body),
    el('p','',standalone()?accessNote:'Commands run with Termux permissions. Only approve commands you trust.'));
  for(const value of ['Allow once','Allow for task','Deny']) {
    panel.append(button(value,()=>{
      if(request!==approval?.id) return;
      rpc('decision',{request,value});setRun(current.session,'Running');approval=null;close();updateActivity(value==='Deny'?'Command denied':'Running command…');
    },value==='Allow once'?'primary':value==='Deny'?'secondary danger':'secondary'));
  }
}
$('review').onclick=showApproval;
function sync() {
  const ready=phase==='ready';
  const modelName=selectedModel?.name || selectedModel?.id || 'Model';
  try {
    $('model').replaceChildren(selectedModel?.provider?providerIcon(selectedModel.provider):icon('layers'),el('span','',modelName),icon('down'));
    $('model').setAttribute('aria-label',`Model and reasoning: ${modelName}${level?', '+level:''}`);
    $('chooseModel').disabled=$('model').disabled=!ready || busy;$('changes').disabled=$('artifacts').disabled=!ready;
    $('newSubagent').disabled=!ready || stopping || needsProvider() || current?.harness==='cursor' || current?.harness==='opencode';
    $('newSubagent').hidden=current?.depth>=2;
    $('welcome').hidden=!ready || !!log.childElementCount || busy;
    $('activity').hidden=!busy && phase!=='starting';
    draft.placeholder=busy || log.childElementCount || current?.title?'Follow up…':'What should Pi do?';
    $('send').replaceChildren(icon(busy?'stop':'up'));
    $('send').setAttribute('aria-label',busy?'Stop':'Send');
  } finally {
    updateActivity();resize();
  }
}
// One editor and one set of actions throughout focus, IME and task changes.
// Do not reset textarea height on every keystroke: that scrolls long drafts.
let editing=false;
function resize() {
  const filled=!!(draft.value || images.length || importing);
  const mode=editing?'editing':filled?'filled':'compact';
  const composer=$('composer');
  if(composer.dataset.mode!==mode) {composer.dataset.mode=mode;scroll();}
  $('collapse').hidden=!editing;
  $('model').hidden=mode==='compact';
  $('paste').hidden=mode==='compact';
  const canSend=!importing && !!(draft.value.trim() || images.length);
  $('attachMenu').disabled=$('dictate').disabled=$('paste').disabled=phase!=='ready' || importing;
  $('attach').disabled=$('paste').disabled || images.length>=imageLimit;
  $('send').hidden=!busy && !canSend;
  $('send').disabled=phase!=='ready' || stopping || (!busy && (!canSend || needsProvider()));
  $('steer').hidden=!busy || !canSend || stopping || needsProvider();
  $('dictate').hidden=!Device.dictate || !$('steer').hidden || (mode==='compact' && busy);
}
draft.onfocus=()=>{editing=true;resize()};
draft.onblur=()=>{editing=false;resize()};
$('collapse').onclick=()=>draft.blur();
draft.oninput=()=>{resize();persistDraft()};
// Keep the insertion point and IME when tapping inline actions. Keyboard
// navigation can still move focus to the buttons normally.
for(const id of ['send','steer','paste','attachMenu','model','dictate','collapse']) $(id).onmousedown=e=>{
  if(document.activeElement===draft) e.preventDefault();
};
draft.onkeydown=e=>{
  if(e.isComposing || e.keyCode===229 || !(e.ctrlKey || e.metaKey)) return;
  if(e.key==='Enter') {
    e.preventDefault();
    if(!e.repeat && !stopping && !importing && (draft.value.trim() || images.length)) $(busy?'steer':'send').click();
  }
  if(e.key==='v' && !e.shiftKey) {e.preventDefault();$('paste').click();}
};
scroller.onscroll=()=>{
  following=scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<65;
  $('latest').hidden=following || !log.childElementCount;
};
// Batch history and token bursts into one layout read per frame. Recheck
// following at paint time so a user scrolling up always wins.
function scroll() {
  if(!following || streamFrame || !log.childElementCount || phase==='starting') return;
  streamFrame=requestAnimationFrame(()=>{
    streamFrame=null;
    if(following) {scroller.scrollTop=scroller.scrollHeight;$('latest').hidden=true;}
  });
}
$('latest').onclick=()=>{following=true;$('latest').hidden=true;scroll()};
// Rotation, resizing a split-screen window and changing keyboard height are
// not dismissals. Only collapse on blur or an actual IME visibility change.
window.imeDismissed=()=>{if(!sheet) (editing?draft:$('quickDraft')).blur()};
// Follow the latest message through the composer transition, unless the user scrolled up.
if(window.ResizeObserver) new window.ResizeObserver(scroll).observe(scroller);
else window.addEventListener('resize',()=>{if(!$('chat').hidden) scroll()});
function add(node){$('welcome').hidden=true;log.append(node);scroll();return node;}
function copyButton(label,value) {
  const copy=button('',()=>{Device.copy(value());copied(copy);toast('Copied to clipboard')},'');
  copy.setAttribute('aria-label',label);copy.append(icon('copy'));return copy;
}
function block(title,value,allowPreview=false) {
  const text=typeof value==='function' ? value() : String(value ?? '');
  const box=el('div','block'),bar=el('div','line'),pre=el('pre','code');
  paintCode(pre,text,languageFromTitle(title));
  bar.append(el('small','',title),copyButton('Copy code',()=>codeText(pre)));
  if(allowPreview && /^(html?|md|markdown)$/i.test(title)) bar.append(button('Preview',()=>previewSnippet(title,text),'preview-link'));
  box.append(bar,pre);return box;
}
function messageTime({timestamp,history}) {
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
  if(thoughtStart!==null) add(el('div','thought-line','Thought '+thoughtDuration()));
  const node=el('div','answer');node.append(el('div'));return add(node);
}
// Markdown is rendered from tokens; model text never becomes application HTML.
function renderAnswer(answerNode,event) {
  const author=el('div','author');
  markdown(answerNode.firstElementChild,event.body,true);
  author.append(copyButton('Copy reply',()=>event.body),messageTime(event));
  answerNode.append(author);
}
function clearPending() {pendingText='';pendingImages=[];store('pending:'+current.session,'');}
function recover(text,photos=[]) {
  if(!text && !photos.length) return;
  draft.value=[text,draft.value].filter(Boolean).join('\n');persistDraft();setImages([...photos,...images]);
}
function takeDraft() {
  const message=draft.value.trim();
  if(importing || phase!=='ready' || (!message && !images.length) || needsProvider()) return;
  if(images.length>imageLimit) return toast('Remove images to send up to three at once.');
  if(images.length && selectedModel?.vision===false) return toast('Choose a model that supports images.');
  const payload=images.length ? {message,images} : {message};
  // A submitted draft is finished: release focus/IME and return to the bottom bar.
  // Only collapse after validation so rejected drafts remain editable.
  draft.value='';editing=false;draft.blur();persistDraft();setImages([]);return payload;
}
$('send').onclick=()=>{
  if(busy){stopping=true;approval=null;setRun(current.session,'Stopping');rpc('abort');sync();return;}
  const payload=takeDraft();if(!payload) return;
  if(!localStorage.getItem('askedAlerts')) {Device.notifications();store('askedAlerts','1');}
  pendingText=payload.message;pendingImages=payload.images || [];store('pending:'+current.session,pendingText);following=true;
  busy=true;outcome='Ready';activity='Sending task…';setRun(current.session,'Running');saveThread(pendingText || 'Image');
  $('projectTitle').textContent=current.title;sync();rpc('prompt',payload);
};
$('steer').onclick=()=>{
  if(!busy || stopping) return;
  const payload=takeDraft();if(payload) steering.set(rpc('steer',payload),payload);
};
function problem(e) {
  if(e.command==='subagent') {toast(e.error);return;}
  if(e.command==='browse'){if(sheet==='folders' && (!e.id || e.id===folderRequest)){showFolders(null);panel.append(el('p','error',e.error));}return;}
  if(['open','get_messages','get_state'].includes(e.command)){failed(e.error);return;}
  if(['changes','artifacts','artifact'].includes(e.command)) return reviewResult(e);
  if(e.command==='diff') return diffResult(e);
  if(e.command?.startsWith('cursor_')) {
    handleCursorResponse(e);
    if(e.error) toast(e.error);
    return;
  }
  if(e.command?.startsWith('opencode_')) {
    handleOpencodeResponse(e);
    if(e.error) toast(e.error);
    return;
  }
  if(['get_available_thinking_levels','get_available_models'].includes(e.command)) {
    if(sheet==='models') panel.replaceChildren(el('p','error',e.error));return;
  }
  if(e.command==='steer') {
    const payload=steering.get(e.id);steering.delete(e.id);
    if(payload) recover(payload.message,payload.images);
  }
  if(e.command==='prompt') {
    busy=stopping=false;setRun(current.session,null,'Failed');outcome='Failed';recover(pendingText,pendingImages);clearPending();sync();
  }
  add(el('div','error',e.error));
}
// Only lifecycle events cross views. Never render another thread's command,
// message, or tool output in this transcript, even during a rapid switch.
function background(e) {
  const {session}=e;
  const title=recent.find(t=>t.session===session)?.title || 'Another thread';
  if(e.kind==='ready' && e.busy) setRun(session,'Running');
  if(e.kind==='approval') {
    setRun(session,'Review');toast('Approval needed: '+title);
  }
  if(e.kind==='idle' || e.kind==='closed' || (e.kind==='error' && e.command==='prompt')) {
    setRun(session,null,e.aborted?null:e.failed || e.error?'Failed':'Finished');
    if(e.kind==='idle') store('pending:'+session,'');
    toast((e.aborted?'Stopped':e.failed || e.error?'Failed':'Done')+': '+title);
  }
  if(e.kind==='steered') steering.delete(e.id);
  if(e.kind==='error' && e.command==='steer') {
    const payload=steering.get(e.id);steering.delete(e.id);
    const key='draft:'+session;
    if(payload?.message) store(key,[payload.message,localStorage.getItem(key)].filter(Boolean).join('\n'));
    toast('Direction not queued: '+title);
  }
}
window.receive=e=>{
  if(standalone() && e.kind==='provider') return loginEvent(e);
  if(e.kind==='subagent') {
    const t=e.thread;
    rememberAgents([t]);
    if(e.busy && !runs.has(t.session)) setRun(t.session,'Running');
    if(e.busy) toast('Subagent: '+t.title);
    return;
  }
  if(e.kind==='attachment' && e.epoch<0) return inboxDictation(e);
  if((standalone() || termuxRuntime()) && (e.kind==='createProject' || (e.kind==='error' && e.command==='createProject'))) return projectResult(e);
  if(isCursorDelivery(e)) {deliverCursorEvent(e);return;}
  if(isOpencodeDelivery(e)) {
    handleOpencodeResponse(e);
    if(e.kind==='opencode_ensure_sdk' && opencodeAgentOn()) toast(e.opencode?.ready?'OpenCode is ready.':'OpenCode enabled. Finishing install…');
    return;
  }
  if(e.kind==='error' && e.command?.startsWith('cursor_')) {problem(e);return;}
  if(e.kind==='error' && e.command?.startsWith('opencode_')) {problem(e);return;}
  if(e.session && e.session!==current?.session) return background(e);
  if(e.epoch!=null && e.epoch!==epoch) return;
  switch(e.kind) {
    case 'offline':
      // Keep unsent photos in memory for the same thread across a key change.
      if(standalone() && current && images.length) reconnectImages={session:current.session,images};
      clearTimeout(startupTimer);phase='offline';busy=false;runs.clear();syncThought();persistDraft();current=null;close();page('setup');
      log.replaceChildren();draft.value='';tools.reset();steering.clear();importing=false;pendingImages=[];setImages([]);
      $('setup').classList.remove('reconnecting');
      if(standalone()) {
        creating=null;
        // A key change restarts the runtime natively; don't start a second connection.
        if(!e.error) {connecting();break;}
        $('setupTitle').textContent='Couldn’t start Sonic';
        $('setupNote').textContent='Check the details below, then try again.';
        $('settings').hidden=false;
      } else if(embedded) applyRuntimeUI();
      $('connect').disabled=false;
      $('connect').querySelector('span').textContent=standalone()?'Try again':(embedded?'Connect to Termux':'Connect to Termux');
      $('problem').textContent=e.error;$('problem').hidden=!e.error;
      if(e.error) $('problem').scrollIntoView({block:'nearest'});
      break;
    case 'connected': {
      home=e.home;phase='connected';store('configured','1');
      if(e.cursor) applyCursorSnapshot(e.cursor);
      if(e.opencode) applyOpencodeSnapshot(e.opencode);
      if(standalone()) {
        provider=Device.provider();
        if(loginComplete) {
          loginComplete=false;
          toast(provider?'Active provider: '+provider:'Signed out');
        }
        $('providerIntro').hidden=$('chatProvider').hidden=!!provider;
      }
      runs.clear();
      rememberAgents(e.subagents || []);
      for(const [session,result] of Object.entries(e.results || {})) setRun(session,null,result);
      for(const [session,waiting] of Object.entries(e.runs || {})) setRun(session,waiting?'Review':'Running');
      const saved=JSON.parse(localStorage.getItem('active') || 'null');
      const last=e.live || saved;
      const target=last && (recent.find(t=>t.session===last.session) || {cwd:last.cwd,session:last.session});
      if(e.live?.epoch) epoch=e.live.epoch;
      if(target && !localStorage.getItem('inboxOpen')) {
        open(target,!!e.live);
        if(reconnectImages && reconnectImages.session===target.session) setImages(reconnectImages.images);
      } else projects();
      reconnectImages=null;break;
    }
    case 'folders':showFolders(e);break;
    case 'changes':case 'artifacts':case 'artifact':reviewResult(e);break;
    case 'diff':diffResult(e);break;
    case 'closed':setRun(current.session,null,'Failed');failed(e.error);break;
    case 'error':problem(e);break;
    case 'state':
      if(e.lineage) rememberAgents([e.lineage.self,...e.lineage.children].filter(Boolean));
      if(e.harness) current.harness=e.harness;
      selectedModel=e.model;level=e.level;sync();break;
    case 'changed':rpc('get_state');break;
    case 'models':models=e.models;showModels();break;
    case 'levels':levels=e.levels;showModels();break;
    case 'history':
      syncThought();activity='';setTokens(e.tokens || 0);
      if(e.partial) add(el('p','notice','Showing recent messages only.'));break;
    case 'ready':
      clearTimeout(startupTimer);phase='ready';busy=!!e.busy;stopping=busy && !!e.stopping;
      setRun(current.session,stopping?'Stopping':busy?'Running':null);
      if(!busy) {
        tools.reset();
        if(pendingText && !Array.from(log.querySelectorAll('.user')).some(user=>user.textContent===pendingText)) {
          recover(pendingText);toast('Unfinished message restored to drafts.');
        }
        clearPending();
      }
      sync();following=true;scroll();break;
    case 'approval':
      if(stopping) {rpc('decision',{request:e.id,value:'Deny'});break;}
      approval=e;setRun(current.session,'Review');updateActivity();
      if(!$('chat').hidden && !sheet) showApproval();break;
    case 'steered':steering.delete(e.id);toast(e.queued?'Direction queued for the next turn.':'Direction received.');break;
    case 'activity':updateActivity(e.body,e.thinking ?? e.body==='Thinking…');break;
    case 'attachment':attachmentResult(e);break;
    case 'user':add(userMessage(e));updateActivity('Waiting for the model…');break;
    case 'delta':
      if(!preview || thoughtStart!==null) {
        if(!preview) preview=answer();
        updateActivity('Writing a reply…');
      }
      preview.lastElementChild.append(e.body);scroll();break;
    case 'answer':
      if(!e.history) {
        if(e.tokens) setTokens(threadTokens+e.tokens);
        outcome=e.error?'Failed':'Done';
      }
      if(e.body) renderAnswer(preview || answer(),e);
      else if(preview) preview.remove();
      if(!e.history) updateActivity('Working…');
      preview=null;if(e.error) add(el('div','error',e.error));scroll();break;
    case 'notice':add(el('div','notice',e.body));updateActivity(e.body);break;
    case 'tool':tools.start(e);updateActivity();scroll();break;
    case 'result':tools.finish(e);updateActivity('Reviewing results…');scroll();break;
    case 'idle':
      busy=stopping=false;
      setRun(current.session,null,e.aborted?null:e.failed || outcome==='Failed'?'Failed':$('chat').hidden?'Finished':null);
      preview=approval=null;tools.reset();clearPending();
      if(sheet==='approval') close();
      if(e.aborted) {outcome='Stopped';add(el('p','notice','Stopped.'));}
      sync();scroll();break;
  }
};
$('setup').hidden=false;
try { setupInbox(); }
catch(err) {
  $('problem').textContent=err?.message || String(err);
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

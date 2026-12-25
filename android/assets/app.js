'use strict';
const $ = id => document.getElementById(id);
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
  if (note) label.append(el('small','',note));
  item.append(icon(image),label);
  if (selected) {item.append(icon('check'));item.setAttribute('aria-current','true');}
  return item;
}
const panel=$('content'), log=$('messages'), draft=$('draft'), scroller=$('transcript');
const veil=$('veil'), drawer=$('sheet'), grip=$('grip'), shade=$('shade');
const ideas=[['plus','Implement a feature','Implement the following feature: '],['edit','Fix a bug','Find and fix the cause of this issue: '],['check','Run project checks','Find the project’s test commands and run the checks. Report any failures.']];
let recent=JSON.parse(localStorage.getItem('threads') || '[]');
let home='', current=null, epoch=0, seq=0, phase='offline', sheet='', busy=false, selectedModel, level, models, levels;
let preview, following=true, toastTimer, startupTimer, pendingText='', streamFrame, approval, activity='', stopping=false;
let thoughtStart=null, thoughtTimer;
const tools=operationLog(log,add,previewFile), steering=new Map();
let pendingImages=[], threadTokens=0, outcome='Ready';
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
const pathLabel=p=>p===home?'~':p.startsWith(home+'/')?'~'+p.slice(home.length):p;
const base=p=>p===home?'Home':p.split('/').pop() || '/';
function rpc(type, props={}) {
  const id=String(++seq);
  Device.send(JSON.stringify({type,epoch,id,...props}));return id;
}
function page(id) {for(const item of ['setup','projects','chat']) $(item).hidden=item!==id;}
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
  if(!sheet) trigger=document.activeElement;
  resetDrag();
  sheet=id;veil.dataset.view=id;$('sheetTitle').textContent=title;
  $('sheetExtra').hidden=id!=='models';$('threadActions').hidden=id!=='options';
  panel.replaceChildren();panel.scrollTop=0;
  veil.inert=false;veil.setAttribute('aria-hidden','false');veil.classList.add('open');
  $('close').focus({preventScroll:true});
  for(const page of document.querySelectorAll('body > section')) page.inert=true;
}
function close() {
  if(!sheet) return;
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
  if(!$('chat').hidden && !busy){projects();return true;}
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
$('connect').onclick=()=>{
  $('connect').disabled=true;$('connect').querySelector('span').textContent='Connecting…';$('problem').hidden=true;Device.connect();
};
function disconnect(){store('active','');store('configured','');Device.disconnect();close();}
$('disconnect').onclick=()=>{
  modal('connection','Termux connected');
  panel.append(el('p','','Pi is running on this device. Disconnecting closes the bridge and stops Pi.'),
    el('div','caption','Appearance'),appearanceOptions(),button('Disconnect',disconnect,'secondary danger'));
};
function saveThread(title) {
  if(!current.title && title) current.title=title.trim().replace(/\s+/g,' ').slice(0,80);
  current.time=Date.now();recent=[current,...recent.filter(t=>t.session!==current.session)].slice(0,80);
  store('threads',JSON.stringify(recent));store('active',JSON.stringify(current));
}
function filterList(container,items,placeholder,render) {
  const list=el('div');
  function update(query='') {
    const rows=items.filter(item=>item.text.includes(query));
    list.replaceChildren();
    if(!rows.length) list.append(el('p','notice','No matches. Try another search.'));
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
  if(items.length>5) {
    const wrap=el('label','search-field'),field=el('input');
    field.type='search';field.enterKeyHint='search';field.placeholder=placeholder;field.setAttribute('aria-label',placeholder);
    field.autocapitalize='off';field.spellcheck=false;
    field.oninput=()=>update(field.value.trim().toLowerCase());
    wrap.append(icon('search'),field);container.append(wrap);
  }
  container.append(list);update();
}
function historyRows(container) {
  container.replaceChildren();container.classList.add('threads');
  if(!recent.length) {
    const empty=el('div','empty');
    empty.append(icon('bubble'),el('b','','No threads yet'),el('p','','Open a folder and send a message to start your first thread.'));
    container.append(empty);return;
  }
  const dates=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric'});
  const today=new Date().toDateString();
  filterList(container,recent.map(t=>({value:t,text:`${t.title || ''} ${pathLabel(t.cwd)}`.toLowerCase()})),'Search threads or folders',t=>{
    const active=current?.session===t.session;
    const item=row('bubble',t.title || 'New thread',pathLabel(t.cwd),()=>{
      if(active && phase==='ready'){close();page('chat');return;}
      open(t);
    },active);
    const date=new Date(t.time);
    if(!active && !Number.isNaN(date.getTime())) item.append(el('time','',date.toDateString()===today?'Today':dates.format(date)));
    return item;
  });
}
function projects(){close();page('projects');historyRows($('recent'));}
function uuid(){
  const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  return Array.from(bytes,(b,i)=>([4,6,8,10].includes(i)?'-':'')+b.toString(16).padStart(2,'0')).join('');
}
function browse(path='~') {
  modal('folders','Open folder');panel.append(el('p','loading','Reading folders…'));rpc('browse',{path});
}
$('browse').onclick=()=>browse();
function showFolders(data) {
  if(sheet!=='folders') return;
  panel.replaceChildren();
  const line=el('div','line path-input'), field=el('input');
  field.enterKeyHint='go';field.autocomplete='off';
  field.value=data?pathLabel(data.cwd):'~';field.spellcheck=false;field.autocapitalize='off';
  field.setAttribute('aria-label','Termux folder path');
  const go=()=>browse(field.value.trim() || '~');field.onkeydown=e=>{if(e.key==='Enter' && !e.isComposing) go()};
  line.append(field,button('Go',go,''));panel.append(line);
  if(!data) return;
  const list=el('div','dirs scroll');
  if(data.cwd!==data.parent) list.append(row('up','Parent folder','',()=>browse(data.parent)));
  for(const name of data.names) {
    const item=row('folder',name,'',()=>browse(data.cwd+'/'+name));
    item.append(icon('right'));list.append(item);
  }
  if(!data.names.length) list.append(el('p','notice','No visible subfolders. You can open this folder.'));
  if(data.more) list.append(el('p','','Showing 500 folders. Type a path above for others.'));
  const select=button('',()=>open({cwd:data.cwd,session:uuid()}),'primary path-open');
  select.append(icon('folder'),el('span','','Open '+base(data.cwd)));
  panel.append(list,select);
}
function open(thread,resume=false) {
  if(busy) return;
  persistDraft();current=thread;epoch++;store('active',JSON.stringify(current));
  draft.value=localStorage.getItem('draft:'+current.session) || '';
  pendingText=localStorage.getItem('pending:'+current.session) || '';
  close();page('chat');phase='starting';selectedModel=null;preview=approval=null;tools.reset();steering.clear();stopping=false;
  $('projectTitle').textContent=current.title || base(current.cwd);log.replaceChildren();following=true;$('latest').hidden=true;
  activity='';outcome='Ready';setTokens(0);
  importing=false;pendingImages=[];setImages([]);sync();
  rpc('open',{cwd:current.cwd,session:current.session,resume});
  clearTimeout(startupTimer);startupTimer=setTimeout(()=>failed('Pi did not start. Check that pi --version works in Termux.'),30000);
}
function failed(error) {
  clearTimeout(startupTimer);phase='failed';busy=false;approval=null;close();tools.reset();sync();
  log.append(el('div','error',error),button('Restart Pi',()=>open(current)),button('Choose a folder',()=>browse()),button('Disconnect',disconnect));
  $('welcome').hidden=true;
}
$('more').onclick=()=>modal('options',base(current.cwd));
$('chooseModel').onclick=()=>$('model').click();
$('new').onclick=()=>open({cwd:current.cwd,session:uuid()});
$('menu').onclick=()=>{
  if(busy){toast('Stop the current task before switching projects.');return;}
  modal('threads','Workspaces');
  const rows=el('div');historyRows(rows);
  panel.append(el('p','path',pathLabel(current.cwd)),button('Open another folder',()=>browse(),'primary'),
    el('div','caption','Appearance'),appearanceOptions(),el('div','caption','Recent threads'),rows,
    button('Notification permissions',()=>Device.settings()),button('Disconnect Termux',disconnect,'secondary danger'));
};
$('artifacts').onclick=()=>reviewRequest('artifacts','Artifacts');
$('ideas').replaceChildren(...ideas.map(([symbol,title,text])=>{
  const item=row(symbol,title,'',()=>{draft.value=text;persistDraft();resize();draft.focus()});
  item.append(icon('insert'));return item;
}));
$('model').onclick=()=>{
  modal('models','Model');
  models=null;levels=null;panel.append(el('p','','Loading models…'));
  rpc('get_available_models');rpc('get_available_thinking_levels');
};
function modelRow(m) {
  return row('layers',m.name || m.id,m.provider+(m.vision?' · Images':''),()=>{
    close();rpc('set_model',{provider:m.provider,modelId:m.id});
  },selectedModel?.id===m.id && selectedModel.provider===m.provider);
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
  if(!models.length) {panel.append(el('p','','Open Pi in Termux and use /login, then reconnect.'));return;}
  const active=selectedModel && models.find(m=>m.id===selectedModel.id && m.provider===selectedModel.provider);
  const rest=models.filter(m=>!active || m.id!==active.id || m.provider!==active.provider);
  if(active) {
    panel.append(el('div','caption','Active'),modelRow(active));
    if(rest.length) panel.append(el('div','caption','Models'));
  } else panel.append(el('div','caption','Models'));
  filterList(panel,rest.map(m=>({value:m,text:`${m.name || ''} ${m.id} ${m.provider}`.toLowerCase()})),'Models…',modelRow);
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
  panel.append(el('p','path',pathLabel(current.cwd)),el('pre','command',approval.body),el('p','','Commands run with Termux permissions. Only approve commands you trust.'));
  for(const value of ['Allow once','Allow for task','Deny']) {
    panel.append(button(value,()=>{
      if(request!==approval?.id) return;
      rpc('decision',{request,value});approval=null;close();updateActivity(value==='Deny'?'Command denied':'Running command…');
    },value==='Allow once'?'primary':value==='Deny'?'secondary danger':'secondary'));
  }
}
$('review').onclick=showApproval;
function sync() {
  const ready=phase==='ready';
  const modelName=selectedModel?.name || selectedModel?.id || 'Model';
  $('model').replaceChildren(el('span','',modelName),icon('down'));
  $('model').setAttribute('aria-label',`Model and reasoning: ${modelName}${level?', '+level:''}`);
  $('chooseModel').disabled=$('model').disabled=!ready || busy;$('new').disabled=busy;$('changes').disabled=$('artifacts').disabled=!ready;
  $('welcome').hidden=!ready || !!log.childElementCount || busy;
  $('activity').hidden=!busy && phase!=='starting';
  draft.placeholder=busy || log.childElementCount || current?.title?'Follow up…':'What should Pi do?';
  $('send').replaceChildren(icon(busy?'stop':'up'));
  $('send').setAttribute('aria-label',busy?'Stop':'Send');updateActivity();resize();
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
  $('send').disabled=phase!=='ready' || stopping || (!busy && !canSend);
  $('steer').hidden=!busy || !canSend || stopping;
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
window.imeDismissed=()=>{if(editing && !sheet) draft.blur()};
// Follow the latest message through the composer transition, unless the user scrolled up.
if(window.ResizeObserver) new window.ResizeObserver(scroll).observe(scroller);
else window.addEventListener('resize',()=>{if(!$('chat').hidden) scroll()});
function add(node){$('welcome').hidden=true;log.append(node);scroll();return node;}
function copyButton(label,value) {
  const copy=button('',()=>{Device.copy(value());copied(copy);toast('Copied to clipboard')},'');
  copy.setAttribute('aria-label',label);copy.append(icon('copy'));return copy;
}
function block(title,value,allowPreview=false) {
  const box=el('div','block'),bar=el('div','line'),pre=el('pre','',value);
  bar.append(el('small','',title),copyButton('Copy code',()=>pre.textContent));
  if(allowPreview && /^(html?|md|markdown)$/i.test(title)) bar.append(button('Preview',()=>previewSnippet(title,value),'preview-link'));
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
  if(importing || phase!=='ready' || (!message && !images.length)) return;
  if(images.length>imageLimit) return toast('Remove images to send up to three at once.');
  if(images.length && selectedModel?.vision===false) return toast('Choose a model that supports images.');
  const payload=images.length ? {message,images} : {message};
  draft.value='';persistDraft();setImages([]);return payload;
}
$('send').onclick=()=>{
  if(busy){stopping=true;approval=null;rpc('abort');sync();return;}
  const payload=takeDraft();if(!payload) return;
  if(!localStorage.getItem('askedAlerts')) {Device.notifications();store('askedAlerts','1');}
  pendingText=payload.message;pendingImages=payload.images || [];store('pending:'+current.session,pendingText);following=true;
  busy=true;outcome='Ready';activity='Sending task…';saveThread(pendingText || 'Image');
  $('projectTitle').textContent=current.title;sync();rpc('prompt',payload);
};
$('steer').onclick=()=>{
  if(!busy || stopping) return;
  const payload=takeDraft();if(payload) steering.set(rpc('steer',payload),payload);
};
function problem(e) {
  if(e.command==='browse'){if(sheet==='folders'){showFolders(null);panel.append(el('p','error',e.error));}return;}
  if(['open','get_messages','get_state'].includes(e.command)){failed(e.error);return;}
  if(['changes','artifacts','artifact'].includes(e.command)) return reviewResult(e);
  if(e.command==='diff') return diffResult(e);
  if(['get_available_thinking_levels','get_available_models'].includes(e.command)) {
    if(sheet==='models') panel.replaceChildren(el('p','error',e.error));return;
  }
  if(e.command==='steer') {
    const payload=steering.get(e.id);steering.delete(e.id);
    if(payload) recover(payload.message,payload.images);
  }
  if(e.command==='prompt') {
    busy=stopping=false;outcome='Failed';recover(pendingText,pendingImages);clearPending();sync();
  }
  add(el('div','error',e.error));
}
window.receive=e=>{
  if(e.epoch!=null && e.epoch!==epoch) return;
  switch(e.kind) {
    case 'offline':
      clearTimeout(startupTimer);phase='offline';busy=false;syncThought();persistDraft();current=null;close();page('setup');
      log.replaceChildren();draft.value='';tools.reset();steering.clear();importing=false;pendingImages=[];setImages([]);
      $('setup').classList.remove('reconnecting');
      $('connect').disabled=false;$('connect').querySelector('span').textContent='Connect to Termux';$('problem').textContent=e.error;$('problem').hidden=!e.error;
      if(e.error) $('problem').scrollIntoView({block:'nearest'});
      break;
    case 'connected': {
      home=e.home;phase='connected';store('configured','1');
      const saved=JSON.parse(localStorage.getItem('active') || 'null');
      const target=e.live ? recent.find(t=>t.session===e.live.session) || {cwd:e.live.cwd,session:e.live.session} : saved;
      if(e.live?.epoch) epoch=e.live.epoch;
      if(target) open(target,!!e.live);else projects();break;
    }
    case 'folders':showFolders(e);break;
    case 'changes':case 'artifacts':case 'artifact':reviewResult(e);break;
    case 'diff':diffResult(e);break;
    case 'closed':failed(e.error);break;
    case 'error':problem(e);break;
    case 'state':selectedModel=e.model;level=e.level;sync();break;
    case 'changed':rpc('get_state');break;
    case 'models':models=e.models;showModels();break;
    case 'levels':levels=e.levels;showModels();break;
    case 'history':
      syncThought();activity='';setTokens(e.tokens || 0);
      if(e.partial) add(el('p','notice','Showing recent messages only.'));break;
    case 'ready':
      clearTimeout(startupTimer);phase='ready';busy=!!e.busy;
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
      approval=e;updateActivity();showApproval();break;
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
      busy=stopping=false;preview=approval=null;tools.reset();clearPending();
      if(sheet==='approval') close();
      if(e.aborted) {outcome='Stopped';add(el('p','notice','Stopped.'));}
      sync();scroll();break;
  }
};
if(localStorage.getItem('configured')) {
  $('setup').classList.add('reconnecting');$('connect').click();
}

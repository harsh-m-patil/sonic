'use strict';
// A full page over the Inbox or a thread: a searchable hub, then one page per topic.
let settingsView='',settingsQuery='',settingsFrom=null,settingsFill=null;
const settingsOpen=()=>!$('preferences').hidden;
// A page that covers the Inbox or a thread goes back to it, at the same place.
const pageScroller=from=>from.chat?scroller:$('projects').querySelector('main');
function leavingPage() {
  const from={chat:!$('chat').hidden};
  from.top=pageScroller(from).scrollTop;return from;
}
function returnToPage(from) {
  if(from.chat && current) {
    page('chat');
    if(!busy && phase==='ready') setRun(current.session); // Seen now, so not news.
    if(following) scroll();else scroller.scrollTop=from.top;
  } else {
    projects();pageScroller({}).scrollTop=from.top;
  }
}

function openSettings() {
  settingsFrom=leavingPage();
  settingsQuery='';close();page('preferences');showSettings('');
  if(termuxRuntime()) rpc('cursor_auth_status');
}
const closeSettings=()=>returnToPage(settingsFrom);
function backSettings() {
  if(!settingsView) return closeSettings();
  const left=settingsView;
  showSettings(SETTINGS_PAGES[left].parent || '');
  $('preferences').querySelector(`[data-view="${left}"]`)?.focus({preventScroll:true});
}
function showSettings(view) {
  settingsView=view;renderSettings();
  if((view==='agents' || view==='claude') && termuxRuntime() && !claudeWork?.stage) rpc('claude_setup',{action:'status'});
  if(view==='usage') {requestUsage();requestLimits();}
  $('preferences').scrollTop=0;
  $('preferences').querySelector('button').focus({preventScroll:true});
}
// Sign-in progress arrives while a page is open. Redraw only pages that show it.
function refreshSettings(harness) {
  if(!settingsOpen()) return;
  if(!settingsView) return settingsFill();
  if(settingsView!=='agents' && settingsView!==harness) return;
  const top=$('preferences').scrollTop;
  renderSettings();$('preferences').scrollTop=top;
}

function settingsGroup(...rows) {
  const group=el('div','settings-group');group.append(...rows);return group;
}
function settingsLink(image,title,note,value,action,end='right') {
  const item=row(image,title,note,action);
  if(value) item.append(el('span','setting-value',value));
  item.append(icon(end));return item;
}
function settingsPageLink(view,image,note,value) {
  const item=settingsLink(image,SETTINGS_PAGES[view].title(),note,value,()=>showSettings(view));
  item.dataset.view=view;return item;
}
const settingsNote=text=>el('p','settings-note',text);
const settingsCaption=text=>el('h2','caption',text);

function cursorState() {
  const s=cursorAuthSnapshot;
  if(!s?.sdkReady) return 'Not set up';
  return s.usesApiKey?'Uses an API key':s.inFlow?'Signing in…':s.signedIn?'Signed in':'Not signed in';
}
const claudeLabel=()=>claudeWork?.stage?'Setting up…':!claudeState?'':!claudeState.installed?'Not set up':claudeState.signedIn===false?'Not signed in':'Ready';
// The bridge doesn't report Antigravity's account, so use what its model list showed.
function antigravityState() {
  if(agyLogin) return 'Signing in…';
  const entry=catalog.antigravity;
  return entry?.models?'Signed in':/not signed in/i.test(entry?.error || '')?'Not signed in':'';
}
// Like Antigravity, use what the model list showed.
function codexState() {
  if(codexLogin) return 'Signing in…';
  const entry=catalog.codex;
  return entry?.models?'Signed in':/not signed in/i.test(entry?.error || '')?'Not signed in':'';
}
// What stops you from working, each with the action that fixes it.
function settingsTodo() {
  const todo=[];
  if(standalone()) {
    if(!provider) todo.push(['Connect a model provider to send tasks','Connect',manageProvider]);
    return todo;
  }
  for(const [id,state] of [['cursor',cursorState()],['codex',codexState()],['antigravity',antigravityState()]]) {
    const waiting=state==='Signing in…';
    if(waiting || state==='Not signed in')
      todo.push([`${waiting?'Finish signing in':'Sign in'} to ${HARNESSES[id]}`,waiting?'Continue':'Sign in',()=>showSettings(id)]);
  }
  return todo;
}
function settingsTodoCard() {
  const todo=settingsTodo();if(!todo.length) return [];
  const card=el('section','settings-todo'),title=el('h2');
  title.append(icon('warningIcon'),`${todo.length} ${todo.length===1?'thing':'things'} to finish`);card.append(title);
  for(const [text,label,action] of todo) {
    const line=el('div','line'),fix=button(label,action,'');
    fix.setAttribute('aria-label',`${label}: ${text}`);line.append(el('span','',text),fix);card.append(line);
  }
  return [card];
}

const SETTINGS_PAGES={
  runtime:{title:()=>embedded?'Runtime':'Termux connection',render() {
    const nodes=[];
    if(embedded) {
      const mode=runtimeMode();
      nodes.push(settingsGroup(
        row('layers','Bundled tools','Works out of the box, with a private Projects folder and in-app sign-in. Runs Pi only.',()=>chooseRuntime('bundled'),mode==='bundled'),
        row('terminal','Termux','Uses your own tools, folders and logins. Runs every agent.',()=>chooseRuntime('termux'),mode==='termux')),
      settingsNote('Switching clears your thread and project lists. Your files stay on this phone.'));
    }
    if(termuxRuntime()) {
      const leave=row('cross','Disconnect','Stops agents in all threads.',confirmDisconnect);
      leave.classList.add('danger');nodes.push(settingsGroup(leave));
    }
    return nodes;
  }},
  agents:{title:()=>'Agents',render() {
    const termux=termuxRuntime();
    const rows=Object.entries(HARNESSES).map(([id,name])=>{
      const mark=harnessMark(id);
      if(id==='pi') return standalone()?settingsLink(mark,name,'Uses your model provider',provider || 'Not connected',manageProvider):
        plainRow(mark,name,'Uses your Pi login in Termux');
      if(!termux) return plainRow(mark,name,'Needs the Termux runtime');
      if(!SETTINGS_PAGES[id]) return plainRow(mark,name,harnessNotes[id]);
      return settingsPageLink(id,mark,'',id==='cursor'?cursorState():id==='claude'?claudeLabel():id==='codex'?codexState():antigravityState());
    });
    return [settingsGroup(...rows),settingsNote(termux?'Choose an agent when you start a thread.':'To use more agents, switch to Termux in Runtime.')];
  }},
  claude:{title:()=>'Claude',parent:'agents',render() {
    const steps=claudeSteps();
    if(steps) return steps;
    if(!claudeState) return [el('p','','Checking Claude…')];
    const nodes=[settingsGroup(plainRow(harnessMark('claude'),'Claude','Signed in through Termux',claudeState.version || ''))];
    // One you installed yourself updates its own way.
    if(claudeState.managed) nodes.push(button('Check for updates',setUpClaude),settingsNote('Claude can’t update itself in Termux, so Sonic does it.'));
    return nodes;
  }},
  cursor:{title:()=>'Cursor',parent:'agents',render:()=>cursorAuthSnapshot?.sdkReady?[cursorAuthNote(),...cursorAuthActions()]:
    [el('p','','To set up Cursor, choose it when you start a thread.')]},
  codex:{title:()=>'Codex',parent:'agents',render() {
    const state=codexState();
    return [...(state==='Signed in'?[el('p','','Codex is ready. It shares its sign-in with `codex` in Termux.')]:codexSignIn()),
      ...(codexLogin || state==='Not signed in'?[]:[button('Sign out of Codex',()=>codexAuth('logout'),'secondary danger')])];
  }},
  antigravity:{title:()=>'Antigravity',parent:'agents',render() {
    const state=antigravityState();
    return [...(state==='Signed in'?[el('p','','You’re signed in to Antigravity.')]:agySignIn()),
      ...(agyLogin || state==='Not signed in'?[]:[button('Sign out of Antigravity',()=>agyAuth('logout'),'secondary danger')])];
  }},
  approvals:{title:()=>'Approvals',render:()=>[
    el('p','','What agents can do in new threads without asking.'),
    settingsGroup(...approvalRows(Object.keys(APPROVALS).filter(id=>id!=='auto' || termuxRuntime()),defaultApprovals(),
      mode=>{store('approvals',mode);refreshSettings('approvals');}).children),
    settingsNote((termuxRuntime()?'Only Claude has Auto. Other agents use Accept edits instead. ':'')+
      'Change an open thread with the button beside its context ring. Threads you’ve already started keep their own setting.')]},
  usage:{title:()=>'Usage',render:()=>usagePage()},
  appearance:{title:()=>'Appearance',render:()=>appearancePage()},
  privacy:{title:()=>'Privacy and access',render:()=>[
    settingsGroup(settingsLink('shield','App permissions','Opens Android settings','',()=>Device.settings(),'external')),
    settingsCaption('Project access'),settingsNote(accessNote),...(standalone()?[settingsNote(storageNote)]:[]),
    settingsCaption('What leaves your phone'),settingsNote('Your prompts, relevant code and attachments go to the AI provider you choose.')]}
};
// For facts with nothing to open.
function plainRow(image,title,note,value) {
  const item=el('div','row line'),label=el('span','',title);
  if(note) label.append(el('small','',note));
  item.append(typeof image==='string'?icon(image):image,label);
  if(value) item.append(el('span','setting-value',value));
  return item;
}
const appVersion=()=>document.querySelector('.build-tag').textContent.replace(/^Sonic\s+/,'');
const notificationRow=()=>settingsLink('bellIcon','Notifications','Opens Android settings','',()=>Device.settings(),'external');
function keepAwakeRow() {
  const item=row('bellIcon','Keep awake during tasks','Uses more battery while an agent works',()=>{
    const on=item.getAttribute('aria-checked')!=='true';
    Device.setKeepAwake(on);item.setAttribute('aria-checked',String(on));
  });
  item.setAttribute('role','switch');item.setAttribute('aria-checked',String(Device.keepAwake()));
  item.append(el('span','switch'));return item;
}
const reportRow=()=>settingsLink('help','Diagnostic report','Preview before sharing','',()=>Device.diagnostics(),'external');
function settingsHub() {
  const theme=appearance[0].toUpperCase()+appearance.slice(1);
  const appearanceNote=codeTheme==='sonic'?theme:`${theme} · ${CODE_THEMES[codeTheme]}`;
  return [...settingsTodoCard(),
    settingsCaption('Workspace'),settingsGroup(
      settingsPageLink('runtime','terminal','',termuxRuntime()?'Termux':'Bundled tools'),
      ...(standalone()?[settingsLink('layers','Model provider','',provider || 'Not connected',manageProvider)]:[]),
      settingsPageLink('agents','promptIcon'),settingsPageLink('approvals','shield','',APPROVALS[defaultApprovals()][0]),settingsPageLink('usage','chartIcon')),
    settingsCaption('App'),settingsGroup(settingsPageLink('appearance','appearance','',appearanceNote),notificationRow(),keepAwakeRow()),
    settingsCaption('About'),settingsGroup(settingsPageLink('privacy','shield'),reportRow(),plainRow('help','Version','',appVersion()))];
}
// Each match opens the page that holds the setting.
function settingsMatches(query) {
  const open=view=>()=>showSettings(view),termux=termuxRuntime();
  const index=[[SETTINGS_PAGES.runtime.title(),'runtime bundled tools termux connection disconnect',open('runtime')],
    ...(standalone()?[['Model provider','api key account sign in out login',manageProvider]]:[]),
    ...Object.entries(HARNESSES).map(([id,name])=>[name,'agent harness account sign in out',open(termux && SETTINGS_PAGES[id]?id:'agents')]),
    ['Approvals','permissions ask accept edits auto full access yolo commands',open('approvals')],
    ['Usage','tokens cost price spend stats sessions models limits quota plan reset',open('usage')],
    ['Theme','appearance dark light system color colour',open('appearance')],
    ['Code theme','syntax highlight github vscode tokyo night one atom catppuccin dracula editor',open('appearance')],
    ['Code size and wrap','font text smaller bigger long lines editor',open('appearance')],
    ['Notifications','alerts permissions',()=>Device.settings()],
    ['Keep awake during tasks','wake lock battery sleep screen off background',open('')],
    ['Diagnostic report','crash log error bug share support',()=>Device.diagnostics()],
    ['App permissions','privacy android notifications',open('privacy')],
    ['Project access','privacy files folders data',open('privacy')]];
  return index.filter(([title,words])=>`${title} ${words}`.toLowerCase().includes(query));
}
function renderSettings() {
  const root=$('preferences').querySelector('.page'),bar=el('header'),back=button('',backSettings,'settings-back');
  const shown=SETTINGS_PAGES[settingsView];
  back.setAttribute('aria-label',settingsView?'Back':'Close settings');back.append(icon('right'));bar.append(back);
  const body=el('div','settings-body');settingsFill=null;
  $('preferences').dataset.page=settingsView;
  if(shown) {
    body.append(...shown.render());
    root.replaceChildren(bar,el('h1','',shown.title()),body);return;
  }
  const wrap=el('label','search-field'),field=el('input');
  field.type='search';field.enterKeyHint='search';field.autocapitalize='off';field.spellcheck=false;
  field.placeholder='Search settings';field.setAttribute('aria-label','Search settings');field.value=settingsQuery;
  settingsFill=()=>{
    const query=settingsQuery.trim().toLowerCase();
    if(!query) {body.replaceChildren(...settingsHub());return;}
    const found=settingsMatches(query);
    body.replaceChildren(found.length?settingsGroup(...found.map(([title,,action])=>settingsLink('search',title,'','',action))):
      settingsNote('No settings found. Try another search.'));
  };
  field.oninput=()=>{settingsQuery=field.value;settingsFill();};
  wrap.append(icon('search'),field);settingsFill();
  root.replaceChildren(bar,el('h1','','Settings'),wrap,body);
}
function settingsConfirm(title,text,label,action,cls) {
  modal('confirm',title);
  panel.append(el('p','',text),button(label,()=>{close();action();},cls),button('Cancel',close));
}
function confirmDisconnect() {
  settingsConfirm('Disconnect from Termux?','This closes the connection and stops agents in all threads.','Disconnect',disconnect,'secondary danger');
}

// Appearance: a large sample of where code shows up, with the controls in a tray under it.
let sampleView='Editor';
const SAMPLE=['// Ships the build','async function deploy(app) {','  const port = 8080;','  return app.start(`:${port}`);','}'];
function sampleLine(text,number,change='') {
  const line=el('div',`sample-line ${change}`),body=el('span');
  paintCode(body,text,'javascript');
  line.append(el('span','sample-number',String(number)),body);return line;
}
function sampleNodes(view) {
  if(view==='Chat') {
    const answer=el('div','answer'),box=el('div','block'),bar=el('div','line'),pre=el('pre','code');
    paintCode(pre,SAMPLE.join('\n'),'javascript');
    bar.append(el('small','','javascript'));box.append(bar,pre);
    answer.append('The deploy script now uses port 8080:',box);
    return [el('p','sample-said','Use port 8080 for deploys.'),answer];
  }
  if(view==='Editor') return [el('small','sample-file','deploy.js'),
    ...[...SAMPLE,'','export default deploy;'].map((text,i)=>sampleLine(text,i+1))];
  return [el('small','sample-file','deploy.js  +1 −1'),sampleLine(SAMPLE[0],1),sampleLine(SAMPLE[1],2),
    sampleLine('  const port = 3000;',3,'gone'),sampleLine(SAMPLE[2],3,'added'),sampleLine(SAMPLE[3],4),sampleLine(SAMPLE[4],5)];
}
function press(node,on) {node.classList.toggle('selected',on);node.setAttribute('aria-pressed',String(on));}
// Controls repaint in place, so the theme row keeps its scroll position and focus.
function appearancePage() {
  const views=el('div','line appearance-segments'),sample=el('div','code-sample');
  views.setAttribute('role','group');views.setAttribute('aria-label','Preview');
  const show=view=>{
    sampleView=view;sample.dataset.view=view;sample.replaceChildren(...sampleNodes(view));
    for(const b of views.children) press(b,b.textContent===view);
  };
  for(const view of ['Chat','Editor','Diff']) views.append(button(view,()=>show(view),''));
  show(sampleView);

  const themes=el('div','code-themes');
  themes.setAttribute('role','group');themes.setAttribute('aria-label','Code theme');
  for(const [id,label] of Object.entries(CODE_THEMES)) {
    const option=button('',()=>{
      codeTheme=id;store('codeTheme',id);applyCodeTheme();
      for(const b of themes.children) press(b,b===option);
    },''),orb=el('span','theme-orb');
    orb.dataset.codeTheme=id;orb.append(el('i'),el('i'),el('i'));
    option.append(orb,el('small','',label));press(option,id===codeTheme);themes.append(option);
  }

  const mode=appearanceOptions();mode.className='line appearance appearance-segments';

  const tools=el('div','line code-tools'),size=el('output','',String(codeSize));
  const smaller=button('A−',()=>resize(-1),''),bigger=button('A+',()=>resize(1),'');
  smaller.setAttribute('aria-label','Smaller code');bigger.setAttribute('aria-label','Larger code');
  function resize(step) {
    codeSize=Math.min(CODE_SIZES.max,Math.max(CODE_SIZES.min,codeSize+step));
    store('codeSize',String(codeSize));applyCodeStyle();paintSize();
  }
  function paintSize() {size.textContent=String(codeSize);smaller.disabled=codeSize===CODE_SIZES.min;bigger.disabled=codeSize===CODE_SIZES.max;}
  paintSize();
  const wrap=button('Wrap lines',()=>{
    const on=localStorage.getItem('wrapCode')!=='1';store('wrapCode',on?'1':'');applyCodeStyle();press(wrap,on);
  },'code-wrap');
  press(wrap,localStorage.getItem('wrapCode')==='1');
  tools.append(smaller,size,bigger,wrap);

  requestAnimationFrame(()=>themes.querySelector('.selected')?.scrollIntoView?.({inline:'center',block:'nearest'}));
  return [views,sample,themes,mode,tools];
}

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
  if(view==='usage') requestUsage();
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
// What stops you from working, each with the action that fixes it.
function settingsTodo() {
  const todo=[];
  if(standalone()) {
    if(!provider) todo.push(['Connect a model provider to send tasks','Connect',manageProvider]);
    return todo;
  }
  for(const [id,state] of [['cursor',cursorState()],['antigravity',antigravityState()]]) {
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
      return settingsPageLink(id,mark,'',id==='cursor'?cursorState():id==='claude'?claudeLabel():antigravityState());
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
      'Change an open thread from its ⋯ menu. Threads you’ve already started keep their own setting.')]},
  usage:{title:()=>'Usage',render:()=>usagePage()},
  appearance:{title:()=>'Appearance',render:()=>[
    settingsCaption('Theme'),appearanceOptions(),settingsNote('System follows your phone’s light or dark theme.'),
    settingsCaption('Code'),codeThemeOptions(),codePreview(),settingsNote('Colors for the file editor and fenced code in chat.')]},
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
function settingsHub() {
  const theme=appearance[0].toUpperCase()+appearance.slice(1);
  const appearanceNote=codeTheme==='sonic'?theme:`${theme} · ${CODE_THEMES[codeTheme]}`;
  return [...settingsTodoCard(),
    settingsCaption('Workspace'),settingsGroup(
      settingsPageLink('runtime','terminal','',termuxRuntime()?'Termux':'Bundled tools'),
      ...(standalone()?[settingsLink('layers','Model provider','',provider || 'Not connected',manageProvider)]:[]),
      settingsPageLink('agents','promptIcon'),settingsPageLink('approvals','shield','',APPROVALS[defaultApprovals()][0]),settingsPageLink('usage','chartIcon')),
    settingsCaption('App'),settingsGroup(settingsPageLink('appearance','appearance','',appearanceNote),notificationRow()),
    settingsCaption('About'),settingsGroup(settingsPageLink('privacy','shield'),plainRow('help','Version','',appVersion()))];
}
// Each match opens the page that holds the setting.
function settingsMatches(query) {
  const open=view=>()=>showSettings(view),termux=termuxRuntime();
  const index=[[SETTINGS_PAGES.runtime.title(),'runtime bundled tools termux connection disconnect',open('runtime')],
    ...(standalone()?[['Model provider','api key account sign in out login',manageProvider]]:[]),
    ...Object.entries(HARNESSES).map(([id,name])=>[name,'agent harness account sign in out',open(termux && SETTINGS_PAGES[id]?id:'agents')]),
    ['Approvals','permissions ask accept edits auto full access yolo commands',open('approvals')],
    ['Usage','tokens cost price spend stats sessions models',open('usage')],
    ['Theme','appearance dark light system color colour',open('appearance')],
    ['Code theme','syntax highlight github vscode tokyo night one atom catppuccin dracula editor',open('appearance')],
    ['Notifications','alerts permissions',()=>Device.settings()],
    ['App permissions','privacy android notifications',open('privacy')],
    ['Project access','privacy files folders data',open('privacy')]];
  return index.filter(([title,words])=>`${title} ${words}`.toLowerCase().includes(query));
}
function renderSettings() {
  const root=$('preferences').querySelector('.page'),bar=el('header'),back=button('',backSettings,'settings-back');
  const shown=SETTINGS_PAGES[settingsView];
  back.setAttribute('aria-label',settingsView?'Back':'Close settings');back.append(icon('right'));bar.append(back);
  const body=el('div','settings-body');settingsFill=null;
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

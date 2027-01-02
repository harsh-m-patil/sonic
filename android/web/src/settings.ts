'use strict';
// A full page over the Inbox or a thread: a searchable hub, then one page per topic.
let settingsView='',settingsQuery='',settingsFrom: PageMark | null=null,settingsFill: (()=>unknown) | null=null;
const settingsOpen=()=>!$('preferences').hidden;
// A page that covers the Inbox or a thread goes back to it, at the same place.
const pageScroller=(from: {chat?: boolean})=>from.chat?scroller:$('projects').querySelector('main')!;
function leavingPage(): PageMark {
  const from: PageMark={chat:!$('chat').hidden,repo:!$('repo').hidden,files:filesOpen(),changes:changesOpen(),folder:sheet==='workspace'?projectShown:''};
  from.top=(from.repo?$('repo'):from.files?$('filesList'):from.changes?$('gitList'):pageScroller(from)).scrollTop;return from;
}
function returnToPage(from: PageMark) {
  if(from.repo) {page('repo');$('repo').scrollTop=from.top!;}
  else if(from.files && !from.chat) {page('files');$('filesList').scrollTop=from.top!;refreshFiles();}
  else if(from.changes && !from.chat) {page('git');$('gitList').scrollTop=from.top!;refreshChanges();}
  else if(from.chat && current) {
    page('chat');
    if(!isBusy() && isReady()) setRun(current.session); // Seen now, so not news.
    if(following) scroll();else scroller.scrollTop=from.top!;
  } else {
    projects();pageScroller({}).scrollTop=from.top!;
  }
  if(from.folder) showWorkspace(from.folder);
}

function openSettings() {
  settingsFrom=leavingPage();
  settingsQuery='';close();page('preferences');showSettings('');
  if(termuxRuntime() && !agentOff('cursor')) rpc('cursor_auth_status');
}
const closeSettings=()=>returnToPage(settingsFrom!);
function backSettings() {
  if(!settingsView) return closeSettings();
  const left=settingsView;
  showSettings(SETTINGS_PAGES[left]!.parent || '');
  $('preferences').querySelector<HTMLElement>(`[data-view="${left}"]`)?.focus({preventScroll:true});
}
function showSettings(view: string) {
  settingsView=view;
  if(view==='usage') {requestUsage();requestLimits();} // First, so the page opens with the last numbers.
  renderSettings();
  if((view==='agents' || view==='claude') && termuxRuntime() && !agentOff('claude') && !claudeWork?.stage) rpc('claude_setup',{action:'status'});
  if(view==='agents' || SETTINGS_PAGES[view]?.parent==='agents') checkAgents();
  if(view==='github') githubAccount();
  $('preferences').scrollTop=0;
  $('preferences').querySelector('button')!.focus({preventScroll:true});
}
// Sign-in progress arrives while a page is open. Redraw only pages that show it.
function refreshSettings(harness: string) {
  if(!settingsOpen()) return;
  if(!settingsView) return settingsFill!();
  if(settingsView!=='agents' && settingsView!==harness) return;
  const top=$('preferences').scrollTop;
  renderSettings();$('preferences').scrollTop=top;
}

function settingsGroup(...rows: (Node | string)[]) {
  const group=el('div','settings-group');group.append(...rows);return group;
}
function settingsLink(image: string | Node,title: string,note: string | Node,value: string,action: ()=>unknown,end='right') {
  const item=row(image,title,note,action);
  if(value) item.append(el('span','setting-value',value));
  item.append(icon(end));return item;
}
function settingsPageLink(view: string,image: string | Node,note?: string,value='') {
  const item=settingsLink(image,SETTINGS_PAGES[view]!.title(),note!,value,()=>showSettings(view));
  item.dataset.view=view;return item;
}
const settingsNote=(text: string)=>el('p','settings-note',text);
const settingsCaption=(text: string)=>el('h2','caption',text);

// What the Agents list says about each one.
function agentStatus(id: string) {
  if(id==='cursor' && cursorAuthSnapshot?.inFlow || id==='codex' && codexLogin || id==='antigravity' && agyLogin) return 'Signing in…';
  if(id==='claude' && claudeWork?.stage) return 'Setting up…';
  if(agentOff(id)) return 'Off';
  const state=agentState(id);
  if(id==='cursor' && state==='ready' && cursorAuthSnapshot?.usesApiKey) return 'Uses an API key';
  if(state==='ready') return ['cursor','codex','antigravity'].includes(id)?'Signed in':'Ready';
  return {signed_out:'Not signed in',missing:'Not set up'}[state as 'missing'] || 'Checking…';
}
// Listing models is what installs most agents.
function installAgent(id: string) {
  delete catalog[id];loadHarness(id);refreshSettings(id);
}
// What an agent still needs, shown in Settings and on first run.
function agentSetup(id: string) {
  const box=el('div','picker-setup'),entry=catalog[id],name=HARNESSES[id];
  if(id==='pi' && standalone() && !provider) {
    box.append(el('p','','Connect a model provider to use Pi Durable.'),button('Sign in or add API key',manageProvider,'primary'));
    return box;
  }
  const claude=id==='claude' && claudeSteps();
  if(claude) {box.append(...claude);return box;}
  if(harnessWork[id] && !entry?.models && !(id==='codex' && codexLogin) && !(id==='antigravity' && agyLogin)) {
    box.append(progressBar(id,harnessWork[id]!));return box;
  }
  if(id==='cursor' && cursorAuthSnapshot?.sdkReady && !cursorAuthSnapshot.signedIn) {
    const [start,...rest]=cursorAuthActions();
    start!.hidden=!!cursorAuthSnapshot.inFlow;
    box.append(cursorAuthNote(),start!,...rest);return box;
  }
  if(id==='antigravity' && (agyLogin || /not signed in/.test(entry?.error || ''))) {box.append(...agySignIn());return box;}
  if(id==='codex' && (codexLogin || /not signed in/.test(entry?.error || ''))) {box.append(...codexSignIn());return box;}
  if(entry?.error) {
    box.append(el('p','error',entry.error),button('Try again',()=>installAgent(id)));return box;
  }
  if(!entry?.models) {
    box.append(el('p','','Loading models…'));
    if(id!=='pi') box.append(el('p','picker-note',`The first time, Sonic may need to download ${name}. This can take a few minutes.`));
    return box;
  }
  if(!entry.models.length) {
    box.append(el('p','',id==='pi'?(standalone()?'No models available. Try reconnecting your provider.':
      'No models from Pi yet. In Termux run pi, use /login, then reconnect Sonic.'):
      id==='cursor'?'Cursor returned no models for this account.':
      id==='claude'?'Claude returned no models. Run claude in Termux and check your sign-in.':
      id==='codex'?'Codex returned no models for this account.':
      id==='antigravity'?'Antigravity returned no models for this account.':'No models yet. Set up a model provider with the OpenCode CLI.'));
    box.append(id==='pi' && standalone()?button('Manage providers',manageProvider):button('Try again',()=>installAgent(id)));
    return box;
  }
  return null;
}
// An agent that is off isn't checked, so there is nothing else to say about it.
const agentOffPage=(id: string)=>[el('p','',HARNESSES[id]+' is off. Sonic doesn’t start it or check on it.'),
  button('Turn on '+HARNESSES[id],()=>{switchAgent(id,true);showSettings(id);},'primary')];
// One agent's page: set it up, sign in, or sign out.
function agentPage(id: string) {
  const state=agentState(id),name=HARNESSES[id];
  const signOut=(action: ()=>unknown)=>button('Sign out of '+name,action,'secondary danger');
  const again=button('Check again',()=>{delete catalog[id];checkAgents();});
  if(agentOff(id)) return agentOffPage(id);
  if(!state) return [el('p','',`Checking ${name}…`),again];
  if(id==='cursor' && cursorAuthSnapshot?.sdkReady) return [cursorAuthNote(),...cursorAuthActions()];
  if(id==='codex') return codexLogin || state!=='ready'?codexSignIn():
    [el('p','','Codex is ready. It shares its sign-in with codex in Termux.'),signOut(()=>codexAuth('logout'))];
  if(id==='antigravity') return agyLogin || state!=='ready'?agySignIn():
    [el('p','','You’re signed in to Antigravity.'),signOut(()=>agyAuth('logout'))];
  if(id==='pi') return state==='ready'?[el('p','','Pi is ready. It uses your Pi login in Termux.')]:
    [el('p','','In Termux, type /login and choose an account.'),button('Open Pi',()=>signInTermux('pi'),'primary'),again];
  if(id==='opencode' && state==='ready') return [el('p','','OpenCode is ready. Connect more model providers inside OpenCode.'),
    button('Open OpenCode',()=>signInTermux('opencode'),'secondary')];
  if(catalog[id]) return [agentSetup(id) || el('p','',`${name} is ready.`)];
  return [el('p','',`Sonic downloads ${name} into Termux. This can take a few minutes.`),button('Set up '+name,()=>installAgent(id),'primary')];
}

// What stops you from working, each with the action that fixes it.
function settingsTodo() {
  const todo: [text: string, label: string, action: ()=>unknown][]=[];
  if(standalone()) {
    if(!provider) todo.push(['Connect a model provider to send tasks','Connect',manageProvider]);
    return todo;
  }
  for(const id of ['cursor','codex','antigravity']) {
    const state=agentStatus(id),waiting=state==='Signing in…';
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

const SETTINGS_PAGES: Record<string, {title(): string; render(): (Node | string)[]; parent?: string}>={
  runtime:{title:()=>embedded?'Runtime':'Termux connection',render() {
    const nodes: Node[]=[];
    if(embedded) {
      const mode=runtimeMode();
      nodes.push(settingsGroup(
        row('layers','Bundled tools','Works out of the box, with a private Projects folder and in-app sign-in. Runs Pi only.',()=>chooseRuntime('bundled'),mode==='bundled'),
        row('terminal','Termux','Uses your own tools, folders and logins. Runs every agent.',()=>chooseRuntime('termux'),mode==='termux')),
      settingsNote('Switching clears thread and project lists. Files stay.'));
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
      if(id==='pi' && standalone()) return settingsLink(mark,name,'Uses your model provider',provider || 'Not connected',manageProvider);
      if(!termux) return plainRow(mark,name,'Needs the Termux runtime');
      return agentRow(id,settingsPageLink(id,mark,'',agentStatus(id)));
    });
    return [settingsGroup(...rows),settingsNote(termux?'An agent that is off isn’t used by threads, subagents or routines. Turning it off doesn’t sign it out.':'To use more agents, switch to Termux in Runtime.')];
  }},
  claude:{title:()=>'Claude',parent:'agents',render() {
    if(agentOff('claude')) return agentOffPage('claude');
    const steps=claudeSteps();
    if(steps) return steps;
    if(!claudeState) return [el('p','','Checking Claude…')];
    const nodes: Node[]=[settingsGroup(plainRow(harnessMark('claude'),'Claude','Signed in through Termux',claudeState.version || ''))];
    // One you installed yourself updates its own way.
    if(claudeState.managed) nodes.push(button('Check for updates',setUpClaude));
    return nodes;
  }},
  ...Object.fromEntries(['pi','cursor','opencode','codex','antigravity'].map(id=>
    [id,{title:()=>HARNESSES[id]!,parent:'agents',render:()=>agentPage(id)}])),
  approvals:{title:()=>'Approvals',render:()=>[
    el('p','','What agents can do in new threads without asking.'),
    settingsGroup(...approvalRows(Object.keys(APPROVALS).filter(id=>id!=='auto' || termuxRuntime()),defaultApprovals(),
      mode=>{store('approvals',mode);refreshSettings('approvals');}).children),
    ...(termuxRuntime()?[settingsNote('Only Claude has Auto. Others use Accept edits.')]:[])]},
  github:{title:()=>'GitHub',render:()=>githubPage()},
  usage:{title:()=>'Usage',render:()=>usagePage()},
  widgets:{title:()=>'Widgets',render:()=>widgetsPage()},
  appearance:{title:()=>'Appearance',render:()=>appearancePage()},
  voice:{title:()=>'Voice input',render:()=>voicePage()},
  voiceLanguages:{title:()=>'Language',parent:'voice',render:()=>voiceLanguagesPage()},
  privacy:{title:()=>'Privacy and access',render:()=>[
    settingsGroup(settingsLink('shield','App permissions','Opens Android settings','',()=>Device.settings(),'external')),
    settingsCaption('Project access'),settingsNote(accessNote),...(standalone()?[settingsNote(storageNote)]:[]),
    settingsCaption('What leaves your phone'),settingsNote('Prompts, relevant code and attachments go to your AI provider.'),
    settingsNote(updatesOn()?'Once a day Sonic asks GitHub for its latest version. Turn this off under About.':'Sonic asks GitHub for its latest version only when you tap Version.'),
    ...(speechOnPhone()?[settingsNote(dictatesHere()?'Dictation is recognized on this phone. Recordings aren’t saved or sent.':'Dictation uses your phone’s speech app, which may send recordings to its maker.')]:[])]}
};
// Its page, then the switch. Turning on one that isn't ready opens the page to finish.
function agentRow(id: string,link: Node) {
  const line=el('div','agent-row'),on=agentOn(id);
  const toggle=button('',()=>{
    switchAgent(id,!on);
    if(!on && agentState(id)!=='ready') return showSettings(id);
    refreshSettings('agents');
    $('preferences').querySelector<HTMLElement>(`[data-agent="${id}"]`)?.focus({preventScroll:true});
  },'agent-switch');
  toggle.dataset.agent=id;toggle.setAttribute('role','switch');toggle.setAttribute('aria-checked',String(on));
  toggle.setAttribute('aria-label',HARNESSES[id]!);toggle.append(el('span','switch'));
  line.append(link,toggle);return line;
}
// For facts with nothing to open.
function plainRow(image: string | Node,title: string,note: string,value='') {
  const item=el('div','row line'),label=el('span','',title);
  if(note) label.append(el('small','',note));
  item.append(typeof image==='string'?icon(image):image,label);
  if(value) item.append(el('span','setting-value',value));
  return item;
}
const appVersion=()=>document.querySelector('.build-tag')!.textContent!.replace(/^Sonic\s+/,'');
const notificationRow=()=>settingsLink('bellIcon','Notifications','Opens Android settings','',()=>Device.settings(),'external');
function keepAwakeRow() {
  const item=row('bellIcon','Keep awake during tasks','Uses more battery while an agent works',()=>{
    const on=item.getAttribute('aria-checked')!=='true';
    Device.setKeepAwake(on);item.setAttribute('aria-checked',String(on));
  });
  item.setAttribute('role','switch');item.setAttribute('aria-checked',String(Device.keepAwake()));
  item.append(el('span','switch'));return item;
}
// Claude and Codex only. Off stops the runtime asking Codex, so it costs nothing.
const suggestionsOn=()=>localStorage.getItem('suggestions')!=='0';
function suggestionsRow() {
  const item=row('insert','Suggest next message','Claude and Codex. Uses some extra of your plan.',()=>{
    const on=!suggestionsOn();
    store('suggestions',on?'':'0');item.setAttribute('aria-checked',String(on));
    rpc('suggestions',{on});
    if(!on) {followUp='';resize();}
  });
  item.setAttribute('role','switch');item.setAttribute('aria-checked',String(suggestionsOn()));
  item.append(el('span','switch'));return item;
}
const openRoutines=()=>loadRoutines().length?showRoutines():routineForm();
const routinesRow=()=>settingsLink('clock','Routines','',String(loadRoutines().length || 'None'),openRoutines);
const reportRow=()=>settingsLink('help','Diagnostic report','Preview before sharing','',()=>Device.diagnostics(),'external');
function settingsHub() {
  const theme=appearance[0].toUpperCase()+appearance.slice(1);
  const appearanceNote=codeTheme==='sonic'?theme:`${theme} · ${CODE_THEMES[codeTheme]}`;
  return [...settingsTodoCard(),
    settingsCaption('Workspace'),settingsGroup(
      settingsPageLink('runtime','terminal','',termuxRuntime()?'Termux':'Bundled tools'),
      ...(standalone()?[settingsLink('layers','Model provider','',provider || 'Not connected',manageProvider)]:[]),
      settingsPageLink('agents','promptIcon'),settingsPageLink('approvals','shield','',APPROVALS[defaultApprovals()]![0]),
      ...(termuxRuntime()?[suggestionsRow()]:[]),...(globalThis.Device?.routines?[routinesRow()]:[]),
      settingsPageLink('github','provider-github','',githubStatus()),settingsPageLink('usage','chartIcon'),...(globalThis.Device?.customWidgets?[settingsPageLink('widgets','panel','',String(customWidgets().length || ''))]:[])),
    settingsCaption('App'),settingsGroup(...(speechOnPhone()?[settingsPageLink('voice','mic','',voiceSummary())]:[]),settingsPageLink('appearance','appearance','',appearanceNote),notificationRow(),keepAwakeRow()),
    settingsCaption('About'),settingsGroup(settingsPageLink('privacy','shield'),reportRow(),versionRow(),updatesRow())];
}
// Each match opens the page that holds the setting.
function settingsMatches(query: string) {
  const open=(view: string)=>()=>showSettings(view),termux=termuxRuntime();
  const index: SettingMatch[]=[[SETTINGS_PAGES.runtime!.title(),'runtime bundled tools termux connection disconnect',open('runtime')],
    ...(standalone()?[['Model provider','api key account sign in out login',manageProvider] as SettingMatch]:[]),
    ...Object.entries(HARNESSES).map(([id,name])=>[name,'agent harness account sign in out',open(termux && SETTINGS_PAGES[id]?id:'agents')] as SettingMatch),
    ['Approvals','permissions ask accept edits auto full access yolo commands',open('approvals')],
    ...(termux?[['Suggest next message','prompt suggestions ghost text autocomplete prediction follow up',open('')] as SettingMatch]:[]),
    ...(globalThis.Device?.routines?[['Routines','schedule scheduled cron recurring automation',openRoutines] as SettingMatch]:[]),
    ['GitHub','token account pull requests issues gh source control',open('github')],
    ['Usage','tokens cost price spend stats sessions models limits quota plan reset',open('usage')],
    ...(globalThis.Device?.customWidgets?[['Widgets','home screen custom agent launcher',open('widgets')] as SettingMatch]:[]),
    ...(speechOnPhone()?[['Voice input','dictation microphone speech recognition offline language tinyasr download',open('voice')] as SettingMatch]:[]),
    ['Theme','appearance dark light system color colour',open('appearance')],
    ['Code theme','syntax highlight github vscode tokyo night one atom catppuccin dracula editor',open('appearance')],
    ['Code size and wrap','font text smaller bigger long lines editor',open('appearance')],
    ['Notifications','alerts permissions',()=>Device.settings()],
    ['Keep awake during tasks','wake lock battery sleep screen off background',open('')],
    ['Updates','version new release download upgrade',open('')],
    ['Diagnostic report','crash log error bug share support',()=>Device.diagnostics()],
    ['App permissions','privacy android notifications',open('privacy')],
    ['Project access','privacy files folders data',open('privacy')]];
  return index.filter(([title,words])=>`${title} ${words}`.toLowerCase().includes(query));
}
function renderSettings() {
  const root=$('preferences').querySelector('.page')!,shown=SETTINGS_PAGES[settingsView];
  // Redrawing the same page keeps its body: a new one would replay the entrance animation.
  const kept=shown && $('preferences').dataset.page===settingsView && root.querySelector('.settings-body');
  if(kept) {kept.replaceChildren(...shown.render());return;}
  const bar=el('header'),back=button('',backSettings,'settings-back');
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
  field.oninput=()=>{settingsQuery=field.value;settingsFill!();};
  wrap.append(icon('search'),field);settingsFill();
  root.replaceChildren(bar,el('h1','','Settings'),wrap,body);
}
function settingsConfirm(title: string,text: string,label: string,action: ()=>unknown,cls: string) {
  modal('confirm',title);
  panel.append(el('p','',text),button(label,()=>{close();action();},cls),button('Cancel',close));
}
function confirmDisconnect() {
  settingsConfirm('Disconnect from Termux?','This closes the connection and stops agents in all threads.','Disconnect',disconnect,'secondary danger');
}

// Appearance: a large sample of where code shows up, with the controls in a tray under it.
let sampleView='Editor';
const SAMPLE=['// Ships the build','async function deploy(app) {','  const port = 8080;','  return app.start(`:${port}`);','}'];
function sampleLine(text: string,number: number,change='') {
  const line=el('div',`sample-line ${change}`),body=el('span');
  paintCode(body,text,'javascript');
  line.append(el('span','sample-number',String(number)),body);return line;
}
function sampleNodes(view: string) {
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
function press(node: Element,on: boolean) {node.classList.toggle('selected',on);node.setAttribute('aria-pressed',String(on));}
// Controls repaint in place, so the theme row keeps its scroll position and focus.
function appearancePage() {
  const views=el('div','line appearance-segments'),sample=el('div','code-sample');
  views.setAttribute('role','group');views.setAttribute('aria-label','Preview');
  const show=(view: string)=>{
    sampleView=view;sample.dataset.view=view;sample.replaceChildren(...sampleNodes(view));
    for(const b of Array.from(views.children)) press(b,b.textContent===view);
  };
  for(const view of ['Chat','Editor','Diff']) views.append(button(view,()=>show(view),''));
  show(sampleView);

  const themes=el('div','code-themes');
  themes.setAttribute('role','group');themes.setAttribute('aria-label','Code theme');
  for(const [id,label] of Object.entries(CODE_THEMES)) {
    const option=button('',()=>{
      codeTheme=id;store('codeTheme',id);applyCodeTheme();
      for(const b of Array.from(themes.children)) press(b,b===option);
    },''),orb=el('span','theme-orb');
    orb.dataset.codeTheme=id;orb.append(el('i'),el('i'),el('i'));
    option.append(orb,el('small','',label));press(option,id===codeTheme);themes.append(option);
  }

  const mode=appearanceOptions();mode.className='line appearance appearance-segments';

  const tools=el('div','line code-tools'),size=el('output','',String(codeSize));
  const smaller=button('A−',()=>resize(-1),''),bigger=button('A+',()=>resize(1),'');
  smaller.setAttribute('aria-label','Smaller code');bigger.setAttribute('aria-label','Larger code');
  function resize(step: number) {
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

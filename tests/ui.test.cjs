const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {parseHTML} = require('../build/test-deps/node_modules/linkedom');
const {asset} = require('../android/web/source.cjs');
const html = asset('index.html');
// As the page loads them: in its order, and each on its own. Joined into one script, a function
// would also be there for the scripts before it, which hides what breaks on the phone.
const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(([, name]) => name).filter(name => name !== 'device.js')
  .map(name => new vm.Script(asset(name), {filename: name}));
const home = '/data/data/com.termux/files/home';

// Exercise the offline WebView's message boundary without Android or a running model.
function app(threads = [], configured = false, storage, browser = {}, device = {}) {
  const {window, document} = parseHTML(html);
  const sent = [], rings = [], checks = [], copied = [], frames = [];
  const local = storage || new Map([['threads', JSON.stringify(threads)]]);
  if (configured) local.set('configured','1');
  // Every agent is set up unless a test says otherwise.
  if (!local.has('agents')) local.set('agents',JSON.stringify(Object.fromEntries(
    ['pi','cursor','opencode','claude','codex','antigravity'].map(id=>[id,'ready']))));
  const $ = id => document.getElementById(id);
  $('problem').scrollIntoView = () => {};
  const Device = {
    // The ring's background requests are kept apart from what the user asked for.
    send: line => {const request=JSON.parse(line);(['harness_status','preload','agents_off','project_icon'].includes(request.type)?checks:request.passive?rings:sent).push(request)}, copy: text => copied.push(text),
    notifications:()=>sent.push({type:'notifications'}),settings:()=>sent.push({type:'settings'}),
    html:(...args)=>sent.push({type:'nativeHTML',args}),
    diagram:(...args)=>sent.push({type:'nativeDiagram',args}),
    pickImage:epoch=>sent.push({type:'pickImage',epoch}),paste:epoch=>sent.push({type:'paste',epoch}),
    dictate:epoch=>sent.push({type:'dictate',epoch}),
    connect: () => sent.push({type:'connect'}), disconnect: () => sent.push({type:'disconnect'}),
    keepAwake:()=>true,setKeepAwake:on=>sent.push({type:'keepAwake',on}),diagnostics:()=>sent.push({type:'diagnostics'}),
    ...device
  };
  const page = vm.createContext({
    window, document, Device, crypto, WebAssembly, TextEncoder, TextDecoder, atob,
    localStorage: {getItem: key => local.get(key), setItem: (key,value) => local.set(key,value), removeItem: key => local.delete(key)},
    setTimeout: () => 1, clearTimeout() {}, matchMedia: () => ({matches:false}),
    requestAnimationFrame: cb => frames.push(cb), ...browser
  });
  for(const script of scripts) script.runInContext(page);
  while(frames.length) frames.shift()(); // The app connects after its first frame.
  function emit(kind, props={}) { window.receive({kind,...props}); }
  // New threads have no harness until the user picks a model from one.
  function choose(harness='pi',models=[{id:'local',name:'Example',provider:'example'}]) {
    $('content').querySelector(`[data-tab=${harness}]`).click();
    if(sent.at(-1).type==='harness_models') emit('harness_models',{harness,models});
    $('content').querySelector('.model-row').click();
    return sent.at(-1);
  }
  function start() {
    emit('connected',{home});
    $('browse').click();
    emit('folders',{cwd:home, parent:'/data', names:[]});
    document.querySelector('.path-open').click();
    choose();
    emit('state',{model:{id:'local',name:'Example'},level:'low'});
    emit('ready');
  }
  return {window,document,$,copied,sent,rings,checks,emit,start,choose,frames,local,run:code=>vm.runInContext(code,page)};
}

test('setup supports retry and back, including automatic reconnect',()=>{
  const {$,sent,copied,emit,window}=app([],true);
  assert.equal(sent[0].type,'connect');
  assert($('setup').classList.contains('reconnecting'));
  emit('offline',{error:'Permission needed'});
  assert.equal($('problem').textContent,'Permission needed');
  assert(!$('setup').classList.contains('reconnecting'));
  assert(!$('connect').disabled);
  assert($('connect').querySelector('svg'));
  $('install').click();
  $('content').querySelector('.block button').click();
  assert.match(copied[0],/pkg install -y nodejs git/);
  assert(window.goBack());
  assert(!$('setup').inert);
  $('copySetup').click();
  assert.match(copied[1],/allow-external-apps = true/);
  assert.equal($('copySetup').querySelector('span').textContent,'Copied');
  $('connect').click();
  emit('connected',{home});
  assert(!$('projects').hidden);
  assert.match($('recent').textContent,/No threads yet/);
});

const projects='/data/user/0/dev.pipocket.app/files/Projects';
const prefs=($,text)=>[...$('preferences').querySelectorAll('button.row')].find(b=>b.textContent.includes(text));
function standalone(provider='') {
  const native={provider,dialogs:0,actions:[]};
  const ui=app([],false,null,{}, {
    embedded:()=>true, runtime:()=>'bundled', setRuntime:()=>{}, provider:()=>native.provider, manageProvider:id=>{native.flow=id;native.dialogs++;},
    providerAction:(flow,action,item,value)=>native.actions.push({flow,action,item,value}),
    importZip:(id,name)=>native.import={id,name}, exportZip:cwd=>native.export=cwd
  });
  return {...ui,native,connect:props=>ui.emit('connected',{home:projects,...props})};
}

test('only an explicit embedded true uses native provider APIs and first-launch setup',()=>{
  const unexpected=()=>assert.fail('unexpected provider call');
  const {$,sent,start}=app([],false,null,{}, {embedded:()=>false,provider:unexpected,manageProvider:unexpected});
  assert.deepEqual(sent,[]);assert(!$('setup').hidden);assert($('copySetup'));
  start();$('ideas').querySelector('button').click();$('send').click();
  assert.equal(sent.at(-1).type,'prompt');assert($('chatProvider').hidden);
});

test('Termux runtime keeps setup steps and does not auto-connect',()=>{
  const {$,sent}=app([],false,null,{}, {embedded:()=>true,runtime:()=>'termux',setRuntime:()=>{}});
  assert.deepEqual(sent,[]);
  assert(!$('steps').hidden);assert(!$('copySetup').hidden);
  assert.match($('connect').textContent,/Connect to Termux/);
  $('disconnect').click();assert.match(prefs($,'Runtime').textContent,/Termux/);
  prefs($,'Runtime').click();assert(prefs($,'Bundled tools'));
});

test('standalone setup starts automatically, allows retry and guides key setup without blocking the inbox',()=>{
  const {$,sent,emit,connect,native,document}=standalone();
  assert.deepEqual(sent,[{type:'connect'}]);assert(!$('setup').hidden && $('connect').disabled);
  assert.match($('setupNote').textContent,/first time/);
  const shown=document.body.cloneNode(true);shown.querySelectorAll('[hidden]').forEach(node=>node.remove());
  assert.doesNotMatch(shown.textContent,/Termux|\/login/);
  assert.equal(document.querySelector('[aria-label*="Termux"]'),null);
  emit('offline',{error:'Could not unlock API key'});
  assert.match($('problem').textContent,/unlock/);assert(!$('connect').disabled);
  assert(!$('settings').hidden);$('settings').click();assert.equal(native.dialogs,1);
  $('connect').click();assert($('problem').hidden);assert.equal(sent.length,2);
  connect();assert(!$('projects').hidden && !$('providerIntro').hidden);
  assert.match($('addProvider').textContent,/Sign in.*API key/);
  $('addProvider').click();assert.equal(native.dialogs,2);
  $('disconnect').click();assert(!$('preferences').hidden);
  assert.doesNotMatch($('preferences').textContent,/Termux|Disconnect/);
  prefs($,'Model provider').click();assert.equal(native.dialogs,3);$('close').click();
  prefs($,'Privacy').click();assert.match($('preferences').textContent,/Commands and edits.*private to Sonic.*Uninstalling/);
});

test('Sonic provider sheet shows ChatGPT exchange errors and offers the separate Codex flow',()=>{
  const {$,emit,native,connect,copied,local,window}=standalone();connect();$('addProvider').click();
  const flow=native.flow,show=data=>emit('provider',{flow,...data});
  const button=text=>[...$('content').querySelectorAll('button')].find(b=>b.textContent.includes(text));
  show({action:'catalog',providers:[{id:'openai',name:'OpenAI',oauth:'Sign in with ChatGPT'},
    {id:'openai-codex',name:'OpenAI Codex',oauth:'OpenAI (ChatGPT Plus/Pro)'}]});
  button('Sign in with ChatGPT').click();
  assert.deepEqual(native.actions.at(-1),{flow,action:'login',item:'openai',value:'oauth'});
  show({action:'notify',event:{type:'auth_url',host:'auth.openai.com'}});
  show({action:'prompt',id:'q',link:true,prompt:{type:'manual_code',message:'Paste URL'}});
  assert.match($('content').textContent,/auth.openai.com/);assert.equal($('content').querySelector('input').type,'password');
  button('Open browser').click();assert.equal(native.actions.at(-1).action,'visit');
  show({action:'notify',event:{type:'progress',message:'Exchanging…'}});assert(!$('content').querySelector('input'));
  show({action:'error',reason:'exchange',status:403});assert.match($('content').textContent,/HTTP 403/);
  button('Try ChatGPT via Codex').click();assert.equal(native.actions.at(-1).item,'openai-codex');
  show({action:'prompt',id:'which',prompt:{type:'select',message:'Select',options:[{label:'Device code',id:'device_code'}]}});
  button('Device code').click();assert.equal(native.actions.at(-1).value,'device_code');
  show({action:'notify',event:{type:'device_code',host:'auth.openai.com',userCode:'ABC-123'}});
  button('Copy code').click();assert.equal(copied[0],'ABC-123');assert(window.goBack());
  assert.equal(native.actions.at(-1).action,'cancel');assert.equal($('content').textContent,'');
  $('addProvider').click();show({action:'error',reason:'storage'});assert(!/Android/.test($('content').textContent));
  assert(!JSON.stringify([...local]).includes('ABC-123'));
});

test('API key input is transient and goes only to the pending provider question',()=>{
  const {$,emit,native,connect,sent,local}=standalone();connect();$('addProvider').click();
  const flow=native.flow;
  emit('provider',{flow,action:'catalog',providers:[{id:'openai',name:'OpenAI',apiKey:'OpenAI API key'}]});
  $('content').querySelectorAll('.levels button')[1].click();$('content').querySelector('.row').click();
  assert.equal(native.actions.at(-1).value,'api_key');
  emit('provider',{flow,action:'prompt',id:'key',prompt:{type:'secret',message:'Enter key'}});
  const field=$('content').querySelector('input');field.value='fake-secret';$('content').querySelector('.primary').click();
  assert.deepEqual(native.actions.at(-1),{flow,action:'answer',item:'key',value:'fake-secret'});
  assert.equal(field.value,'');assert(!JSON.stringify([sent,...local]).includes('fake-secret'));
});

test('standalone folder picker stays inside Projects and can pin existing folders without a key',()=>{
  const {$,sent,connect,emit}=standalone();connect();
  $('addProject').click();assert.equal(sent.at(-1).path,projects);
  emit('folders',{cwd:projects,parent:'/outside',names:['Example']});
  assert.equal($('content').querySelectorAll('.dirs .row').length,1);
  assert.doesNotMatch($('content').textContent,/Parent folder/);
  const path=$('content').querySelector('input');path.value='../secrets';
  $('content').querySelector('.path-input button').click();assert.equal(sent.at(-1).path,projects);
  $('content').querySelector('.dirs .row').click();const cwd=projects+'/Example';
  assert.equal(sent.at(-1).path,cwd);
  emit('folders',{cwd,parent:projects,names:[]});
  assert.match($('content').textContent,/Parent folder/);
  $('content').querySelector('.path-open').click();assert.match($('projectList').textContent,/Example/);
  $('browse').click();emit('folders',{cwd:projects+'-other',parent:'/',names:['secret']});
  assert.equal($('content').querySelector('.path-open'),null);
  assert.doesNotMatch($('content').textContent,/secret/);
});

test('standalone New Project creates and pins a private workspace, or clones with loading, errors and retry',()=>{
  const {$,sent,connect,emit,local,window}=standalone('openai');connect();
  assert($('providerIntro').hidden);$('newProject').click();
  const create=()=>$('content').querySelector('.primary');
  assert(create().disabled);assert.match($('content').textContent,/private to Sonic.*Uninstalling/);
  $('projectName').value='  My app  ';$('projectName').oninput();create().click();
  const first=sent.at(-1);assert.equal(first.type,'createProject');assert.equal(first.name,'My app');assert(!first.url);
  assert(create().disabled && $('projectName').disabled);assert.match(create().textContent,/Creating/);
  emit('createProject',{id:'wrong',cwd:projects+'/wrong'});assert(create().disabled);
  const cwd=projects+'/My app';emit('createProject',{id:first.id,cwd});
  assert.equal(sent.at(-1).type,'open');assert.equal(sent.at(-1).harness,'pi'); // No chooser with one harness.
 assert.equal(sent.at(-1).cwd,cwd);
  assert.deepEqual(JSON.parse(local.get('projects')),[cwd]);emit('ready');window.goBack();
  $('newProject').click();$('projectName').value='Demo';$('projectName').oninput();
  $('projectURL').value='https://github.com.other/owner/repo';$('projectURL').oninput();create().click();
  assert(!$('content').querySelector('.error').hidden);assert.equal(sent.at(-1).type,'open');
  const url='https://github.com/example/demo.git';$('projectURL').value=url;$('projectURL').oninput();create().click();
  const clone=sent.at(-1);assert.equal(clone.url,url);assert.match(create().textContent,/Cloning/);
  emit('error',{command:'createProject',id:clone.id,error:'Repo is not public'});
  assert.match($('content').textContent,/Repo is not public/);assert(!create().disabled);
  assert.equal($('projectName').value,'Demo');assert.equal($('projectURL').value,url);
  create().click();const retry=sent.at(-1);assert.notEqual(retry.id,clone.id);
  emit('error',{command:'createProject',id:clone.id,error:'stale'});assert(create().disabled);
  emit('createProject',{id:retry.id,cwd:projects+'/Demo'});
  assert.equal(sent.at(-1).cwd,projects+'/Demo');assert.deepEqual(JSON.parse(local.get('projects')),[cwd,projects+'/Demo']);
});

test('standalone ZIP import uses the native picker and export needs confirmation',()=>{
  const {$,sent,connect,emit,native}=standalone('openai');connect();$('newProject').click();
  assert($('importZip').disabled);
  $('projectName').value='From ZIP';$('projectName').oninput();$('importZip').click();
  assert.equal(native.import.name,'From ZIP');assert($('importZip').disabled);
  const cwd=projects+'/From ZIP';emit('createProject',{id:native.import.id,cwd});
  assert.equal(sent.at(-1).cwd,cwd);emit('ready');$('more').click();$('exportZip').click();
  assert.equal(native.export,undefined);assert.match($('content').textContent,/secrets/);
  $('content').querySelector('.primary').click();assert.equal(native.export,cwd);
});

test('a dismissed clone pins on completion without interrupting another thread',()=>{
  const {$,sent,connect,emit,native,local}=standalone('openai');connect();
  $('newProject').click();$('projectName').value='Clone';$('projectURL').value='https://github.com/example/demo';
  $('projectURL').oninput();$('content').querySelector('.primary').click();const clone=sent.at(-1);
  $('close').click();$('disconnect').click();prefs($,'Model provider').click();assert.equal(native.dialogs,0);
  $('close').click();$('browse').click();emit('folders',{cwd:projects+'/existing',parent:projects,names:[]});
  $('content').querySelector('.path-open').click();emit('ready');
  $('draft').value='Continue here';$('draft').oninput();$('send').click();const prompt=sent.at(-1);
  emit('createProject',{id:clone.id,cwd:projects+'/Clone'});
  assert.equal(sent.at(-1),prompt);assert.equal($('status').textContent,'Running');
  assert.deepEqual(JSON.parse(local.get('projects')),[projects+'/Clone']);
});

test('first quick draft can create a project, waits for a key and survives native restart and removal',()=>{
  const {$,sent,connect,emit,native}=standalone();connect();
  $('quickDraft').value='Build a calculator';$('quickDraft').oninput();$('quickNext').click();
  assert.match($('content').textContent,/New Project.*Open another folder/);
  $('content').querySelector('.row').click();$('projectName').value='Calc';$('projectName').oninput();
  $('content').querySelector('.primary').click();emit('createProject',{id:sent.at(-1).id,cwd:projects+'/Calc'});
  const last=sent.at(-1);assert.equal($('quickDraft').value,'');assert.equal($('draft').value,'Build a calculator');
  assert.equal(last.type,'open');assert.equal(last.harness,'pi');emit('ready');
  assert(!$('chatProvider').hidden && $('send').disabled);
  $('chatProvider').click();assert.equal(native.dialogs,1);
  native.provider='openai';emit('offline',{error:''});connect();
  assert.equal($('draft').value,'Build a calculator');
  const thread=sent.at(-1);assert.equal(thread.session,last.session);assert.equal(thread.harness,'pi');emit('ready');
  $('attach').click();emit('attachment',{epoch:thread.epoch,data:'YQ=='});assert(!$('send').disabled);
  native.provider='openai';emit('offline',{error:''});assert($('connect').disabled);
  connect();assert.equal(sent.at(-1).session,thread.session);emit('ready');
  assert.equal($('attachments').querySelector('img').src,'data:image/jpeg;base64,YQ==');
  assert($('chatProvider').hidden && !$('send').disabled);assert.equal($('draft').value,'Build a calculator');
  $('menu').click();$('workspaceSettings').click();assert.match(prefs($,'Model provider').textContent,/openai/);
  prefs($,'Model provider').click();assert.equal(native.dialogs,2);
  native.provider='';emit('offline');connect();emit('ready');
  assert.equal(sent.at(-1).session,thread.session);assert($('send').disabled && !$('chatProvider').hidden);
  assert(!sent.some(e=>['prompt','steer','subagent','disconnect'].includes(e.type)));
  assert.equal(sent.filter(e=>e.type==='connect').length,1);
});

test('provider changes wait for all active tasks including background approvals',()=>{
  const {$,sent,connect,emit,native}=standalone('openai');
  connect({live:{cwd:projects+'/demo',session:'active'},runs:{other:true}});emit('ready');
  $('draft').value='test';$('draft').oninput();$('send').click();assert.equal(sent.at(-1).type,'prompt');
  $('menu').click();$('workspaceSettings').click();const manage=prefs($,'Model provider');
  manage.click();assert.equal(native.dialogs,0);assert.match($('toast').textContent,/tasks/);
  emit('idle');manage.click();assert.equal(native.dialogs,0);
  emit('idle',{session:'other'});manage.click();assert.equal(native.dialogs,1);
  assert.equal(sent.findLast(e=>e.type!=='changes').type,'prompt');
});

test('appearance follows the system unless overridden and persists across screens',()=>{
  const media={matches:false};
  const a=app([],false,null,{matchMedia:()=>media});
  const theme=()=>a.document.documentElement.dataset.theme;
  assert.equal(theme(),'light');
  media.matches=true;a.window.systemThemeChanged();assert.equal(theme(),'dark');
  a.$('theme').click();a.$('content').querySelectorAll('.appearance button')[1].click();
  assert.equal(theme(),'light');a.window.systemThemeChanged();assert.equal(theme(),'light');
  const b=app([],false,a.local,{matchMedia:()=>media});
  assert.equal(b.document.documentElement.dataset.theme,'light');
  b.start();b.$('menu').click();
  assert(!b.$('workspaceSettings').hidden);b.$('workspaceSettings').click();
  assert(!b.$('preferences').hidden);assert.match(prefs(b.$,'Appearance').textContent,/Light/);
  prefs(b.$,'Appearance').click();
  assert.equal(b.$('preferences').querySelector('.appearance .selected').textContent,'Light');
  b.$('preferences').querySelector('.appearance button').click();
  assert.equal(b.document.documentElement.dataset.theme,'dark');
  b.window.goBack();assert.match(prefs(b.$,'Appearance').textContent,/System/);
  prefs(b.$,'Notifications').click();
  assert.equal(b.sent.at(-1).type,'settings');
});

test('settings opens over a thread, steps back page by page and returns to it',()=>{
  const {$,sent,emit,start,window,local}=app();start();
  $('draft').value='Half a thought';$('draft').oninput();
  $('menu').click();$('workspaceSettings').click();
  assert($('chat').hidden && !$('preferences').hidden && !$('veil').classList.contains('open'));
  assert.equal(sent.at(-1).type,'cursor_auth_status');assert.equal(local.get('inboxOpen'),'');
  prefs($,'Agents').click();prefs($,'Cursor').click();
  assert.equal($('preferences').querySelector('h1').textContent,'Cursor');
  assert(window.goBack());assert.equal($('preferences').querySelector('h1').textContent,'Agents');
  $('preferences').querySelector('.settings-back').click();
  assert.equal($('preferences').querySelector('h1').textContent,'Settings');
  assert(window.goBack());assert($('preferences').hidden && !$('chat').hidden);
  assert.equal($('draft').value,'Half a thought');
  // A connection lost while settings is open still shows the setup screen.
  $('menu').click();$('workspaceSettings').click();emit('offline',{error:'Lost'});
  assert($('preferences').hidden && !$('setup').hidden);
});

test('a task that finishes behind settings is not marked unread when you return',()=>{
  const {$,emit,start,window,local}=app();start();
  $('draft').value='Go';$('draft').oninput();$('send').click();
  $('menu').click();$('workspaceSettings').click();emit('idle');
  assert.equal(JSON.parse(local.get('threads'))[0].result,'Finished');
  window.goBack();assert.equal(JSON.parse(local.get('threads'))[0].result,undefined);
});

test('settings search lists matches, opens their page and keeps the query on the way back',()=>{
  const {$,emit,window}=app();emit('connected',{home});$('disconnect').click();
  const type=text=>{const field=$('preferences').querySelector('input');field.value=text;field.oninput();};
  const rows=()=>[...$('preferences').querySelectorAll('button.row')].map(b=>b.textContent);
  type('dark');assert.deepEqual(rows(),['Theme']);
  prefs($,'Theme').click();assert($('preferences').querySelector('.appearance'));
  window.goBack();assert.equal($('preferences').querySelector('input').value,'dark');assert.deepEqual(rows(),['Theme']);
  type('zzz');assert.match($('preferences').textContent,/No settings found/);
  type('api key');assert.deepEqual(rows(),[]); // Termux uses its own logins.
  type('runtime');assert.deepEqual(rows(),['Termux connection']);
  type('');assert(prefs($,'Agents'));
});

test('appearance picks a code theme, size and wrap and keeps them',()=>{
  const {$,emit,window,document,local}=app();emit('connected',{home});$('disconnect').click();prefs($,'Appearance').click();
  const page=$('preferences'),find=text=>[...page.querySelectorAll('button')].find(b=>b.textContent===text),root=document.documentElement;
  find('Dracula').click();assert.equal(root.dataset.codeTheme,'dracula');assert.equal(find('Dracula').getAttribute('aria-pressed'),'true');
  find('A+').click();assert.equal(local.get('codeSize'),'14');assert.match(root.getAttribute('style'),/--code-size:0\.875rem/);
  find('Wrap lines').click();assert.equal(local.get('wrapCode'),'1');assert('codeWrap' in root.dataset);
  find('Diff').click();assert(page.querySelector('.sample-line.added'));
  window.goBack();prefs($,'Appearance').click();assert(page.querySelector('.sample-line.added'));assert.equal(find('Dracula').getAttribute('aria-pressed'),'true');
});

test('switching runtime and disconnecting ask first',()=>{
  let mode='termux';
  const {$,sent,emit,local}=app([{session:'a',cwd:home,title:'Keep',time:1}],false,null,{},
    {embedded:()=>true,runtime:()=>mode,setRuntime:next=>{mode=next;},provider:()=>''});
  emit('connected',{home});$('disconnect').click();prefs($,'Runtime').click();
  const pick=text=>[...$('content').querySelectorAll('button')].find(b=>b.textContent===text).click();
  prefs($,'Bundled tools').click();assert.match($('content').textContent,/lists will be cleared/);
  pick('Cancel');assert.equal(mode,'termux');assert.equal(JSON.parse(local.get('threads')).length,1);
  prefs($,'Disconnect').click();assert(!sent.some(e=>e.type==='disconnect'));
  pick('Disconnect');assert(sent.some(e=>e.type==='disconnect'));
  prefs($,'Bundled tools').click();pick('Switch');
  assert.equal(mode,'bundled');assert.equal(local.get('threads'),'[]');
});

test('settings asks for a missing provider and shows what the bundled runtime can run',()=>{
  const {$,native,connect}=standalone();connect();$('disconnect').click();
  assert.match($('preferences').textContent,/1 thing to finish/);
  $('preferences').querySelector('.settings-todo button').click();assert.equal(native.dialogs,1);
  $('close').click();prefs($,'Agents').click();
  assert.match($('preferences').textContent,/Claude\s*Needs the Termux runtime/);assert(!prefs($,'Claude'));
  const ready=standalone('openai');ready.connect();ready.$('disconnect').click();
  assert.equal(ready.$('preferences').querySelector('.settings-todo'),null);
});

test('the sheet behind a thread lists every project, follows its rail and keeps search live',()=>{
  const threads=Array.from({length:7},(_,i)=>({session:String(i),cwd:home+'/repo'+i,title:'Task '+i,time:Date.now()}));
  threads.push({session:'old',cwd:home+'/repo1',title:'Done long ago',time:Date.now(),settledAt:Date.now()});
  const {$,emit,sent}=app(threads);
  emit('connected',{home,live:threads[0],runs:{5:false}});emit('ready');
  const open=()=>{if($('veil').dataset.view==='threads') $('close').click();$('menu').click();};
  const rail=name=>[...$('content').querySelectorAll('.rail button')].find(item=>item.getAttribute('aria-label').startsWith(name));
  const rows=()=>$('content').querySelectorAll('.threads .row');
  open();
  assert.equal($('content').querySelectorAll('.index section').length,7);assert.equal(rows().length,7);
  assert.match($('content').querySelector('.row[aria-current=true]').textContent,/Task 0/);
  assert.equal($('content').querySelector('.rail [aria-current]').dataset.cwd,home+'/repo0');
  // Only the project in view is asked for its branch.
  assert.deepEqual(sent.filter(e=>e.type==='changes' && e.project).map(e=>e.project),[home+'/repo0']);
  emit('changes',{id:sent.findLast(e=>e.type==='changes').id,branch:'main...origin/main',files:[{path:'a'}]});
  assert.equal($('content').querySelector('.project-head small').textContent,'1 changed · main');
  rail('repo1').click();assert.equal($('content').querySelector('.rail [aria-current]').dataset.cwd,home+'/repo1');
  assert.equal(sent.at(-1).project,home+'/repo1');
  const shelf=()=>$('content').querySelector('.shelf');
  assert.equal(shelf().textContent,'Settled 1');shelf().click();assert.equal(rows().length,8);assert.equal(shelf().getAttribute('aria-expanded'),'true');
  shelf().click();assert.equal(rows().length,7);
  const search=$('threadSearch').querySelector('input');
  search.value='repo5';search.oninput();assert.equal(rows().length,1);
  emit('approval',{session:'5',body:'echo private'});
  assert.equal($('content').querySelector('.thread-state').textContent,'Review');
  assert.equal(rail('repo5').getAttribute('aria-label'),'repo5, needs approval');
  assert.equal(search.value,'repo5');
  search.value='nothing';search.oninput();assert.match($('content').textContent,/No matches/);
  rail('repo2').click();assert.equal(search.value,'');assert.equal(rows().length,7);
  $('content').querySelector('.project-head button').click();
  assert.equal($('veil').dataset.view,'workspace');assert.equal($('threadSearch'),null);assert.match($('content').textContent,/Task 0/);
  open();rail('Open another folder').click();assert.equal(sent.at(-1).type,'browse');
  open();$('content').querySelector('.project-head button:last-child').click();assert.equal($('projectTitle').textContent,'repo0');
  open();rail('Inbox').click();assert(!$('projects').hidden);
});

test('projects show their favicon, kept for the next launch, or the start of their name',()=>{
  const threads=['site','notes'].map(name=>({session:name,cwd:home+'/'+name,title:name,time:Date.now()})),icon='data:image/svg+xml;base64,PHN2Zy8+';
  const {$,emit,checks,local}=app(threads);
  emit('connected',{home,live:threads[0]});emit('ready');$('menu').click();
  const faces=name=>[...$('content').querySelectorAll('.project-face')].filter(face=>face.dataset.cwd===home+'/'+name);
  const asked=()=>checks.filter(e=>e.type==='project_icon');
  assert.deepEqual(asked().map(e=>e.project).sort(),[home+'/notes',home+'/site']);
  const answer=(name,value)=>emit('project_icon',{id:asked().find(e=>e.project===home+'/'+name).id,icon:value});
  answer('site',icon);answer('notes','');
  assert.deepEqual(faces('site').map(face=>face.querySelector('img').getAttribute('src')),[icon,icon]);
  assert.deepEqual(faces('notes').map(face=>face.textContent),['no','no']);
  $('close').click();$('menu').click();assert.equal(asked().length,2);
  const again=app(threads,false,local);again.emit('connected',{home,live:threads[0]});again.emit('ready');again.$('menu').click();
  const image=again.$('content').querySelector('.project-face img');assert.equal(image.getAttribute('src'),icon);
  image.onerror();assert.equal(again.$('content').querySelector('.project-face').textContent,'si');
});

test('inbox cards track live approvals, completed replies and failures without switching threads',()=>{
  const threads=['a','b','c','d'].map(session=>({session,cwd:home,title:'Task '+session}));
  const {$,emit,sent,local}=app(threads);
  emit('connected',{home,runs:{a:false,b:true,c:false,d:false}});
  const counts=()=>['allCount','workingCount','reviewCount','attentionCount'].map(id=>$(id).textContent);
  assert.deepEqual(counts(),['4','3','1','0']);
  $('working').click();assert.equal($('content').querySelectorAll('.row').length,3);
  emit('approval',{session:'c',body:'echo private'});
  assert.deepEqual(counts(),['4','2','2','0']);
  assert.doesNotMatch($('content').textContent,/Task c|private/);
  $('close').click();$('inReview').click();assert.equal($('content').querySelectorAll('.row').length,2);
  emit('idle',{session:'b',aborted:true});emit('idle',{session:'d',failed:true});emit('idle',{session:'a'});
  assert.deepEqual(counts(),['4','0','1','2']);
  assert.equal($('attention').getAttribute('aria-label'),'Needs Attention: 2 (1 failed, 1 finished). Task d +1 more');
  const used=node=>node.querySelector('use').getAttribute('href');
  assert.equal(used($('attention')),'#warningIcon');assert($('working').hidden);assert(!$('inReview').hidden);assert($('caughtUp').hidden);
  const cards=[...$('recent').querySelectorAll('.row')];
  assert.deepEqual(cards.map(used),Array(4).fill('#harness-pi'));
  assert.deepEqual(cards.map(row=>row.querySelector('[data-tone] use')?.getAttribute('href')),['#doneIcon',undefined,'#promptIcon','#warningIcon']);
  $('close').click();$('attention').click();assert.equal($('content').querySelectorAll('.threads .row').length,2);
  $('content').querySelector('.threads .row').click();assert.equal(sent.at(-1).session,'a');emit('ready',{session:'a'});
  const restored=app([],false,local);restored.emit('connected',{home,results:{c:'Finished'}});
  restored.emit('ready',{session:'a'});restored.window.goBack();restored.$('attention').click();
  assert.match(restored.$('content').textContent,/Task c.*Finished.*Task d.*Failed/);
  assert.doesNotMatch(restored.$('content').textContent,/Task a|Task b/);
});

test('inbox groups folders, pins projects locally, searches and starts threads in the chosen workspace',()=>{
  const cwd=home+'/repo',threads=['1','2'].map(session=>({session,cwd,title:'Fix '+session}));
  const {$,emit,sent,local,choose}=app(threads);emit('connected',{home});
  assert.equal($('workspaceList').querySelectorAll('.row').length,1);
  assert.equal($('workspaceList').querySelector('.folder-total').textContent,'2');
  $('newProject').click();emit('folders',{id:sent.at(-1).id,cwd,parent:home,names:[]});
  $('content').querySelector('.path-open').click();
  assert.equal($('projectList').querySelectorAll('.row').length,1);
  assert(!sent.some(e=>e.type==='open'));assert.deepEqual(JSON.parse(local.get('projects')),[cwd]);
  $('projectList').querySelector('.row').click();assert.equal($('content').querySelectorAll('.threads .row').length,2);
  $('projectPin').click();assert.deepEqual(JSON.parse(local.get('projects')),[]);
  assert.equal($('projectPin').getAttribute('aria-pressed'),'false');assert.equal($('veil').dataset.view,'workspace');$('close').click();
  $('inboxSearch').click();const filter=$('content').querySelector('input');filter.value='fix 2';filter.oninput();
  assert.equal($('content').querySelectorAll('.row').length,1);assert.match($('content').textContent,/Fix 2/);
  $('close').click();$('workspaceList').querySelector('.row').click();$('content').querySelector('.project-actions .main').click();choose();
  assert.equal(sent.at(-1).cwd,cwd);assert(!['1','2'].includes(sent.at(-1).session));
});

test('a project sheet shows Git and threads by state, and opens its tools without a thread',()=>{
  const cwd=home+'/repo',time=Date.now()-5*3600_000;
  const threads=[{session:'1',cwd,title:'Quiet',time},{session:'2',cwd,title:'Asks',time},{session:'3',cwd,title:'Kept',time,pinnedAt:1},
    {session:'4',cwd,title:'Old',time,settledAt:time},{session:'5',cwd:home+'/other',title:'Elsewhere',time}];
  const {$,emit,sent,local}=app(threads);local.set('sections','[]');
  emit('connected',{home,runs:{2:true}});
  const open=()=>[...$('workspaceList').querySelectorAll('.row')].find(row=>/^repo/.test(row.textContent)).click();
  const tabs=()=>[...$('content').querySelectorAll('.gh-tabs button')],rows=()=>[...$('content').querySelectorAll('.threads .row>span')].map(row=>row.textContent);
  open();
  const asked=sent.at(-1);assert.equal(asked.type,'changes');assert.equal(asked.project,cwd);
  assert.equal($('projectNote').textContent,'~/repo');
  emit('changes',{id:asked.id,branch:'main...origin/main [ahead 1]',files:[{index:' ',work:'M',path:'a.js'}]});
  assert.equal($('projectNote').textContent,'main · 1 changed');assert.equal($('projectChanges').querySelector('b').textContent,'1');
  assert.deepEqual(tabs().map(tab=>tab.textContent),['Active2','Pinned1','Settled1']);
  assert.deepEqual(rows(),['Asks','Quiet']);assert.match($('content').querySelector('.threads').textContent,/Review.*5h/);
  tabs()[1].click();assert.deepEqual(rows(),['Kept']);
  tabs()[2].click();assert.deepEqual(rows(),['Old']);

  // Changes, a file and back again, all in the project's folder.
  $('projectChanges').click();assert.equal(sent.at(-1).project,cwd);
  emit('changes',{id:sent.at(-1).id,branch:'main',files:[]});assert.match($('gitList').textContent,/Working tree clean/);assert($('gitFoot').hidden);
  $('gitBack').click();assert(!$('projects').hidden);assert.equal($('veil').dataset.view,'workspace');
  emit('error',{command:'changes',id:sent.at(-1).id,error:'not a git repository'});assert.equal($('projectNote').textContent,'~/repo');

  [...$('content').querySelectorAll('.project-actions button')].find(item=>item.textContent==='GitHub').click();
  assert(!$('repo').hidden);assert.equal(sent.at(-1).type,'github');assert.equal(sent.at(-1).project,cwd);
  $('repo').querySelector('.settings-back').click();
  assert(!$('projects').hidden);assert.equal($('veil').dataset.view,'workspace');assert($('veil').classList.contains('open'));
  // A thread's own tools go back to using its folder.
  $('content').querySelector('.threads .row').click();emit('ready');$('changes').click();
  assert.equal(sent.at(-1).type,'changes');assert.equal(sent.at(-1).project,undefined);
});

test('inbox dictation and draft follow a new workspace, never a running thread or an automatic prompt',()=>{
  const {$,start,emit,sent,window,local}=app();start();
  $('draft').value='Run';$('draft').oninput();$('send').click();const first=sent.at(-1);
  $('draft').value='Steer later';$('draft').oninput();window.goBack();
  $('quickMic').click();assert.equal(sent.at(-1).type,'dictate');
  const {epoch}=sent.at(-1);emit('attachment',{epoch,text:'Investigate'});
  assert.equal($('quickDraft').value,'Investigate');assert(!$('quickNext').hidden);
  $('quickNext').click();$('close').click();assert.equal(local.get('inboxDraft'),'Investigate');
  const restored=app([],false,local);restored.emit('connected',{home,live:{...first,cwd:home},runs:{[first.session]:false}});
  assert(!restored.$('projects').hidden);assert.equal(restored.$('quickDraft').value,'Investigate');
  restored.$('quickNext').click();restored.$('content').querySelector('.folder-row').click();restored.choose();
  assert.equal(restored.sent.at(-1).type,'open');assert.notEqual(restored.sent.at(-1).session,first.session);
  restored.emit('ready');assert.equal(restored.$('draft').value,'Investigate');assert.equal(restored.$('quickDraft').value,'');
  assert.equal(local.get('draft:'+first.session),'Steer later');
  assert.equal(restored.sent.filter(r=>r.type==='prompt' || r.type==='steer').length,0);
});

test('recent threads and models filter long labels, paths and providers',()=>{
  const threads=Array.from({length:80},(_,i)=>({cwd:home+'/folder'+i, time:Date.now(), session:String(i),title:'x'.repeat(80)}));
  threads[7].cwd=home+'/日本語 💻';
  const {$,sent,emit}=app(threads);
  emit('connected',{home});
  // The Inbox stays short and leaves searching to its sheets.
  assert.equal($('recent').querySelectorAll('.row').length,5);assert(!$('recent').querySelector('input'));
  $('recent').querySelector('.show-all').click();
  const filter=$('content').querySelector('input');
  filter.value='none';filter.oninput();
  assert.match($('content').textContent,/No matches/);
  filter.value='日本語';filter.oninput();
  assert.equal($('content').querySelectorAll('.row').length,1);
  $('content').querySelector('.row').click();
  assert.equal(sent.at(-1).session,'7');
  emit('ready');
  $('model').click();$('content').querySelector('.quick-all').click();
  emit('levels',{levels:['off','low','high']});
  emit('models',{models:Array.from({length:7},(_,i)=>({id:`model${i}`,name:'m'.repeat(120),provider:`provider${i}`}))});
  const search=$('content').querySelector('input');
  search.value='Provider6';search.oninput();
  $('content').querySelector('.row').click();
  assert.equal(sent.at(-1).type,'set_model');
  assert.equal(sent.at(-1).modelId,'model6');
});

test('folder picker accepts 500 entries and keeps stale responses out of other sheets',()=>{
  const {$,sent,emit}=app();
  emit('connected',{home});
  $('browse').click();
  const names=Array.from({length:500},(_,i)=>'directory-'+i);
  names[0]='<img src=x>'+ 'a'.repeat(220);
  emit('folders',{cwd:home,parent:'/data',names,more:true});
  assert.equal($('content').querySelectorAll('.row').length,501);
  assert.equal($('content').querySelector('img'),null);
  $('content').querySelectorAll('.row')[1].click();
  assert.equal(sent.at(-1).path,home+'/'+names[0]);
  $('close').click();$('disconnect').click();
  emit('error',{command:'browse',error:'Not a directory'});
  assert(!$('preferences').hidden);
  assert.doesNotMatch($('content').textContent,/Not a directory/);
});

test('draft, streaming, literal code, tool results, stop and copy',()=>{
  const {$,sent,emit,copied,frames,start}=app();start();
  $('ideas').querySelector('button').click();
  const prompt=$('draft').value.trim();
  assert(prompt && !$('send').disabled);
  $('send').click();
  assert.equal(sent.at(-1).message,prompt);
  emit('user',{body:prompt});
  emit('delta',{body:'## Hello'});emit('delta',{body:'!'});
  frames.splice(0).forEach(frame=>frame());
  assert.equal($('messages').querySelector('h2').textContent,'Hello!','formatted while it arrives');
  const body='## Hello!\n- **File** `index.html`\n```html\n<script>test()</script>\n```';
  emit('answer',{body});
  assert.equal($('messages').querySelectorAll('.answer').length,1);
  assert.equal($('messages').querySelector('h2').textContent,'Hello!');
  assert.equal($('messages').querySelector('script'),null);
  $('messages').querySelector('.block button').click();
  $('messages').querySelector('.author button').click();
  assert.deepEqual(copied,['<script>test()</script>',body]);
  emit('tool',{id:'1',name:'read',label:'<x>'});
  emit('result',{id:'1',body:'content',failed:false});
  assert.equal($('messages').querySelector('.tool').dataset.state,'ok');
  $('send').click();assert.equal(sent.at(-1).type,'abort');
  emit('idle',{aborted:true});
  assert($('activity').hidden);
  assert.equal($('send').getAttribute('aria-label'),'Send');
});

test('rich Markdown renders nested structure, tables, tasks and raw HTML without fetching resources',()=>{
  const {document,$,emit,start,copied}=app();start();
  const body='# Title\n\nA **bold** and *italic* ~~old~~ &amp; &#60; \\*literal\\*.\n\n> Quote\n\n3. First\n   - Nested\n\n- [x] Done\n- [ ] Todo\n\n| Name | Value |\n| :--- | ---: |\n| `key` | **value** |\n\n---\n\n[Docs](https://example.com/docs) [Bad](javascript:alert(1))\n\n![Remote](https://example.com/tracker.png)\n\n<img src=x onerror="Device.connect()">\n\n~~~js\nconst ticks = "```";\n~~~';
  emit('answer',{body});
  const answer=$('messages').querySelector('.markdown');
  assert.equal(answer.querySelector('h1').textContent,'Title');
  assert.match(answer.textContent,/bold and italic old & < \*literal\*/);
  assert.equal(answer.querySelector('blockquote p').textContent,'Quote');
  assert.equal(answer.querySelector('ol').getAttribute('start'),'3');
  assert.equal(answer.querySelector('ol ul li').textContent,'Nested');
  const checks=answer.querySelectorAll('input');assert.equal(checks.length,2);
  assert(checks[0].hasAttribute('checked') && checks[0].hasAttribute('disabled'));assert(!checks[1].hasAttribute('checked'));
  assert.equal(answer.querySelectorAll('tbody tr').length,1);
  assert.equal(answer.querySelector('td').textContent,'key');
  assert.equal(answer.querySelectorAll('[role=link]').length,1);
  answer.querySelector('[role=link]').click();assert.deepEqual(copied,['https://example.com/docs']);
  assert.equal(answer.querySelector('script,iframe,a'),null);
  assert.doesNotMatch(answer.textContent,/<img/,'raw HTML is rendered, not shown');
  assert.match(answer.textContent,/\[Image: Remote\]/);
  const fence=answer.querySelector('.block pre');
  assert.equal(fence.textContent,'const ticks = "```";');
  assert.equal(document.querySelectorAll('.markdown-table').length,1);
});

test('a reply is formatted while it arrives, and reads its pictures once whole',()=>{
  const {$,emit,frames,start,sent}=app();start();
  const draw=()=>frames.splice(0).forEach(frame=>frame()),reads=()=>sent.filter(r=>r.type==='artifact').length;
  emit('delta',{body:'Here **is `co'});draw();
  assert.equal($('messages').querySelector('.markdown b, .markdown strong').textContent,'is co');
  emit('delta',{body:'de`** ![plot](plot.png)\n\n$x^2$'});draw();
  assert.equal(reads(),0);assert($('messages').querySelector('.markdown svg'),'math is drawn');
  // A frame left over from the stream doesn't redraw over the finished reply.
  emit('delta',{body:' tail'});emit('answer',{body:'![plot](plot.png)'});draw();
  assert.equal(reads(),1);assert.doesNotMatch($('messages').querySelector('.markdown').textContent,/tail/);
});

test('Markdown loads local images through the bridge, including outside the workspace',()=>{
  const {$,emit,start,sent}=app();start();
  emit('answer',{body:'![Shot](shots/ui.png)'});
  const request=sent.at(-1);assert.equal(request.type,'artifact');assert.equal(request.path,'shots/ui.png');
  const img=$('messages').querySelector('img.markdown-image');
  assert.equal(img.alt,'Shot');assert(!img.src);
  emit('artifact',{id:request.id,format:'image/png',body:'Zg=='});
  assert.match(img.src,/^data:image\/png;base64,/);
  emit('answer',{body:'![Bad](../missing.png)'});
  const failed=sent.at(-1);
  emit('error',{command:'artifact',id:failed.id,error:'Missing'});
  assert.equal($('messages').querySelectorAll('.markdown-image')[1].textContent,'[Image: Bad]');
});

test('Mermaid fences open isolated native previews with exact source and theme, including Markdown snippets',()=>{
  const {$,emit,start,sent,copied}=app([],false,null,{matchMedia:()=>({matches:true})});start();
  const source='flowchart LR\n  A[Start] --> B{Ready?}\n  B -->|Yes| C[Done]';
  const body='```mermaid\n'+source+'\n```';emit('answer',{body});
  const box=$('messages').querySelector('.block');
  box.querySelector('.preview-link').click();
  assert.deepEqual(sent.at(-1),{type:'nativeDiagram',args:[source,true]});
  box.querySelector('button').click();assert.equal(copied.at(-1),source);
  emit('answer',{body:'```mermaid\n'+ 'x'.repeat(32001)+'\n```'});
  assert($('messages').querySelectorAll('.block .preview-link')[1].disabled);
  $('artifacts').click();
  emit('artifacts',{id:sent.at(-1).id,path:'',paths:['readme.md']});
  $('filesList').querySelector('.row').click();
  emit('artifact',{id:sent.at(-1).id,format:'markdown',name:'readme.md',body});
  $('content').querySelector('.block .preview-link').click();
  assert.deepEqual(sent.at(-1),{type:'nativeDiagram',args:[source,true]});
});

test('thread usage includes tool-only turns, never double-counts replay, and resets on switch',()=>{
  const {$,start,emit}=app();start();assert($('usage').hidden);
  emit('history',{tokens:12000,partial:true});
  emit('answer',{history:true,body:'Previous',tokens:1000});emit('ready');
  assert.equal($('usage').textContent,'12.0k tokens');
  $('draft').value='hello';$('draft').oninput();$('send').click();
  assert.equal($('status').textContent,'Running');
  emit('answer',{tokens:250,body:''});emit('answer',{tokens:150,body:'Done'});emit('idle');
  assert.equal($('usage').textContent,'12.4k tokens');assert.equal($('status').textContent,'Done');
  $('new').click();assert($('usage').hidden);emit('ready');
  $('draft').value='Again';$('draft').oninput();$('send').click();
  emit('answer',{error:'Provider error'});emit('idle');assert.equal($('status').textContent,'Failed');
});

test('context usage shows reported and estimated breakdowns, refreshes after a turn and ignores stale replies',()=>{
  const {$,start,emit,sent}=app();start();
  const rows=()=>[...$('content').querySelectorAll('li')].map(li=>[...li.querySelectorAll('span')].map(s=>s.textContent));
  $('ring').click();
  const first=sent.at(-1);assert.equal(first.type,'context');assert.match($('content').textContent,/Reading/);
  emit('context',{id:'old',used:1,max:2,rows:[]});assert.match($('content').textContent,/Reading/);
  emit('context',{id:first.id,used:156400,max:200000,reserve:20000,rows:[{name:'System prompt',tokens:1600},{name:'Empty',tokens:0},{name:'Conversation',tokens:154000}]});
  assert.match($('content').textContent,/78% full156.4k \/ 200k tokens/);
  assert.deepEqual(rows(),[['System prompt','1.6k'],['Conversation','154k'],['Other','800'],['Free space','23.6k'],['Reserved for compaction','20k']]);
  assert.equal($('content').querySelectorAll('.context-bar span').length,5);
  emit('idle');const next=sent.at(-1);assert.equal(next.type,'context');assert.notEqual(next.id,first.id);
  emit('context',{id:next.id,used:1000,max:10000,sizes:{user:300,system:100}});
  assert.deepEqual(rows(),[['System prompt','~250'],['Your messages','~750'],['Free space','9k']]);
  assert.match($('content').textContent,/estimated/);
  emit('error',{command:'context',id:next.id,error:'Unavailable'});assert.match($('content').textContent,/Unavailable/);
  $('content').querySelector('button').click();
  emit('context',{id:sent.at(-1).id,used:1000,sizes:{user:300},rest:'System prompt and tools'});
  assert.deepEqual(rows(),[['System prompt and tools','~700'],['Your messages','~300']]);assert.match($('content').textContent,/unknown/);
  $('content').replaceChildren();$('close').click();$('ring').click();
  emit('context',{id:sent.at(-1).id,used:0,rows:[]});assert.match($('content').textContent,/Nothing to show yet/);
});

test('the info page shows what an agent can do, and its approvals change which tools ask',()=>{
  const {$,sent,emit,start,copied,window}=app();start();
  emit('state',{harness:'pi',model:{id:'local',name:'Example'},level:'low',approvals:'edits'});
  $('more').click();$('showInfo').click();
  assert($('chat').hidden);assert.equal(sent.at(-1).type,'info');
  const page=$('info'),tab=name=>[...page.querySelectorAll('[role=tab]')].find(b=>b.textContent.startsWith(name)).click();
  const mode=name=>page.querySelector(`[aria-label="${name}"]`),asking=()=>{
    const names=[];for(let n=page.querySelector('.info-label')?.textContent==='Asks you first'?page.querySelector('.info-label').nextSibling:null;n?.className==='info-row';n=n.nextSibling) names.push(n.querySelector('code').textContent);
    return names.join();};
  assert.match(page.textContent,/Example · Low reasoning/);assert.match(page.textContent,/Loading/);
  const id=sent.at(-1).id,about={told:'Be kind',reported:true,files:[],found:[{path:home+'/AGENTS.md',text:'# Rules'}],listed:true,off:[],skills:[],branch:'main',
    tools:[{name:'bash',source:'pi',kind:'commands'},{name:'edit',source:'pi',kind:'edits'},{name:'read',source:'pi'},{name:'html_preview',source:'sonic',kind:'websites'}]};
  emit('info',{id:'old',about:{...about,branch:'stale'}});assert.doesNotMatch(page.textContent,/stale/);
  emit('info',{id,about});
  assert.equal(asking(),'bash,html_preview');
  mode('Ask').click();assert.equal(sent.at(-1).type,'set_approvals');assert.equal(sent.at(-1).mode,'ask');assert.equal(asking(),'bash,edit,html_preview');
  emit('state',{model:{id:'local',name:'Example'},level:'low',approvals:'ask'});assert.equal(mode('Ask').getAttribute('aria-checked'),'true');
  mode('Full access').click();assert.equal(asking(),'');
  emit('error',{command:'set_approvals',error:'No'});assert.equal(asking(),'bash,edit,html_preview','a refused change goes back');
  tab('Context');assert.match(page.textContent,/Not read/);
  const file=[...page.querySelectorAll('button.info-row')].at(-1);file.click();assert.equal(file.getAttribute('aria-expanded'),'true');
  emit('state',{model:{id:'local',name:'Example'},level:'low',approvals:'ask'});assert(file.isConnected,'an open file stays open');
  tab('Thread');page.querySelector('[aria-label="Copy thread ID"]').click();assert.match(copied.at(-1),/^[0-9a-f-]{36}$/);
  assert(window.goBack());assert(page.hidden);assert(!$('chat').hidden);
});

test('the info page says what an agent doesn’t report, and can try again',()=>{
  const {$,sent,emit,start}=app();start();
  emit('state',{harness:'codex',model:{id:'x',name:'X'},approvals:'edits'});
  $('showInfo').click();emit('error',{command:'info',id:sent.at(-1).id,error:'Codex stopped'});
  assert.match($('info').textContent,/Codex stopped/);
  [...$('info').querySelectorAll('button')].find(b=>b.textContent==='Try again').click();assert.equal(sent.at(-1).type,'info');
  emit('info',{id:sent.at(-1).id,about:{told:'',reported:false,files:[],found:[],tools:[{name:'subagent',source:'sonic'}],listed:false,off:['multi_agent'],branch:''}});
  assert.match($('info').textContent,/Tools1\+/);assert.match($('info').textContent,/Codex doesn’t list its own tools/);
});

test('context ring follows passive usage reports and ignores stale or unsized ones',()=>{
  const {$,start,emit,sent,rings}=app();start();
  const request=()=>rings.at(-1);
  const fill=()=>$('ringFill').getAttribute('stroke-dasharray');
  const first=request().id;
  emit('context',{id:first,used:50000,max:200000,rows:[]});
  assert.equal(fill(),'25 100');assert.match($('ring').getAttribute('aria-label'),/25% full/);
  emit('idle');assert.notEqual(request().id,first);
  emit('context',{id:first,used:1,max:2,rows:[]});assert.equal(fill(),'25 100');
  emit('context',{id:request().id,used:190000,max:200000,rows:[]});
  assert.equal(fill(),'95 100');assert.equal($('ring').dataset.level,'full');
  emit('idle');emit('context',{id:request().id,used:1000,sizes:{user:300}});assert.equal(fill(),'0 100');
  $('ring').click();assert.equal($('veil').dataset.view,'context');assert.equal(sent.at(-1).type,'context');
});

test('a large thread warns before a message that its agent has to read again',()=>{
  let now=100000;
  class Clock extends Date {constructor(...args) {super(...(args.length?args:[now]));} static now() {return now;}}
  const {$,start,emit}=app([],false,null,{Date:Clock});start();
  assert($('cold').hidden);
  emit('cache',{used:240400,expires:now+1000});assert($('cold').hidden);
  now+=1000;$('draft').value='Go on';$('draft').oninput?.();emit('state',{model:{id:'local'}});
  assert(!$('cold').hidden);assert.match($('cold').textContent,/^Cache expired.*about 240k tokens again/);
  $('send').click();assert($('cold').hidden,'not while the agent works');
  emit('idle');emit('cache',{used:240400,expires:0});assert.match($('cold').textContent,/^Model changed/);
  emit('cache',{used:49000,expires:0});assert($('cold').hidden);
});

test('context ring is measured at most every ten seconds during a run, and always when it ends',()=>{
  let now=100000;
  class Clock extends Date {constructor(...args) {super(...(args.length?args:[now]));} static now() {return now;}}
  const {start,emit,rings}=app([],false,null,{Date:Clock});start();
  const before=rings.length;
  emit('answer',{body:'One'});emit('answer',{body:'Two'});assert.equal(rings.length,before);
  now+=10000;emit('answer',{body:'Three'});emit('answer',{body:'Four'});assert.equal(rings.length,before+1);
  emit('idle');assert.equal(rings.length,before+2);
});

test('code without a known language stays plain; known code decodes entities as text',()=>{
  const {$,emit,start,window}=app();start();
  // The highlighter itself is tested in diffs.test.cjs.
  window.SonicDiffs={tokens:(text,lang)=>[[{content:text,color:'var(--hl-keyword)',fontStyle:0}]]};
  const plain='const a = "<b>&amp;</b>";';
  emit('answer',{body:'```\n'+plain+'\n```\n\n```js\n'+plain+" // it's\n```"});
  const [bare,js]=$('messages').querySelectorAll('.block pre');
  assert.equal(bare.textContent,plain);assert.equal(bare.querySelector('span'),null);
  assert.equal(js.textContent,plain+" // it's");assert.equal(js.querySelector('span').style.color,'var(--hl-keyword)');assert.equal(js.querySelector('b'),null);
});

test('composer compacts after sending and steering, while preserving unsent drafts',()=>{
  const {$,start,emit,window,sent}=app();start();
  const editor=$('draft'),mode=()=>$('composer').dataset.mode;
  assert.equal(mode(),'compact');assert($('send').hidden && $('model').hidden && !$('dictate').hidden);
  assert(!$('send').classList.contains('primary'));
  assert($('ring').hidden);
  editor.focus();assert.equal(mode(),'editing');assert(!$('model').hidden);
  assert(!$('ring').hidden);
  window.innerWidth=360;window.innerHeight=460;window.dispatchEvent(new window.Event('resize'));
  editor.value='test\n'.repeat(100);editor.oninput();
  assert.equal(mode(),'editing');assert(!editor.style.height);assert(!$('send').hidden);
  $('send').click();assert.equal(sent.at(-1).type,'prompt');
  assert.equal(mode(),'compact');assert.equal(editor.value,'');
  assert($('collapse').hidden && $('model').hidden && $('ring').hidden);
  assert.equal($('send').getAttribute('aria-label'),'Stop');
  editor.focus();editor.value='follow up';editor.oninput();
  assert(!$('steer').hidden && $('dictate').hidden && !$('send').disabled);
  $('steer').click();assert.equal(sent.at(-1).type,'steer');
  assert.equal(mode(),'compact');assert.equal(editor.value,'');
  assert($('steer').hidden && $('dictate').hidden);
  window.innerHeight=760;window.dispatchEvent(new window.Event('resize'));
  assert.equal(mode(),'compact');
  editor.focus();assert.equal(mode(),'editing');window.imeDismissed();
  assert.equal(mode(),'compact');assert(!$('send').hidden && $('dictate').hidden);
  emit('idle');assert($('send').hidden && !$('dictate').hidden);
  assert.equal(editor.placeholder,'Follow up…');
  editor.focus();editor.value='unsent';editor.oninput();$('collapse').click();
  assert.equal(mode(),'filled');assert.equal(editor.value,'unsent');assert(!$('send').hidden);
});

test('thread options drop down and drill into thread actions; dictation inserts text without submitting',()=>{
  const {$,start,emit,sent,window}=app();start();
  $('more').click();assert(!$('threadActions').hidden);
  assert.equal($('veil').dataset.view,'options');assert($('grip').hidden,'the dropdown has no sheet header');
  $('close').click();
  const editor=$('draft');editor.selectionStart=editor.selectionEnd=0;
  editor.setRangeText=text=>{editor.value=text};
  $('dictate').click();const {type,epoch}=sent.at(-1);assert.equal(type,'dictate');
  assert($('attachMenu').disabled && $('send').disabled);
  emit('attachment',{epoch});assert.equal($('composer').dataset.mode,'compact');
  $('dictate').click();emit('attachment',{epoch,text:'hello'});
  assert.equal(editor.value,'hello');assert(!$('send').disabled);
  assert(!sent.some(r=>r.type==='prompt'));
  $('draft').value='Hello';$('draft').oninput();$('send').click();
  $('more').click();$('threadState').click();
  assert($('threadActions').hidden);assert.equal($('veil').dataset.view,'options');assert.match($('content').textContent,/Archive thread/);
  assert(window.goBack());assert(!$('threadActions').hidden,'back returns to the menu');
  assert(window.goBack());assert.equal($('veil').getAttribute('aria-hidden'),'true');
  emit('idle');
});

test('editor leaves newlines and IME composition alone and never repeats a send or steer',()=>{
  const {$,start,sent}=app();start();const editor=$('draft');
  editor.value='task';editor.oninput();
  const enter=props=>editor.onkeydown({key:'Enter',preventDefault(){},...props});
  enter({});enter({ctrlKey:true,isComposing:true});enter({metaKey:true,keyCode:229});
  assert(!sent.some(r=>r.type==='prompt'));
  enter({ctrlKey:true});assert.equal(sent.at(-1).type,'prompt');
  editor.value='direction';editor.oninput();enter({ctrlKey:true,repeat:true});
  assert.equal(sent.at(-1).type,'prompt');enter({metaKey:true});assert.equal(sent.at(-1).type,'steer');
});

test('picker and paste support previews, removal, image-only prompts and retry',()=>{
  const {$,start,emit,sent,local}=app();start();
  const attach=data=>{
    $('attach').click();const request=sent.at(-1);assert.equal(request.type,'pickImage');
    assert($('send').disabled);emit('attachment',{epoch:request.epoch,data});
  };
  attach('YQ==');attach('Yg==');
  const paste=()=>{$('attachMenu').click();[...$('content').querySelectorAll('.row')].at(-1).click()};
  paste();assert.equal(sent.at(-1).type,'paste');
  emit('attachment',{epoch:sent.at(-1).epoch,data:'Yw=='});
  assert($('attach').disabled);assert.equal($('attachments').querySelectorAll('img').length,3);
  $('attachments').querySelector('button').click();
  assert.equal($('content').querySelector('img').src,'data:image/jpeg;base64,YQ==');$('close').click();
  $('attachments').querySelector('.remove').click();assert(!$('attach').disabled);
  assert(!$('send').disabled);$('send').click();
  const prompt=sent.at(-1);assert.equal(prompt.type,'prompt');assert.equal(prompt.message,'');
  assert.deepEqual(prompt.images,['Yg==','Yw=='].map(data=>({type:'image',mimeType:'image/jpeg',data})));
  assert(!$('attachments').childElementCount);assert(!JSON.stringify([...local]).includes('Yg=='));
  emit('error',{command:'prompt',error:'try again'});
  assert.equal($('attachments').childElementCount,2);
  $('draft').value='compare';$('draft').oninput();$('send').click();
  assert.equal(sent.at(-1).message,'compare');assert.deepEqual(sent.at(-1).images,prompt.images);
  emit('user',{body:'compare',images:prompt.images});
  assert.equal($('messages').querySelectorAll('.user img').length,2);
  assert.equal($('messages').querySelector('.user').textContent,'compare');
});

test('text paste replaces the selection and stale or failed image imports do not leak',()=>{
  const {$,emit,start,sent,local}=app();start();
  const field=$('draft');field.value='a_b';field.selectionStart=1;field.selectionEnd=2;
  field.setRangeText=(text,start,end)=>{field.value=field.value.slice(0,start)+text+field.value.slice(end)};
  field.onkeydown({key:'v',ctrlKey:true,preventDefault(){}});
  const {epoch,type}=sent.at(-1);assert.equal(type,'paste');
  emit('attachment',{epoch,text:'<ok>'});assert.equal(field.value,'a<ok>b');
  assert.equal(local.get('draft:'+sent.find(r=>r.type==='open').session),field.value);
  $('attach').click();emit('attachment',{epoch,error:'Unreadable'});
  assert.equal($('toast').textContent,'Unreadable');assert(!$('send').disabled);
  $('attach').click();emit('attachment',{epoch});assert(!$('attach').disabled);
  $('attach').click();$('new').click();emit('ready');
  field.onkeydown({key:'v',ctrlKey:true,preventDefault(){}});emit('attachment',{epoch,data:'YQ=='});
  emit('attachment',{epoch:sent.at(-1).epoch,data:'Yg=='});
  assert.equal($('attachments').childElementCount,1);
  assert.equal($('attachments').querySelector('img').src,'data:image/jpeg;base64,Yg==');
  emit('state',{model:{id:'text',vision:false}});$('send').click();
  assert.match($('toast').textContent,/model/);assert(!sent.some(e=>e.type==='prompt'));
});

test('WebView paste consumes an image file but leaves text paste to the editor',async()=>{
  let released=false;
  const {$,start,window,document,sent,emit}=app([],false,null,{
    createImageBitmap:async()=>({width:3200,height:1800,close(){released=true}})
  });
  const canvas=document.createElement('canvas');
  canvas.getContext=()=>({fillRect(){},drawImage(){}});
  canvas.toDataURL=type=>'data:'+type+';base64,YQ==';
  const create=document.createElement.bind(document);
  document.createElement=tag=>tag==='canvas'?canvas:create(tag);
  start();
  const paste=(files,text='')=>{
    const event=new window.Event('paste',{cancelable:true});event.clipboardData={files,getData:()=>text};
    $('draft').dispatchEvent(event);return event.defaultPrevented;
  };
  assert(!paste([],'ordinary text'));
  assert(paste([]));assert.equal(sent.at(-1).type,'paste');
  emit('attachment',{epoch:sent.at(-1).epoch});
  assert(paste([{type:'image/png',size:3200}]));
  await new Promise(resolve=>setImmediate(resolve));
  assert(released);assert.equal(canvas.width,1600);assert.equal(canvas.height,900);
  $('send').click();assert.deepEqual(sent.at(-1).images,[{type:'image',mimeType:'image/jpeg',data:'YQ=='}]);
});

test('keyboard images attach only to the focused thread composer',()=>{
  const {$,start,emit,window,document}=app();start();
  let focused=$('quickDraft');
  Object.defineProperty(document,'activeElement',{configurable:true,get:()=>focused});
  assert.equal(window.keyboardImage(),-1);assert.match($('toast').textContent,/Open a thread/);
  focused=$('draft');
  for(let i=0;i<3;i++) {
    const epoch=window.keyboardImage();assert(epoch>=0);
    assert.equal(window.keyboardImage(),-1);
    emit('attachment',{epoch,data:'YQ=='});
  }
  assert.equal($('attachments').querySelectorAll('img').length,3);
  assert.equal(window.keyboardImage(),-1);assert.match($('toast').textContent,/three images/);
});

test('steering an image preserves stop and a rejected direction restores its attachment',()=>{
  const {$,start,sent,emit}=app();start();
  $('ideas').querySelector('button').click();$('send').click();
  assert(!('images' in sent.at(-1)));
  $('draft').onkeydown({key:'v',ctrlKey:true,preventDefault(){}});assert(!$('send').disabled);
  emit('attachment',{epoch:sent.at(-1).epoch,data:'YQ=='});
  assert(!$('steer').hidden);$('steer').click();
  const request=sent.at(-1);assert.equal(request.type,'steer');assert.equal(request.images[0].data,'YQ==');
  emit('error',{command:'steer',id:request.id,error:'not queued'});
  assert.equal($('attachments').childElementCount,1);assert(!$('steer').hidden);
  emit('idle');assert(!$('send').disabled);
});

test('scrolling up during a burst keeps the reading position until jump to latest',()=>{
  const {$,emit,frames,start}=app();start();
  const list=$('transcript');
  list.scrollHeight=1500;list.clientHeight=500;list.scrollTop=1000;
  emit('delta',{body:'a'});emit('delta',{body:'b'});
  assert.equal(frames.length,2,'one to format, one to scroll');
  list.scrollTop=100;list.onscroll();frames.splice(0).forEach(frame=>frame());
  assert.equal(list.scrollTop,100);
  assert(!$('latest').hidden);
  $('latest').click();frames.shift()();
  assert($('latest').hidden);
  assert.equal(list.scrollTop,list.scrollHeight);
});

// Stands in for vendor/diffs.js, which needs a real browser.
function fakeEditor(window) {
  const calls=[],made={};
  const create=kind=>options=>{
    if(kind==='code') options.onNote=id=>options.drawNote({id,body:''}).querySelector('button').click();
    Object.assign(made,{kind,options,text:options.body,places:[],destroyed:false});
    const record=name=>value=>calls.push([name,value]);
    return {text:()=>made.text,lines:(side,from,to)=>(side==='old' && !options.removed?options.base:made.text).split('\n').slice(from-1,to).join('\n'),
      places:()=>made.places,stats:()=>({added:1,deleted:1}),scroll:0,destroy:()=>{made.destroyed=true;},
      ...kind==='code' && {without:({line})=>line===2?options.base:null},
      ...Object.fromEntries(['setNotes','pick','setEditable','setWrap',...(kind==='code'?['setDiff','focus','undo','redo','indent','outdent','find']:[])].map(name=>[name,record(name)]))};
  };
  window.SonicDiffs={conflictsIn:body=>body.split('<<<<<<<').length-1,create:create('code'),resolve:create('conflicts')};
  made.type=text=>{made.text=text;made.options.onChange();};
  return {made,calls};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
async function review(browser) {
  const page=app([],false,null,{getSelection:()=>null,...browser}),{$,emit,start,sent,window}=page;start();
  const editor=fakeEditor(window);
  $('changes').click();
  emit('changes',{id:sent.at(-1).id,branch:'main',files:[{index:' ',work:'M',path:'src/a.js'},{index:' ',work:'M',path:'logo.png'},{index:'R',work:' ',path:'b.js',old:'old.js'}]});
  $('gitList').querySelector('.row').click();
  const reply=async(props={})=>{emit('file',{id:sent.findLast(r=>r.type==='file').id,path:'src/a.js',base:'one\ntwo\n',body:'one\n2\n',version:'v1',locked:'',...props});await settle();};
  return {...page,...editor,reply};
}

test('Git changes open in the editor as a diff, step through files and return to the list',async()=>{
  const {$,emit,sent,made,reply,window}=await review();
  assert.equal(sent.at(-1).path,'src/a.js');assert(!$('editor').hidden);assert.equal($('editorTitle').textContent,'a.js');
  emit('file',{id:'stale',path:'x',body:'x'});await settle();assert.equal(made.options,undefined);
  await reply();
  assert.equal(made.options.base,'one\ntwo\n');assert(made.options.diff && !made.options.editable);
  assert.match($('editorNote').textContent,/\+1−1src/);assert.equal($('editorPlace').textContent,'1/2');
  $('editorNext').click(); // Images aren't part of the walk.
  assert.equal(sent.at(-1).path,'b.js');assert.equal(sent.at(-1).old,'old.js');assert(made.destroyed);
  emit('error',{command:'file',id:sent.at(-1).id,error:'Binary files can’t be shown here.'});
  assert.match($('editorBody').textContent,/Binary/);
  assert(window.goBack());assert(!$('git').hidden);assert.equal(sent.at(-1).type,'changes');
  assert($('gitList').querySelector('.row').classList.contains('last'));
  assert(window.goBack());assert(!$('chat').hidden && $('git').hidden);
});

test('Git changes names what happened to each file, conflicts first, and keeps up with the agent',()=>{
  const {$,emit,start,sent,window}=app();start();
  const rows=()=>[...$('gitList').querySelectorAll('.row')].map(row=>[row.querySelector('span').firstChild.textContent,...[...row.querySelectorAll('.change-note span,.file-lines')].map(part=>part.textContent)].join(' '));
  const files=[{index:' ',work:'M',path:'src/a.js',added:3,deleted:1},{index:'D',work:' ',path:'src/gone.js',deleted:9},
    {index:'R',work:' ',path:'lib/b.js',old:'lib/old.js'},{index:'?',work:'?',path:'lib/new.js'},{index:'U',work:'U',path:'lib/both.js'}];
  $('changes').click();assert(!$('git').hidden);assert.match($('gitList').textContent,/Loading/);
  emit('changes',{id:'stale',branch:'x',files:[]});assert.match($('gitList').textContent,/Loading/);
  emit('changes',{id:sent.at(-1).id,branch:'main...origin/main [ahead 2]',files});
  assert.deepEqual(rows(),['both.js Conflict lib','a.js src +3−1','gone.js Deleted Staged src −9','b.js From old.js Staged lib','new.js New lib']);
  assert.equal($('gitNote').textContent,'main · ahead 2+3−10');assert.equal($('gitReview').textContent,'Review all 5 changes');assert($('gitFind').hidden);
  emit('idle');const again=sent.findLast(r=>r.type==='changes');
  emit('changes',{id:again.id,branch:'main',files:Array.from({length:31},(_,i)=>({index:' ',work:'M',path:`f${i}.js`}))});
  assert(!$('gitFind').hidden);$('gitQuery').value='f30';$('gitQuery').oninput();assert.equal(rows().length,1);
  assert(window.goBack());assert.equal(rows().length,31);assert(window.goBack());assert(!$('chat').hidden);
  $('changes').click();emit('changes',{id:sent.at(-1).id,branch:'main',files:[]});assert.match($('gitList').textContent,/Working tree clean/);
});

test('a comment on code joins the composer, can be changed, and is sent with the message',async()=>{
  const {$,made,sent,reply,local,emit}=await review();await reply();
  const say=text=>{$('noteText').value=text;$('noteText').oninput();$('noteAdd').click();};
  made.options.onLine({side:'new',line:1},false);assert.equal($('noteLines').textContent,'Line 1');
  made.options.onLine({side:'new',line:2},true);assert.equal($('noteLines').textContent,'Lines 1–2');
  assert($('noteAdd').disabled);say('Use words');
  assert($('annotate').hidden);assert.equal($('attachments').querySelectorAll('.note-chip').length,1);
  made.options.onLine({side:'old',line:2},false);assert.match($('noteLines').textContent,/removed/);say('Why remove $this?');
  const saved=JSON.parse([...local].find(([key])=>key.startsWith('notes:'))[1]);
  assert.deepEqual(saved.map(n=>n.quote),['one\n2','two']);
  made.options.onNote(saved[0].id);assert.equal($('noteText').value,'Use words');say('Spell it out');
  assert.equal($('editorComments').textContent.trim(),'2');
  $('editorComments').click();assert(!$('chat').hidden);assert(!$('send').hidden);
  $('draft').value='Please fix';$('send').click();
  const sentMessage=sent.findLast(r=>r.type==='prompt').message;
  assert.equal(sentMessage,'Please fix\n\nAddress these review comments:\n\n1. src/a.js:1-2\n> one\n> 2\nSpell it out\n\n'+
    '2. src/a.js:2 (removed, numbered as in the last commit)\n> two\nWhy remove $this?');
  assert.equal($('attachments').childElementCount,0);
  // A failed send keeps the comments, now as text.
  emit('error',{command:'prompt',error:'Offline'});assert.equal($('draft').value,sentMessage);
});

test('a comment alone can be sent, removed from the composer, and follows its line',async()=>{
  const {$,made,sent,reply}=await review();await reply();
  made.options.onLine({side:'new',line:2},false);$('noteText').value='Name it';$('noteAdd').onclick();
  $('editorComments').click();
  $('attachments').querySelector('.note-chip button').click();
  await reply({body:'zero\none\n2\n',version:'v2'});
  $('editorComments').click();assert.match($('attachments').textContent,/a\.js:3/);
  assert(!$('send').hidden);
  $('attachments').querySelector('.icon-btn').click();
  assert.equal($('attachments').childElementCount,0);assert($('send').hidden);
  assert(!sent.some(r=>r.type==='prompt'));
});

test('editing saves with the original line endings and guards newer changes and unsaved text',async()=>{
  const {$,made,sent,reply,emit,window,local,calls}=await review();await reply({body:'one\r\n2\r\n'});
  assert.equal(made.options.body,'one\n2\n');
  $('editorEdit').click();assert.equal($('editorEdit').textContent,'Save');await settle();made.type('one\nTWO\n');
  assert(window.goBack());assert.match($('sheetTitle').textContent,/Save your changes/);assert(!$('editor').hidden);$('close').click();
  $('editorEdit').click();
  const {type,body,version,id}=sent.at(-1);assert.deepEqual([type,body,version],['save_file','one\r\nTWO\r\n','v1']);
  emit('save_file',{id,conflict:true});assert.equal($('sheetTitle').textContent,'File changed');
  $('content').querySelector('.primary').click();assert.equal(sent.at(-1).force,true);
  emit('save_file',{id:sent.at(-1).id,version:'v3'});
  assert.equal($('editorEdit').textContent,'Edit');assert.deepEqual(calls.findLast(c=>c[0]==='setEditable'),['setEditable',false]);
  assert(!calls.some(c=>c[0]==='setDiff'),'a saved edit is still read as a diff');
  $('editorEdit').click();await settle();made.type('lost?\n');  emit('offline',{error:'Gone'});
  const kept=Object.values(JSON.parse(local.get('unsaved')))[0];
  assert.equal(kept.body,'lost?\n');assert.equal(kept.version,'v3');
});

test('a change can be undone from the diff, saved, or brought back',async()=>{
  const {$,made,sent,reply}=await review();await reply();
  made.options.onLine({side:'new',line:1},false);assert($('noteUndo').hidden,'nothing changed on this line');
  made.options.onLine({side:'new',line:2},false);assert(!$('noteUndo').hidden);$('noteUndo').click();await settle();
  assert.equal(made.options.body,'one\ntwo\n');assert($('annotate').hidden);assert.match($('editorNote').textContent,/Unsaved/);
  assert(!sent.some(r=>r.type==='save_file'),'nothing is written until it is saved');
  $('editorUndo').click();await settle();
  assert(made.options.diff);assert.equal(made.options.body,'one\n2\n');assert.equal($('editorEdit').textContent,'Edit');assert($('editorUndo').hidden);
  made.options.onLine({side:'new',line:2},false);$('noteUndo').click();await settle();
  assert.equal($('editorEdit').textContent,'Save');$('editorEdit').click();assert.equal(sent.at(-1).body,'one\ntwo\n');
});

test('searching, comparing and editing stay in the same view',async()=>{
  const {$,made,reply,calls}=await review();await reply();
  const first=made.options,last=()=>calls.at(-1);
  $('editorFind').click();assert.equal(last()[0],'find');
  $('editorDiff').click();assert.deepEqual(last(),['setDiff',false]);
  $('editorDiff').click();assert.deepEqual(last(),['setDiff',true]);
  $('editorEdit').click();assert.deepEqual(calls.slice(-2),[['setEditable',true],['focus',undefined]]);
  for(const [id,action] of [['editorIndent','indent'],['editorOutdent','outdent'],['editorRedo','redo']]) {$(id).click();assert.equal(last()[0],action);}
  await settle();assert.equal(made.options,first,'nothing was drawn again');
});

// The list of all changes, as vendor/diffs.js would draw it.
function fakeReview(window) {
  const made={notes:{},picked:[]};
  Object.assign(window.SonicDiffs ||= {},{
    compare:({before,after,name})=>({name,hunks:before===after?[]:[{additionLines:1,deletionLines:1}]}),
    readPatch:({name})=>({name,hunks:[{additionLines:2,deletionLines:0}]}),
    review(options) {
      made.options=options;
      return {setNotes:(key,list)=>{made.notes[key]=list;},pick:(key,lines)=>made.picked.push([key,lines]),lines:(key,side,from)=>`${key} ${side} ${from}`,
        jump:step=>made.at=(made.at || 0)+step,onScroll() {},find:()=>made.found=true,setWrap() {},scroll:0,destroy:()=>{made.destroyed=true;}};
    }
  });
  return made;
}

test('every change is read into one list, where comments, stepping and Find work across files',async()=>{
  const {$,emit,start,sent,window,local}=app([],false,null,{getSelection:()=>null});start();
  fakeEditor(window);const made=fakeReview(window);
  $('changes').click();
  emit('changes',{id:sent.at(-1).id,branch:'main',files:[{index:' ',work:'M',path:'a.js'},{index:'?',work:'?',path:'logo.png'},{index:'M',work:' ',path:'b.js'}]});
  assert.deepEqual([...$('gitList').querySelectorAll('.change-note span:first-child')].map(note=>note.textContent),['repo','New','Staged'].map((text,i)=>i?text:$('gitList').querySelector('bdi').textContent));
  $('gitReview').click();
  const asked=sent.filter(r=>r.type==='file');assert.deepEqual(asked.map(r=>r.path),['a.js','b.js'],'images are not read');
  for(const request of asked) emit('file',{id:request.id,path:request.path,base:'one\n',body:'two\n',version:'v',locked:''});
  await settle();await settle();
  assert.deepEqual(made.options.files.map(file=>!!file.diff),[true,false,true]);
  assert.match($('editorNote').textContent,/3 files\+2−2/);assert($('editorEdit').hidden && $('editorDiff').hidden);
  made.options.onLine('b.js',{side:'new',line:1},false);$('noteText').value='Why?';$('noteText').oninput();$('noteAdd').click();
  const saved=JSON.parse([...local].find(([key])=>key.startsWith('notes:'))[1]);
  assert.deepEqual([saved[0].path,saved[0].quote],['b.js','b.js new 1']);assert.equal(made.notes['b.js'].length,1);assert.equal(made.notes['a.js'].length,0);
  $('editorNext').click();assert.equal($('editorPlace').textContent,'2/3');
  $('editorFind').click();assert(made.found);
  made.options.onOpen('b.js');assert.equal(sent.at(-1).path,'b.js');assert(made.destroyed);
});

test('a conflicted file offers its conflicts and saves what was chosen',async()=>{
  const page=app([],false,null,{getSelection:()=>null}),{$,emit,start,sent,window}=page;start();
  const {made}=fakeEditor(window),body='<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n';
  const open=async(index,work)=>{
    $('changes').click();emit('changes',{id:sent.at(-1).id,branch:'main',files:[{index,work,path:'a.js'}]});$('gitList').querySelector('.row').click();
    emit('file',{id:sent.at(-1).id,path:'a.js',base:'a\n',body,version:'v1',locked:''});await settle();
  };
  await open(' ','M');assert.equal(made.kind,'code','markers alone, as in a test file, are not a conflict');window.goBack();
  await open('U','U');assert.equal(made.kind,'conflicts');assert.match($('editorNote').textContent,/1 conflict/);assert($('editorDiff').hidden);
  made.text='b\n';made.options.onResolve(0,body);await settle();
  assert.equal(made.kind,'code');assert.equal(made.options.body,'b\n');assert.doesNotMatch($('editorNote').textContent,/conflict/);
  $('editorUndo').click();await settle();assert.equal(made.kind,'conflicts');
  made.text='b\n';made.options.onResolve(0,body);await settle();
  $('editorEdit').click();assert.deepEqual([sent.at(-1).type,sent.at(-1).body],['save_file','b\n']);
});

test('unsaved recovery is kept separately for each file',async()=>{
  const {$,made,sent,reply,emit,local}=await review();
  await reply({path:'src/a.js',body:'a\n'});
  $('editorEdit').click();await settle();made.type('A\n');
  $('editorNext').click();
  await reply({path:'src/b.js',body:'b\n'});
  $('editorEdit').click();await settle();made.type('B\n');
  $('editorPrevious').click();
  await reply({path:'src/a.js',body:'server\n'});
  assert.equal(made.options.body,'A\n');
  assert.equal(JSON.parse(local.get('unsaved'))[`${home}\nsrc/b.js`].body,'B\n');
});

test('editing a review comment counts as a denial reason during approval',async()=>{
  const {$,made,sent,emit,reply,local}=await review();await reply();
  made.options.onLine({side:'new',line:1},false);$('noteText').value='first';$('noteAdd').onclick();
  const id=JSON.parse([...local].find(([k])=>k.startsWith('notes:'))[1])[0].id;
  emit('ready',{busy:true});
  emit('approval',{id:'ap',body:'npm test'});
  assert.equal($('deny').textContent,'Deny');
  made.options.onNote(id);
  $('noteText').value='updated';$('noteAdd').click();
  $('editorComments').click();
  assert.equal($('deny').textContent,'Deny and send');
  $('deny').click();
  assert.equal(sent.at(-1).value,'Deny');
  assert.equal(sent.at(-2).type,'steer');
  assert.match(sent.at(-2).message,/updated/);
});

test('unsaved text returns when its file opens again; locked files stay read-only',async()=>{
  const {$,made,sent,reply,local,emit}=await review();
  local.set('unsaved',JSON.stringify({cwd:home,path:'src/a.js',version:'v0',body:'mine\n'}));
  await reply();
  assert.equal(made.options.body,'mine\n');assert(made.options.editable);
  $('editorEdit').click();assert.equal(sent.at(-1).version,'v0');
  emit('save_file',{id:sent.at(-1).id,version:'v2'});assert.equal(local.get('unsaved'),'');
  $('editorNext').click();await reply({path:'b.js',body:'a\r\nb\n'});
  $('editorEdit').click();assert.match($('toast').textContent,/mixes line endings/);assert.equal($('editorEdit').textContent,'Edit');
});

test('thinking measures only reported reasoning and freezes once above the live reply',()=>{
  let now=0;
  const timers=new Set();
  const {$,emit,start}=app([],false,null,{
    Date:class extends Date {static now(){return now}},
    setTimeout:fn=>{timers.add(fn);return fn},clearTimeout:fn=>timers.delete(fn)
  });
  start();$('ideas').querySelector('button').click();$('send').click();
  assert($('thought').hidden);emit('activity',{body:'Waiting for the model…'});
  assert($('thought').hidden);assert.equal(timers.size,0);
  now=8000;emit('activity',{body:'Thinking…',thinking:true});
  assert.equal($('thoughtElapsed').textContent,'<1s');
  now+=2400;emit('state',{model:{id:'local'}});emit('activity',{body:'Thinking…',thinking:true});
  assert.equal(timers.size,1);
  const [tick]=timers;timers.delete(tick);tick();
  assert.equal($('thoughtElapsed').textContent,'2s');
  emit('delta',{body:'Hello'});assert($('thought').hidden);assert.equal(timers.size,0);
  now+=10000;emit('delta',{body:'!'});emit('answer',{body:'Hello!'});emit('idle');
  assert.equal($('messages').querySelectorAll('.thought-line').length,1);
  assert.equal($('messages').firstElementChild.textContent,'Thought 2s');
  assert.equal($('messages').querySelector('.markdown').textContent,'Hello!');
});

test('thinking text streams into a folded row that is not saved',()=>{
  const {$,emit,start,frames,local}=app();start();
  const draw=()=>{while(frames.length) frames.shift()();};
  $('ideas').querySelector('button').click();$('send').click();
  emit('thought',{body:'Not thinking yet'});assert(!$('messages').querySelector('.thought'));
  emit('activity',{body:'Thinking…',thinking:true});
  emit('thought',{body:'\n\n'});assert(!$('messages').querySelector('.thought'),'no row without text');
  emit('thought',{body:'Check the '});
  const box=$('messages').querySelector('.thought');
  assert.equal(box.querySelector('summary').textContent,'Thinking');
  assert(!box.open);draw();assert.equal(box.querySelector('div').textContent,'','drawn only once opened');
  box.open=true;box.ontoggle();emit('thought',{body:'tests'});draw();
  assert.equal(box.querySelector('div').textContent.trim(),'Check the tests');
  emit('delta',{body:'Done'});emit('answer',{body:'Done'});emit('idle');
  assert.match(box.querySelector('summary').textContent,/^Thought /);
  assert(!$('messages').querySelector('.thought-line'));
  assert(![...local.values()].some(value=>String(value).includes('Check the')));
});

test('replay, tools, approval, retry, abort and disconnect never count as thinking',()=>{
  const {$,emit,start}=app();start();
  emit('answer',{body:'Old reply',history:true});emit('ready',{busy:true});
  assert($('thought').hidden);assert(!$('messages').querySelector('.thought-line'));
  const think=()=>{emit('activity',{body:'Thinking…'});assert(!$('thought').hidden)};
  think();emit('activity',{body:'Retrying…'});assert($('thought').hidden);
  think();emit('tool',{id:'1',name:'bash',label:'pwd'});assert($('thought').hidden);
  emit('result',{id:'1',body:'path'});assert($('thought').hidden);
  think();emit('approval',{id:'request',body:'ls'});assert($('thought').hidden);
  $('deny').click();assert($('thought').hidden);
  think();$('send').click();assert($('thought').hidden);
  emit('activity',{body:'Thinking…'});assert($('thought').hidden);
  emit('idle',{aborted:true});assert(!$('messages').querySelector('.thought-line'));
  emit('ready',{busy:true});think();emit('offline');assert($('thought').hidden);
});

test('agent only, live activity, parallel groups, errors and turn boundaries',()=>{
  const {$,emit,start}=app();start();assert.equal($('mode'),null);
  $('ideas').querySelector('button').click();$('send').click();
  emit('activity',{body:'Thinking…'});assert.match($('activity').textContent,/Thinking/);
  for(let id=0;id<8;id++) emit('tool',{id,name:'read',label:`file${id}`});
  assert.match($('activity').textContent,/Reading file0/);
  for(let id=7;id>=0;id--) emit('result',{id,body:`result ${id}`,failed:id===1});
  const group=$('messages').querySelector('.operations');
  assert.match(group.textContent,/Explored 8 files/);assert.match(group.textContent,/1 failed/);
  group.click();assert.equal($('veil').dataset.view,'operations');
  const list=$('content');
  assert.equal(list.querySelectorAll('.call')[5].querySelector('.peek').textContent,'1result 5');
  assert.equal(list.querySelectorAll('.outcome')[1].getAttribute('aria-label'),'Failed');
  assert.equal(list.querySelectorAll('.outcome')[5].getAttribute('aria-label'),'Completed');
  emit('answer',{body:'ok'});emit('tool',{id:9,name:'edit',label:'file.md'});
  assert.equal(list.querySelectorAll('.call').length,8);assert.match($('activity').textContent,/Editing file.md/);
  emit('idle',{aborted:true});assert($('activity').hidden);
});

test('a running command shows its output as it arrives, and its page keeps the exact text',()=>{
  const {$,start,emit,copied,window}=app();start();
  const list=$('content'),lines=()=>[...list.querySelectorAll('.ln')].map(l=>l.textContent);
  const press=label=>list.querySelector(`[aria-label="${label}"]`).click();
  emit('tool',{id:'1',name:'bash',label:'ls -la'});
  $('messages').querySelector('.tool').click();
  assert.equal($('veil').dataset.view,'call','a single call opens by itself');
  assert.match(list.textContent,/Waiting for output/);
  press('Copy command');assert.equal(copied[0],'ls -la');
  emit('output',{id:'1',body:'one\ntwo'});assert.deepEqual(lines(),['one','two']);
  emit('output',{id:'1',body:'two\nthree',cut:true});
  assert.deepEqual(lines(),['Earlier output shows when it finishes','two','three']);
  emit('output',{id:'gone',body:'stray'});assert.equal(lines().length,3);
  press('Copy output');assert.equal(copied[1],'two\nthree');
  emit('tool',{id:'2',name:'find',label:'*.js'});
  assert.match(list.textContent,/1 of 2/,'a later call can be reached from here');
  emit('result',{id:'1',body:'a\n<b>'});
  assert.deepEqual(lines(),['a','<b>'],'the result replaces what was streamed');
  press('Copy output');assert.equal(copied[2],'a\n<b>');assert.equal(list.querySelector('b'),null);
  press('Next call');emit('result',{id:'2',body:'js'});assert.deepEqual(lines(),['js']);
  assert(window.goBack());assert.equal($('veil').dataset.view,'operations','back goes to the list');
  assert.match($('sheetTitle').textContent,/1 command, 1 search/);
  assert(window.goBack());assert(!$('veil').classList.contains('open'));
});

test('the list previews the end of a command and the start of other output',t=>{
  const {$,start,emit,window}=app();start();
  const calls=()=>[...$('content').querySelectorAll('.call')],peek=i=>[...calls()[i].querySelectorAll('.ln')].map(l=>l.textContent);
  emit('tool',{id:'1',name:'bash',label:'npm test'});emit('tool',{id:'2',name:'read',label:'a.txt',from:40});
  emit('tool',{id:'3',name:'edit',label:'b.txt',diff:' same\n-old\n+new\n+more'});
  emit('tool',{id:'4',name:'grep',label:'foo in src'});
  $('messages').querySelector('.operations').click();
  emit('output',{id:'1',body:'1\n2\n3\n4'});assert.deepEqual(peek(0),['2','3','4']);
  let focused=calls()[0].querySelector('.call-open');
  Object.defineProperty($('content').ownerDocument,'activeElement',{configurable:true,get:()=>focused});
  const proto=window.HTMLElement.prototype,focus=Object.getOwnPropertyDescriptor(proto,'focus');
  t.after(()=>focus ? Object.defineProperty(proto,'focus',focus) : delete proto.focus);
  proto.focus=function() {focused=this;};
  emit('output',{id:'1',body:'1\n2\n3\n4\n5'});assert.deepEqual(peek(0),['3','4','5']);
  assert($('content').ownerDocument.activeElement===calls()[0].querySelector('.call-open'),'streaming keeps the focus');
  emit('result',{id:'2',body:'w\nx\ny\nz'});assert.deepEqual(peek(1),['40w','41x','42y']);
  assert.match(calls()[1].textContent,/4 lines/);
  emit('result',{id:'3',body:'Done'});assert.match(calls()[2].querySelector('.call-gist').textContent,/\+2 −1/);
  assert.deepEqual(peek(2),['−old','+new','+more']);
  emit('result',{id:'4',body:'src/a.js:3:a foo\nsrc/a.js:9:foo b\nsrc/c.js:1:foo'});
  assert.match(calls()[3].textContent,/3 matches/);assert.equal(calls()[3].querySelectorAll('mark').length,2);
  calls()[3].querySelector('.call-open').click();
  assert.deepEqual([...$('content').querySelectorAll('.ln.file')].map(l=>l.textContent),['src/a.js','src/c.js']);
  assert.match($('content').querySelector('.call-note').textContent,/3 matches in 2 files/);
});

test('tool output is read however an agent writes it',()=>{
  const {start,run}=app();start();
  const read=(event,body,failed)=>JSON.parse(JSON.stringify(run('toolOutput')({event,result:{body,failed}}))),lines=o=>o.lines.map(l=>[l.n,l.text]);
  assert.deepEqual(lines(read({name:'read',label:'a',from:7},'    7→x\n    8→\n    9→y')),[[7,'x'],[8,''],[9,'y']]);
  assert.deepEqual(lines(read({name:'read',label:'a'},'1\tx\n2\ty')),[[1,'x'],[2,'y']]);
  assert.deepEqual(lines(read({name:'read',label:'a'},'2020: a\n1999: b')),[[1,'2020: a'],[2,'1999: b']],'numbers in a file are its text');
  const change=read({name:'edit',label:'a.js'},'a.js\n@@ -3,2 +3,2 @@\n same\n-old\n+new');
  assert.deepEqual([change.added,change.removed],[1,1]);assert.equal(change.lines.find(l=>l.kind==='add').n,4);
  const failed=read({name:'bash',label:'x'},'Exit code 2\nerror: no',true);
  assert.equal(failed.note,'Exit code 2');assert.equal(failed.lines[0].kind,'bad');
  assert.deepEqual(read({name:'grep',label:'(a+)+$'},'f:1:aaa').marks,[],'patterns are never run');
});

test('tool rows show titles, hide the project cd and step between calls',()=>{
  const {$,start,emit,copied}=app();start();
  const exact=`cd ${home}; npm test`;
  emit('tool',{id:'1',name:'bash',label:exact,title:'Run the tests'});
  emit('tool',{id:'2',name:'read',label:'src/a/file.js'});
  emit('tool',{id:'3',name:'bash',label:'cd /elsewhere && ls'});
  const group=$('messages').querySelector('.operations'),list=$('content'),label=i=>list.querySelectorAll('.call-label')[i].textContent;
  assert.match(group.textContent,/Running 3 operations/);assert.match($('activity').textContent,/Run the tests \+ 2 more/);
  assert.equal(group.querySelectorAll('.outcome svg').length,2,'one icon for each kind of work');
  group.click();
  assert.deepEqual([label(0),label(1),label(2)],['Run the tests','file.js','cd /elsewhere && ls']);
  list.querySelector('.call-open').click();
  assert.equal(list.querySelector('.command-line .code').textContent,'npm test');
  list.querySelector('[aria-label="Copy command"]').click();assert.equal(copied[0],exact);
  emit('result',{id:'1',body:'bad',failed:true});emit('result',{id:'2',body:'x'});
  assert.match(list.querySelector('.call-note').textContent,/Failed/);
  list.querySelector('[aria-label="Next call"]').click();
  assert.equal(list.querySelector('.call-path').textContent,'src/a/file.js');
  $('close').click();
  assert.match($('sheetTitle').textContent,/Running 1 command · 2 done · 1 failed/);
  assert.equal(list.querySelector('.call').dataset.state,'fail');
  $('close').click();assert(!$('veil').classList.contains('open'));
});

test('steering preserves stop and failed directions, a draft from before an approval is kept',()=>{
  const {$,sent,emit,start}=app();start();
  $('ideas').querySelector('button').click();$('send').click();
  $('draft').value='change direction';$('draft').oninput();$('steer').click();
  assert.equal(sent.at(-1).type,'steer');assert.equal($('draft').value,'');
  emit('error',{command:'steer',id:sent.at(-1).id,error:'not queued'});
  assert.equal($('draft').value,'change direction');assert.equal($('send').getAttribute('aria-label'),'Stop');
  emit('approval',{id:'a1',body:'echo <script>'});assert.equal($('approval').querySelector('script'),null);
  assert(!$('veil').classList.contains('open'));assert.equal($('deny').textContent,'Deny');$('deny').click();
  assert.equal(sent.at(-1).request,'a1');assert.equal(sent.at(-1).value,'Deny');assert($('approval').hidden);
  assert.equal($('draft').value,'change direction');
});

test('an approval sits above the composer, shows whole commands and can be denied with a reason',()=>{
  const {$,sent,emit,start}=app();start();
  const type=text=>{$('draft').value=text;$('draft').oninput();},card=$('approval');
  const press=label=>Array.from(card.querySelectorAll('button')).find(b=>b.textContent===label).click();
  type('Fix it');$('send').click();
  emit('approval',{id:'a1',title:'Run the UI tests',body:`cd ${home}; npm test`});
  assert(!card.hidden);assert.match(card.textContent,/Run this command\?/);
  assert.equal($('approvalTitle').textContent,'Run the UI tests');assert.equal(card.querySelector('pre').textContent,'npm test');
  assert.equal(card.querySelector('.approval-more'),null);
  assert.equal($('activityLabel').textContent,'Waiting for approval');
  type('use node instead');assert.equal($('deny').textContent,'Deny and send');
  type('');assert.equal($('deny').textContent,'Deny');
  type('use node instead');$('deny').click();
  assert.deepEqual(sent.slice(-2).map(r=>[r.type,r.message || r.value]),[['steer','use node instead'],['decision','Deny']]);
  assert.equal($('draft').value,'');assert(card.hidden);
  // A message that can't be sent must not turn into a denial without its reason.
  emit('approval',{id:'a2',body:'one\ntwo\nthree\nfour'});type('/compact');
  const count=sent.length;$('deny').click();assert.equal(sent.length,count);assert(!card.hidden);type('');
  assert.equal($('approvalTitle').textContent,'Run this command?');assert(card.querySelector('.clipped'));
  press('Show full command');assert.equal(card.querySelector('.clipped'),null);
  press('Show less');assert(card.querySelector('.clipped'));
  press('Allow all commands for this task');assert.equal(sent.at(-1).value,'Allow for task');
  emit('approval',{id:'a3',body:'WebFetch: https://example.com',action:true,grant:'WebFetch calls'});
  assert.equal($('approvalTitle').textContent,'Allow this action?');assert.match(card.textContent,/Allow all WebFetch calls for this task/);
  press('Allow once');assert.equal(sent.at(-1).request,'a3');assert.equal(sent.at(-1).value,'Allow once');
  emit('approval',{id:'a4',body:'ls'});emit('idle',{aborted:true});assert(card.hidden);
});

test('approvals: the composer button changes the thread, settings change new threads',()=>{
  const {$,sent,emit,start,local,choose}=app();start();
  const rows=()=>[...$('content').querySelectorAll('.access-list .row')],names=()=>rows().map(r=>r.querySelector('span').firstChild.textContent);
  assert.equal(sent.findLast(r=>r.type==='open').approvals,'edits');
  const state=(approvals,harness='pi',model={id:'local',name:'Example'})=>emit('state',{model,approvals,harness});
  state('edits');$('draft').value='x';$('draft').oninput();
  assert(!$('access').hidden);assert.equal($('access').getAttribute('aria-label'),'Approvals: Accept edits');
  $('access').click();assert.deepEqual(names(),['Ask','Accept edits','Full access']);
  assert.equal(rows()[1].getAttribute('aria-current'),'true');
  rows()[2].click();assert.equal(sent.at(-1).type,'set_approvals');assert.equal(sent.at(-1).mode,'full');
  state('full');assert.equal($('access').dataset.mode,'full');
  state('auto','claude',{id:'opus',auto:true});$('access').click();assert(names().includes('Auto'));$('close').click();
  state('edits','claude',{id:'old',auto:false});$('access').click();assert(!names().includes('Auto'));$('close').click();
  $('disconnect').click();prefs($,'Approvals').click();prefs($,'Ask').click();
  assert.equal(local.get('approvals'),'ask');assert.equal(prefs($,'Ask').getAttribute('aria-current'),'true');
});

test('a user can open and steer a subagent, navigate lineage and reopen the parent',()=>{
  const {$,emit,start,sent,local}=app();start();
  const parent=sent.at(-1).session;
  $('draft').value='Build feature';$('draft').oninput();$('send').click();
  $('draft').value='Parent draft';$('draft').oninput();
  const child={parent,cwd:home,title:'Check tests',session:'child',depth:1,time:Date.now()};
  emit('subagent',{thread:child,busy:true});emit('subagent',{thread:child,busy:true});
  assert.equal($('draft').value,'Parent draft');assert.equal($('projectTitle').textContent,'Build feature');
  assert.match($('lineage').getAttribute('aria-label'),/1 subagent · 1 running/);
  emit('approval',{session:'child',body:'echo secret',id:'question'});
  assert.match($('lineage').getAttribute('aria-label'),/1 to review/);
  $('lineage').click();const rows=$('familyCard').querySelectorAll('.row');
  assert.equal(rows.length,1);assert.match(rows[0].textContent,/Check tests.*Pi Durable.*Review/);
  rows[0].click();assert.equal(sent.at(-1).session,'child');assert($('family').hidden);
  emit('state',{session:'child',lineage:{self:child,children:[]}});emit('ready',{busy:true});
  assert.match($('lineage').getAttribute('aria-label'),/Parent: Build feature/);
  $('draft').value='Try unit tests';$('draft').oninput();$('steer').click();
  assert.equal(sent.at(-1).session,'child');assert.equal(sent.at(-1).type,'steer');
  $('lineage').click();$('familyCard').querySelector('.row').click();assert.equal(sent.at(-1).session,parent);
  emit('ready',{busy:true});assert.equal($('draft').value,'Parent draft');
  assert.equal(JSON.parse(local.get('threads')).filter(t=>t.parent===parent).length,1);
});

test('a subagent can use another harness and model, and its logo marks it everywhere',()=>{
  const {$,emit,start,sent}=app();start();
  const parent=sent.at(-1).session,logos=node=>[...node.querySelectorAll('.harness-logo use')].map(u=>u.getAttribute('href')).filter(id=>id.startsWith('#harness-'));
  $('draft').value='Build feature';$('draft').oninput();$('send').click();
  const child=(id,title,harness)=>({parent,cwd:home,title,session:id,depth:1,time:Date.now(),harness});
  emit('subagent',{busy:true,thread:{...child('one','Check tests','claude'),model:{id:'haiku',name:'Haiku'}}});
  emit('subagent',{busy:true,thread:child('two','Review UI','cursor')});
  assert.deepEqual(logos($('lineage')).sort(),['#harness-claude','#harness-cursor']);
  emit('tool',{id:'t',name:'subagent',label:'Check tests · Review UI · Later',tasks:[{title:'Check tests',harness:'claude'},{title:'Review UI',harness:'cursor'},{title:'Later'}]});
  const tool=$('messages').querySelector('.tool');
  assert.deepEqual(logos(tool),['#harness-claude','#harness-cursor','#harness-pi']);
  tool.click();
  const cards=$('content').querySelectorAll('.agent-card');
  assert.match(cards[0].textContent,/Check tests.*Claude · Haiku/);assert(cards[2].disabled,'not started yet');
  assert.equal(cards[0].querySelector('[data-tone]').getAttribute('data-tone'),'working');
  emit('approval',{session:'one',id:'q',body:'ls'});
  $('lineage').click();
  const row=[...$('familyCard').querySelectorAll('.row')].find(r=>/Check tests/.test(r.textContent));
  assert.deepEqual(logos(row),['#harness-claude']);assert.equal(row.querySelector('[data-tone]').getAttribute('data-tone'),'review');
  emit('idle',{session:'one'});
  assert.deepEqual(logos(row),['#harness-claude'],'a status change keeps the logo');
  assert.equal(row.querySelector('[data-tone]').getAttribute('data-tone'),'done');
  row.click();assert.equal(sent.at(-1).session,'one');assert.equal(sent.at(-1).harness,'claude');
  emit('ready');assert.deepEqual(logos($('lineage')),['#harness-claude']);assert.match($('lineage').getAttribute('aria-label'),/Parent: Build feature/);
});

test('subagents appear live in inbox filters and retain nested lineage on reattach',()=>{
  const root={session:'parent',cwd:home,title:'Task'},child={session:'child',parent:'parent',depth:1,cwd:home,title:'Worker'};
  const leaf={session:'leaf',parent:'child',depth:2,cwd:home,title:'Leaf'};
  const {$,emit,sent,local}=app([root]);emit('connected',{home,runs:{parent:false}});
  $('working').click();emit('subagent',{thread:child,busy:true});
  assert.equal($('workingCount').textContent,'2');assert.match($('content').textContent,/Worker.*Pi Durable subagent of Task/);
  const b=app([],false,local);b.emit('connected',{home,subagents:[leaf],runs:{parent:false,child:false,leaf:true}});
  assert.equal(b.$('reviewCount').textContent,'1');b.$('inReview').click();b.$('content').querySelector('.row').click();
  assert.equal(b.sent.at(-1).session,'leaf');b.emit('ready',{busy:true});
  b.$('lineage').click();assert.equal(b.$('familyCard').querySelectorAll('.row').length,3);
  assert(b.window.goBack());assert(b.$('family').hidden,'back closes the subagent list');assert(!b.$('chat').hidden);
  b.$('lineage').click();b.$('lineage').click();assert(b.$('family').hidden,'the badge toggles it');
  b.$('lineage').click();b.$('familyShade').click();assert(b.$('family').hidden,'a tap outside closes it');
  b.$('lineage').click();
  assert.match(b.$('familyCard').textContent,/Task.*Worker.*Leaf/);assert.equal(sent.length,0);
});

test('archived threads leave every list, keep their state and come back with their subagents',()=>{
  const threads=[{session:'parent',cwd:home,title:'Task',time:Date.now(),result:'Failed'},
    {session:'child',parent:'parent',depth:1,cwd:home,title:'Worker',time:Date.now()}];
  const {$,emit,sent,local}=app(threads);emit('connected',{home});
  const stored=()=>JSON.parse(local.get('threads'));
  const press=()=>$('recent').querySelector('.row').oncontextmenu({preventDefault(){}});
  assert($('archived').hidden);
  emit('subagent',{thread:threads[1],busy:true});
  press();assert(action($,'Archive').disabled);
  emit('idle',{session:'child'});press();action($,'Archive').click();
  assert(stored().every(t=>t.archivedAt && !t.result));
  assert.equal($('allCount').textContent,'0');assert.equal($('attentionCount').textContent,'0');
  assert.doesNotMatch($('recent').textContent,/Task|Worker/);assert.doesNotMatch($('workspaceList').textContent,/2/);
  assert.equal($('archivedCount').textContent,'2');
  $('allAgents').click();assert.doesNotMatch($('content').textContent,/Task|Worker/);
  $('archived').click();
  [...$('content').querySelectorAll('.row')].find(row=>/Worker/.test(row.textContent)).click();
  assert(stored().every(t=>!t.archivedAt));assert($('archived').hidden);
  assert.match($('recent').textContent,/Task/);assert.equal(sent.length,0);
});

test('subagents fold under their parent, wherever the parent is listed',()=>{
  const time=Date.now(),thread=(session,title,more)=>({session,title,cwd:home,time,harness:'claude',...more});
  const {$,emit,sent}=app([thread('leaf','Leaf',{parent:'w1',depth:2}),thread('other','Other'),
    thread('w1','Worker one',{parent:'root',depth:1}),thread('root','Root'),
    thread('w2','Worker two',{parent:'root',depth:1}),thread('quiet','Quiet',{parent:'other',depth:1})]);
  emit('connected',{home,runs:{root:false,w1:false,w2:false,leaf:false}});
  const names=(list,kind)=>[...list.querySelectorAll(kind)].map(row=>/Leaf|Worker one|Worker two|Root|Other|Quiet/.exec(row.textContent)[0]);
  const folds=()=>[...$('recent').querySelectorAll('.fold-head')].map(head=>head.textContent);
  assert.deepEqual(names($('recent'),'.row:not(.fold-row)'),['Root','Other']);
  assert.deepEqual(names($('recent'),'.fold-row'),['Worker one','Leaf','Worker two','Quiet']);
  assert.deepEqual(names($('recent'),'.deep'),['Leaf']);
  assert.deepEqual(folds(),['3 subagents3 running','1 subagentall done']);
  // It unfolds in place, and stays so while the summary and the rows follow each status.
  const head=()=>$('recent').querySelector('.fold-head');
  assert.equal(head().getAttribute('aria-expanded'),'false');assert($('recent').querySelector('.fold-body').inert);
  head().click();assert.equal(head().getAttribute('aria-expanded'),'true');
  emit('idle',{session:'w2'});assert.equal(folds()[0],'3 subagents2 running');
  assert.match($('recent').querySelectorAll('.fold-row')[2].textContent,/Worker two.*Finished/);
  emit('approval',{session:'w1',id:'q',body:'ls'});assert.equal(folds()[0],'3 subagents1 to review');
  assert.equal(head().getAttribute('aria-expanded'),'true');
  // Search results stand alone and name the parent.
  $('inboxSearch').click();
  const field=$('content').querySelector('input');field.value='worker two';field.oninput();
  assert.equal($('content').querySelector('.fold'),null);assert.match($('content').textContent,/subagent of Root/);
  $('close').click();
  // Pinning the parent brings its subagents along. Snoozing it leaves running ones in Active.
  openMenu($,'Root');action($,'Pin').click();assert.deepEqual(heads($),['Pinned 1','Active 1']);
  assert.equal(folds()[0],'3 subagents1 to review');assert.equal(head().getAttribute('aria-expanded'),'true');
  openMenu($,'Root');action($,'Snooze').click();action($,'In 1 hour').click();
  assert(names($('recent'),'.row:not(.fold-row)').includes('Worker one'));assert.match($('recent').textContent,/subagent of Root/);
  $('recent').querySelector('.fold-row').click();assert.equal(sent.at(-1).session,'leaf');
  // The open thread is never folded away in a list that marks it.
  emit('ready');$('menu').click();
  assert.equal($('content').querySelector('.fold-row[aria-current]').closest('.fold').className,'fold open');
});

test('subagents settle with their parent and come back with it',()=>{
  const time=Date.now(),{$,emit,local}=app([{session:'root',cwd:home,title:'Root',time},
    {session:'kid',parent:'root',depth:1,cwd:home,title:'Kid',time,result:'Failed'},
    {session:'leaf',parent:'kid',depth:2,cwd:home,title:'Leaf',time},
    {session:'early',parent:'root',depth:1,cwd:home,title:'Early',time,settledAt:time-1000}]);
  emit('connected',{home,runs:{leaf:false}});
  const stored=id=>JSON.parse(local.get('threads')).find(t=>t.session===id);
  openMenu($,'Root');assert(action($,'Settle').disabled,'a subagent is still working');$('close').click();
  emit('idle',{session:'leaf'});openMenu($,'Root');action($,'Settle').click();
  assert.deepEqual(heads($),['Settled 1']);assert.equal($('attentionCount').textContent,'0');
  assert.equal(stored('early').settledAt,time-1000);
  // Work on the parent brings back what was settled with it, not the one put away before.
  emit('subagent',{thread:{session:'root',cwd:home,title:'Root'},busy:true});
  assert(['root','kid','leaf'].every(id=>!stored(id).settledAt));assert(stored('early').settledAt);
  assert.match($('recent').querySelector('.fold-head').textContent,/^2 subagents/);
  emit('idle',{session:'root'});openMenu($,'Root');action($,'Settle').click();
  $('recent').querySelector('.section-head').click();openMenu($,'Root');action($,'Un-settle').click();
  assert(!stored('kid').settledAt && !stored('leaf').settledAt);assert(stored('early').settledAt);
});

// A sideways drag in two moves, held still before letting go.
function slide(window,node,to,waits) {
  const at=(type,x,time)=>{
    const e=new window.Event(type);Object.assign(e,{pointerId:1,button:0,clientX:x,clientY:0});
    Object.defineProperty(e,'timeStamp',{value:time});node.dispatchEvent(e);
  };
  node.setPointerCapture=()=>{};
  at('pointerdown',200,0);at('pointermove',200+to/2,50);at('pointermove',200+to,100);at('pointerup',200+to,300);
  for(const cb of waits.splice(0)) cb();
}
const layout={DOMMatrix:class {m41=0;},getComputedStyle:()=>({transform:'none'})};

test('approvals open as a deck, swiped right to allow and left to deny',()=>{
  const waits=[],{window,$,emit,sent}=app(['a','b','c'].map(session=>({session,cwd:home,title:'Task '+session})),false,undefined,{...layout,setTimeout:cb=>waits.push(cb)});
  emit('connected',{home,runs:{a:false,b:false,c:false}});emit('idle',{session:'c',failed:true});
  emit('approval',{session:'b',id:'q1',title:'Run tests',body:'npm test'});
  const cards=()=>[...$('requests').children],last=()=>{const {type,session,request,value}=sent.at(-1);return [type,session,request,value];};
  $('attention').click();const first=cards()[0];
  assert.match($('content').textContent,/Run tests.*Task c/,'approvals come before results');
  assert.equal([...first.querySelectorAll('button')].some(b=>/Allow|Deny/.test(b.textContent)),false);
  emit('approval',{session:'a',id:'q2',body:'one\ntwo\nthree\nfour'});
  assert.equal(cards()[0],first,'a new request leaves the card in hand alone');
  assert(cards()[1].inert);assert(cards()[1].querySelector('.approval-more'));
  slide(window,first,60,waits);assert(!sent.some(r=>r.type==='decision'),'a short drag springs back');
  slide(window,first,200,waits);assert.deepEqual(last(),['decision','b','q1','Allow once']);
  $('close').click();$('inReview').click();assert.equal(cards().length,1);assert(!cards()[0].inert);
  slide(window,cards()[0],-200,waits);assert.deepEqual(last(),['decision','a','q2','Deny']);
  assert($('requests').hidden);assert(!$('content').querySelector('.notice').hidden);assert(!sent.some(r=>r.type==='open'));
  emit('approval',{session:'a',id:'q3',body:'ls'});assert.equal(cards().length,1);
  emit('idle',{session:'a',aborted:true});assert($('requests').hidden,'a stopped thread asks nothing');
  // After a restart the command is unknown, so it can only be opened.
  emit('connected',{home,runs:{a:true}});$('inReview').click();assert.equal(cards()[0].querySelector('.output'),null);
  cards()[0].querySelector('.row').click();assert.equal(sent.at(-1).type,'open');
});

test('dragging an inbox thread archives it, with undo',()=>{
  const waits=[],{window,$,emit,local}=app([{session:'a',cwd:home,title:'Alpha',time:Date.now(),result:'Failed'},{session:'b',cwd:home,title:'Beta',time:Date.now()}],false,undefined,
    {...layout,setTimeout:cb=>waits.push(cb)});
  emit('connected',{home,runs:{b:false}});
  const find=name=>[...$('recent').querySelectorAll('.row')].find(r=>r.textContent.includes(name));
  const archived=()=>JSON.parse(local.get('threads')).filter(t=>t.archivedAt).map(t=>t.session);
  slide(window,find('Alpha'),-50,waits);assert.deepEqual(archived(),[],'a short drag springs back');
  slide(window,find('Beta'),-200,waits);assert.deepEqual(archived(),[],'a working thread stays');
  slide(window,find('Alpha'),-200,waits);assert.deepEqual(archived(),['a']);assert.equal(find('Alpha'),undefined);
  $('toast').querySelector('button').click();
  assert.deepEqual(archived(),[]);assert(find('Alpha'));assert.equal($('attentionCount').textContent,'1','undo brings its result back');
});

test('a message sits on the composer in view, and floats where there is none',()=>{
  const {$,start,window}=app();start();
  window.keyboardImage();assert.equal($('toast').nextElementSibling,$('composer'));assert(!$('toast').classList.contains('loose'));
  assert.equal($('toast').dataset.kind,'blocked');assert.match($('toastSaid').textContent,/Open a thread/);
  $('more').click();assert.equal($('toast').parentElement.tagName,'BODY','a sheet covers the composer');assert($('toast').classList.contains('loose'));
  $('close').click();assert.equal($('toast').nextElementSibling,$('composer'));
});

test('news from another thread opens it, and is dropped once it is old',()=>{
  const {$,emit,sent}=app([{session:'a',cwd:home,title:'Alpha'},{session:'b',cwd:home,title:'Beta'}]);
  emit('connected',{home,runs:{a:false,b:false}});
  const text=()=>$('toast').textContent,shown=()=>$('toast').classList.contains('show');
  emit('approval',{session:'a',id:'q1',body:'ls'});
  assert.match(text(),/Needs your approval.*Alpha.*Review/);assert.equal($('toastSaid').textContent,'Needs your approval: Alpha');
  emit('idle',{session:'b'});assert.match(text(),/Finished.*Beta/);
  $('toast').querySelector('button').click();
  assert.equal(sent.at(-1).session,'b');assert.equal(sent.at(-1).type,'open');
  assert(shown());assert.match(text(),/Alpha/,'the approval it covered comes back');
  emit('idle',{session:'a',aborted:true});assert.match(text(),/Stopped/);
  emit('ready',{session:'a',busy:true});assert(!shown(),'a thread that moved on takes its news along');
});

test('archiving the open thread releases its session and returns to the inbox',()=>{
  const {$,start,emit,sent,local}=app();start();
  const session=sent.at(-1).session;
  $('draft').value='Build feature';$('draft').oninput();$('send').click();
  $('more').click();$('threadState').click();assert(action($,'Archive').disabled);
  emit('idle');$('more').click();$('threadState').click();action($,'Archive').click();
  assert.deepEqual([sent.at(-1).type,sent.at(-1).session],['release',session]);
  assert(!$('projects').hidden);assert.equal(local.get('active'),'');
  assert.equal($('archivedCount').textContent,'1');
  $('archived').click();$('content').querySelector('.row').click();$('recent').querySelector('.row').click();
  assert.deepEqual([sent.at(-1).type,sent.at(-1).session],['open',session]);
});

const action=($,name)=>[...$('content').querySelectorAll('.row')].find(row=>row.textContent.includes(name));
const openMenu=($,title)=>[...$('recent').querySelectorAll('.row')].find(row=>row.textContent.includes(title))
  .oncontextmenu({preventDefault(){}});
const heads=$=>[...$('recent').querySelectorAll('.section-head')].map(head=>head.textContent);

test('threads move between pinned, active, snoozed and settled',()=>{
  const {$,emit,local}=app([{session:'a',cwd:home,title:'Alpha',time:Date.now()},
    {session:'b',cwd:home,title:'Beta',time:Date.now(),result:'Finished'},
    {session:'old',cwd:home,title:'Stale',time:Date.now()-8*86400000}]);
  emit('connected',{home});
  const stored=id=>JSON.parse(local.get('threads')).find(t=>t.session===id);
  const shown=()=>$('recent').textContent;
  // A week of inactivity settles a thread, without storing anything.
  assert.deepEqual(heads($),['Settled 1']);assert.doesNotMatch(shown(),/Stale/);assert(!stored('old').settledAt);
  $('recent').querySelector('.section-head').click();assert.match(shown(),/Stale/);
  openMenu($,'Stale');action($,'Un-settle').click();assert.deepEqual(heads($),[]);

  openMenu($,'Beta');action($,'Pin').click();assert.deepEqual(heads($),['Pinned 1','Active 2']);
  openMenu($,'Beta');action($,'Settle').click();
  assert(stored('b').settledAt && !stored('b').pinnedAt && !stored('b').result);
  openMenu($,'Alpha');action($,'Snooze').click();action($,'In 1 hour').click();
  assert(stored('a').snoozedUntil>Date.now());assert.match(heads($).join(),/Snoozed 1/);
  assert.doesNotMatch(shown(),/Alpha/);
  // Approvals wake a snoozed thread; new activity reopens a settled one.
  emit('approval',{session:'a',id:'q',body:'ls'});
  assert(!stored('a').snoozedUntil);assert.match(shown(),/Alpha.*Review/);
  emit('subagent',{thread:{session:'b',cwd:home,title:'Beta'},busy:true});
  assert(!stored('b').settledAt);assert.match(shown(),/Beta.*Running/);
});

test('the inbox states give way to one line when nothing is happening',()=>{
  const {$,emit}=app([{session:'a',cwd:home,title:'Alpha',time:Date.now()}]);emit('connected',{home});
  const rows=()=>['attention','working','inReview'].filter(id=>!$(id).hidden);
  assert.deepEqual(rows(),[]);assert(!$('caughtUp').hidden);
  emit('approval',{session:'a',id:'q',body:'ls'});assert.deepEqual(rows(),['inReview']);
  assert.match($('inReview').textContent,/Alpha/);assert($('caughtUp').hidden);
  emit('idle',{session:'a'});assert.deepEqual(rows(),['attention']);
  assert.equal($('attention').querySelector('use').getAttribute('href'),'#bellIcon');
  const empty=app();empty.emit('connected',{home});
  assert(empty.$('states').hidden);assert(empty.$('allAgents').hidden);
});

test('a long active list is shortened without hiding threads that need a look',()=>{
  const threads=Array.from({length:9},(_,i)=>({session:'t'+i,cwd:home,title:'Task '+i,time:Date.now()}));
  threads[7].result='Failed';
  const {$,emit}=app(threads);emit('connected',{home,runs:{t8:false}});
  assert.deepEqual([...$('recent').querySelectorAll('.row')].map(row=>row.textContent.match(/Task \d/)[0]),
    ['Task 0','Task 1','Task 2','Task 3','Task 4','Task 7','Task 8']);
  assert.equal($('recent').querySelector('.show-all').textContent,'Show all 9 active');
  $('recent').querySelector('.show-all').click();
  assert.equal($('content').querySelectorAll('.row').length,9);
});

test('an expired snooze shows as woken and sending reactivates a thread',()=>{
  const {$,start,emit,sent,local}=app();start();
  const session=sent.at(-1).session;
  const stored=()=>JSON.parse(local.get('threads'))[0];
  $('draft').value='Build';$('draft').oninput();$('send').click();emit('idle');
  $('more').click();$('threadState').click();action($,'Settle').click();assert(stored().settledAt);
  $('draft').value='More';$('draft').oninput();$('send').click();
  assert(!stored().settledAt);emit('idle');
  $('more').click();$('threadState').click();action($,'Snooze').click();action($,'Indefinitely').click();
  assert(stored().snoozedUntil);
  const b=app([{...stored(),session,snoozedUntil:Date.now()-1000}]);b.emit('connected',{home});
  assert.match(b.$('recent').textContent,/Build.*Woke/);
  // Waking an old thread by hand leaves it active.
  const c=app([{session:'old',cwd:home,title:'Old',time:1,snoozedUntil:Date.now()+1e9}]);c.emit('connected',{home});
  c.$('recent').querySelector('.section-head').click();openMenu(c.$,'Old');action(c.$,'Wake').click();
  assert.deepEqual(heads(c.$),[]);assert.match(c.$('recent').textContent,/Old/);
});

test('switch running threads without mixing drafts, approvals, steering, or stop',()=>{
  const {$,start,emit,sent,window,local,choose}=app();start();
  const type=text=>{$('draft').value=text;$('draft').oninput();};
  const first=sent.at(-1),a=first.session;
  type('First task');$('send').click();assert.equal(sent.at(-1).session,a);
  emit('activity',{body:'Thinking…'});type('First draft');
  $('more').click();assert(!$('new').disabled);$('new').click();choose();
  const second=sent.at(-1),b=second.session;assert.notEqual(a,b);
  assert($('thought').hidden);assert.equal($('draft').value,'');
  emit('ready',{session:b,epoch:second.epoch});
  type('Second task');$('send').click();type('Second draft');
  const approval={session:a,epoch:first.epoch,id:'a1',body:'echo private'};
  $('menu').click();assert.equal($('content').querySelectorAll('.thread-state').length,2);
  emit('approval',approval);
  assert.equal($('veil').dataset.view,'threads');assert($('menu').classList.contains('waiting'));
  assert.match($('content').textContent,/First task.*Review/);assert.doesNotMatch($('content').textContent,/private/);
  emit('answer',{session:a,epoch:second.epoch,body:'wrong thread'});
  assert.doesNotMatch($('messages').textContent,/wrong thread/);
  $('content').querySelectorAll('.threads .row')[1].click();
  const reopened=sent.at(-1);assert.equal(reopened.session,a);assert(reopened.epoch>second.epoch);
  emit('ready',{session:a,epoch:reopened.epoch,busy:true});
  emit('approval',{...approval,epoch:reopened.epoch});
  assert.equal($('approval').querySelector('pre').textContent,'echo private');
  assert.equal($('deny').textContent,'Deny');$('deny').click();assert.equal(sent.at(-1).session,a);
  assert.equal($('draft').value,'First draft');$('steer').click();
  assert.equal(sent.at(-1).type,'steer');assert.equal(sent.at(-1).session,a);
  assert(window.goBack());assert(!$('projects').hidden);
  $('recent').querySelector('.row').click();assert.equal(sent.at(-1).session,b);
  emit('ready',{session:b,busy:true});assert.equal($('draft').value,'Second draft');
  emit('idle',{session:a,epoch:reopened.epoch});assert.equal(local.get('pending:'+a),'');
  assert.equal(local.get('pending:'+b),'Second task');assert.equal($('status').textContent,'Running');
  $('send').click();assert.equal(sent.at(-1).type,'abort');assert.equal(sent.at(-1).session,b);
});

test('reattached WebView shows pending and running threads while viewing an idle thread',()=>{
  const threads=['a','b','c'].map(session=>({cwd:home,session,title:'Task '+session}));
  const {$,sent,emit}=app(threads);
  emit('connected',{home,live:{...threads[2],epoch:8},runs:{a:true,b:false}});
  assert.equal(sent.at(-1).epoch,9);emit('ready',{session:'c'});
  assert($('menu').classList.contains('waiting'));$('menu').click();
  const states=Array.from($('content').querySelectorAll('.thread-state'));
  assert.deepEqual(states.map(n=>n.textContent),['Review','Running','']);
  emit('idle',{session:'b',epoch:6});assert.equal(states[1].textContent,'Finished');
  assert($('menu').classList.contains('waiting'));
  emit('closed',{session:'a',epoch:5,error:'stopped'});assert(!$('menu').classList.contains('waiting'));
  assert.equal($('status').textContent,'Ready');assert.equal($('veil').dataset.view,'threads');
});

test('artifact browser renders Markdown as text, delegates HTML and supports images',()=>{
  const {$,sent,emit,start}=app();start();
  for(const [format,body] of [['markdown','# Title\n<script>bad</script>'],['image/png','iVBORw=='],['html','<script>bad</script>']]) {
    $('artifacts').click();emit('artifacts',{id:sent.at(-1).id,path:'',paths:['file.md']});
    $('filesList').querySelector('.row').click();emit('artifact',{id:sent.at(-1).id,path:'file.md',name:'file',format,body});
    assert.equal($('content').querySelector('script'),null);
    if(format==='markdown') assert.equal($('content').querySelector('h1').textContent,'Title');
    if(format==='image/png') assert.match($('content').querySelector('img').src,/^data:image\/png/);
    if(format==='html') assert(sent.some(e=>e.type==='nativeHTML'));
    $('close').click();
  }
});

test('Files lists changes first, then the newest, and searches, filters and browses folders',()=>{
  const {$,sent,emit,start,window}=app();start();
  const rows=()=>[...$('filesList').querySelectorAll('.row')],names=()=>rows().map(row=>row.querySelector('span').firstChild.textContent);
  const view=name=>[...$('filesViews').querySelectorAll('button')].find(chip=>chip.textContent.startsWith(name));
  const find=text=>{$('filesQuery').value=text;$('filesQuery').oninput();};
  const now=Date.now(),day=864e5,build=Array.from({length:101},(_,i)=>`build/${i}.js`);
  const paths=['README.md','logo.png','src/app.ts','src/ui/new.ts','src/ui/old.ts',...build];
  const listed={paths,times:[now-2*day,now-60000,now-9*day,now-9*day,now-30*day,...build.map(()=>now)],bytes:paths.map(()=>2048),ignored:['build/'],
    files:[{index:' ',work:'M',path:'src/app.ts',added:3,deleted:1},{index:'?',work:'?',path:'src/ui/new.ts'}]};
  $('artifacts').click();const first=sent.at(-1);
  assert.equal(first.type,'artifacts');assert(!$('files').hidden && $('chat').hidden);assert.match($('filesList').textContent,/Loading/);
  emit('artifacts',{id:'stale',paths:['wrong']});assert.match($('filesList').textContent,/Loading/);
  emit('artifacts',{id:first.id,...listed});
  // A build's output stays out of the way.
  assert.deepEqual(names(),['app.ts','new.ts','logo.png','README.md','old.ts']);
  assert.deepEqual([...$('filesList').querySelectorAll('h3')].map(h=>h.textContent),['Changed since last commit','Last 24 hours','This week','Earlier']);
  assert.deepEqual(rows().slice(0,3).map(row=>row.querySelector('.file-lines')?.textContent),['+3−1','New',undefined]);
  view('Changed').click();assert.deepEqual(names(),['app.ts','new.ts']);
  view('Images').click();const thumb=sent.at(-1);assert.equal(thumb.type,'artifact');assert.equal(thumb.path,'logo.png');
  emit('artifact',{id:thumb.id,format:'image/png',body:'Zg=='});assert.equal($('veil').classList.contains('open'),false);
  view('Recent').click();find('build/7.js');assert.equal(names()[0],'7.js');find('zzz');assert.match($('filesList').textContent,/No files found/);
  assert(window.goBack());assert.equal($('filesQuery').value,'');
  // Folders open one at a time, and Back goes up.
  view('Folders').click();assert.deepEqual(names(),['build','src','logo.png','README.md']);
  rows()[1].click();assert.deepEqual(names(),['ui','app.ts']);assert.match(rows()[0].textContent,/2 files · 1 changed/);
  rows()[0].click();assert.deepEqual(names(),['new.ts','old.ts']);assert.match(rows()[1].textContent,/2.0 KB/);
  find('app');assert.match($('filesList').textContent,/Nothing in ui matches/);find('');
  // Back from a file, the same folder is there and is read again.
  rows()[1].click();assert(!$('editor').hidden);assert.equal(sent.at(-1).path,'src/ui/old.ts');
  assert(window.goBack());assert(!$('files').hidden);assert(rows()[1].classList.contains('last'));
  emit('artifacts',{id:sent.at(-1).id,...listed,paths:paths.filter(path=>!path.startsWith('src/ui/')),files:[]});
  assert.deepEqual(names(),['app.ts']); // The folder is gone, so the one above it shows.
  assert(window.goBack());assert.equal(names()[0],'build');
  emit('approval',{body:'ls',title:'Run'});assert.match($('toast').textContent,/Needs your approval/);
  assert(window.goBack());assert(!$('chat').hidden && $('files').hidden);
});

test('fresh WebView restores active session, drafts and interrupted prompts without resending',()=>{
  const a=app();a.start();const session=a.sent.at(-1).session;
  a.$('draft').value='hello';a.$('draft').oninput();a.$('send').click();
  a.$('draft').value='draft';a.$('draft').oninput();
  const b=app([],false,a.local);b.emit('connected',{home});assert.equal(b.sent.at(-1).session,session);
  b.emit('history');b.emit('ready');assert.equal(b.$('draft').value,'hello\ndraft');assert(!b.sent.some(r=>r.type==='prompt'));
  const c=app([],false,a.local);c.emit('connected',{home,live:{cwd:home,session}});assert(c.sent.at(-1).resume);
  c.emit('ready',{busy:true});assert.equal(c.$('send').getAttribute('aria-label'),'Stop');
});

test('sheet supports rapid reversal, cancellation, flick, Escape and back',()=>{
  const {$,document,window}=app();
  const grip=$('grip');
  $('sheet').getBoundingClientRect=()=>({height:400,bottom:800});
  $('veil').getBoundingClientRect=()=>({bottom:800});
  grip.setPointerCapture=()=>{};
  const pointer=(y,timeStamp)=>({pointerId:1,isPrimary:true,button:0,clientY:y,timeStamp,target:grip});
  for(let i=0;i<5;i++) { $('install').click();$('close').click(); }
  $('install').click();
  grip.onpointerdown(pointer(0,0));grip.onpointermove(pointer(40,100));
  assert.equal($('sheet').style.transform,'translateY(40px)');
  grip.onpointercancel(pointer(40,100));
  assert($('veil').classList.contains('open'));
  grip.onpointerdown(pointer(0,120));grip.onpointermove(pointer(60,145));grip.onpointerup(pointer(60,155));
  assert(!$('veil').classList.contains('open'));
  $('install').click();
  const escape=new window.Event('keydown');escape.key='Escape';document.dispatchEvent(escape);
  assert.equal($('veil').getAttribute('aria-hidden'),'true');
  assert.equal(window.goBack(),false);
});

const tab=(ui,id)=>ui.$('content').querySelector(`[data-tab=${id}]`);
function newThread(ui) {
  ui.emit('connected',{home});ui.$('browse').click();
  ui.emit('folders',{cwd:home,parent:'/data',names:[]});ui.document.querySelector('.path-open').click();
}
const gpt={id:'gpt',name:'GPT',provider:'openai'},auto={id:'composer-2',name:'Composer 2',provider:'cursor'};

test('a new thread has no harness until the user picks one, even with an old saved default',()=>{
  const ui=app([],false,new Map([['defaultHarness','pi']])),{$,sent,emit,window}=ui;newThread(ui);
  assert(!sent.some(e=>e.type==='open' || e.type==='harness_models'));
  assert.equal($('veil').dataset.view,'models');assert.equal($('content').querySelector('.harness-tab.selected'),null);
  assert.match($('content').textContent,/Pi Durable.*Cursor.*OpenCode/);
  assert(window.goBack());assert(!$('model').hidden && !$('model').disabled);
  assert.match($('model').textContent,/Choose harness/);assert.equal($('status').textContent,'Choose a harness');
  $('draft').value='Fix it';$('draft').oninput();assert(!$('send').disabled);$('send').click();
  assert.equal($('veil').dataset.view,'models');assert.equal($('draft').value,'Fix it');
  assert(!sent.some(e=>e.type==='prompt'));
  const open=ui.choose('cursor',[auto]);
  assert.equal(open.type,'open');assert.equal(open.harness,'cursor');
  assert.deepEqual(open.model,{provider:'cursor',id:'composer-2'});
  emit('ready');assert.equal($('draft').value,'Fix it');$('send').click();
  assert.equal(sent.at(-1).type,'prompt');
});

test('a thread waiting for its harness is restored to the choice, not to the previous live thread',()=>{
  const a=app();a.start();const live=a.sent.at(-1);
  a.$('more').click();a.$('new').click();
  const waiting=JSON.parse(a.local.get('active')).session;assert.notEqual(waiting,live.session);
  const b=app([],false,a.local);b.emit('connected',{home,live});
  assert.equal(b.$('status').textContent,'Choose a harness');assert(!b.sent.some(e=>e.type==='open'));
  assert.equal(b.choose('opencode',[gpt]).session,waiting);
  const c=app([],false,b.local);c.emit('connected',{home});
  assert.equal(c.sent.at(-1).session,waiting);assert.equal(c.sent.at(-1).harness,'opencode');
});

test('harness can change until the first message; afterwards another harness starts a new thread',()=>{
  const ui=app(),{$,sent,emit}=ui;newThread(ui);
  const first=ui.choose('pi',[gpt]);emit('ready');
  $('model').click();$('content').querySelector('.quick-all').click();emit('levels',{levels:[]});emit('models',{models:[gpt]});
  const swapped=ui.choose('cursor',[auto]);
  assert.equal(swapped.session,first.session);assert.equal(swapped.harness,'cursor');emit('ready');
  $('draft').value='Go';$('draft').oninput();$('send').click();emit('idle');
  $('model').click();$('content').querySelector('.quick-all').click();emit('levels',{levels:[]});emit('models',{models:[auto]});
  assert.match($('content').textContent,/CursorThis thread.*Pi DurableStarts a new thread/);
  tab(ui,'pi').click();assert.match($('content').textContent,/Starts a new thread/);
  $('content').querySelector('.model-row').click();
  assert.equal(sent.at(-1).type,'open');assert.equal(sent.at(-1).harness,'pi');
  assert.notEqual(sent.at(-1).session,first.session);assert.equal(sent.at(-1).cwd,home);
  assert.equal(JSON.parse(ui.local.get('threads'))[0].harness,'cursor');
});

test('stored threads without a harness reopen without asking',()=>{
  const {$,sent,emit}=app([{session:'old',cwd:home,title:'Old'}]);emit('connected',{home});
  $('recent').querySelector('.row').click();
  assert.equal(sent.at(-1).type,'open');assert.equal(sent.at(-1).harness,undefined);
  emit('state',{harness:'pi',model:gpt});emit('ready');assert.match($('model').textContent,/GPT/);
});

test('a failed harness can be retried with the same model or replaced',()=>{
  const ui=app(),{$,sent,emit}=ui;newThread(ui);
  const first=ui.choose('opencode',[gpt]);emit('error',{command:'open',error:'No CLI'});
  const press=text=>[...$('messages').querySelectorAll('button')].find(b=>b.textContent===text).click();
  press('Try again');assert.equal(sent.at(-1).session,first.session);assert.deepEqual(sent.at(-1).model,first.model);
  emit('error',{command:'open',error:'No CLI'});press('Choose another harness');
  assert.equal(ui.choose('pi',[gpt]).harness,'pi');
});

test('favorites span harnesses, keep old entries and never confuse equal model ids',()=>{
  const old=[{provider:'openai',id:'gpt'},{provider:'cursor',id:'composer-2'},{provider:'openai',id:'openai:gpt'}];
  const ui=app([],false,new Map([['favoriteModels',JSON.stringify(old)]])),{$,sent}=ui;newThread(ui);
  tab(ui,'favorites').click();
  const rows=()=>[...$('content').querySelectorAll('.model-row')];
  assert.deepEqual(rows().map(r=>r.querySelector('.model-badge>span').textContent),['Pi Durable','Cursor','OpenCode']);
  rows()[0].querySelector('.model-fav').click();assert.equal(rows().length,2);
  assert(!sent.some(e=>e.type==='open'));
  rows()[1].click();assert.equal(sent.at(-1).harness,'opencode');assert.equal(sent.at(-1).model.id,'openai:gpt');
});

test('a signed-out agent sends you to its Settings page, which signs in without request loops',()=>{
  const ui=app(),{$,sent,emit}=ui;newThread(ui);tab(ui,'cursor').click();
  const count=type=>sent.filter(e=>e.type===type).length;
  const listed=text=>[...$('preferences').querySelectorAll('button')].find(b=>!b.hidden && b.textContent===text);
  emit('error',{command:'harness_models',harness:'cursor',error:'Sign in to Cursor to use it, or set CURSOR_API_KEY.'});
  emit('cursor_auth_status',{cursor:{phase:'idle',sdkReady:true,signedIn:false}});
  assert.equal(count('harness_models'),1);assert.equal(count('cursor_auth_status'),1);
  assert(tab(ui,'cursor'),'the open tab stays');
  assert.doesNotMatch($('content').textContent,/Sign in to Cursor(?! to use)/);
  [...$('content').querySelectorAll('button')].find(b=>b.textContent==='Open Settings').click();
  assert.equal($('preferences').hidden,false);assert.equal($('preferences').dataset.page,'cursor');
  listed('Sign in to Cursor').click();assert.equal(sent.at(-1).type,'cursor_auth_start');
  emit('cursor_auth',{phase:'waiting',flowId:'f',authorizationUrl:'https://cursor.com/x',sdkReady:true});
  assert(listed('Cancel sign-in') && !listed('Sign in to Cursor'));
  emit('cursor_auth_start',{cursor:{phase:'idle',sdkReady:true,signedIn:false}});
  ui.window.goBack();ui.window.goBack();assert.match($('preferences').textContent,/1 thing to finishSign in to Cursor/);
  listed('Sign in').click();
  emit('cursor_auth_status',{cursor:{phase:'idle',sdkReady:true,signedIn:true,canSignOut:true}});
  assert(listed('Sign out of Cursor') && !listed('Sign in to Cursor'));
  ui.window.goBack();assert.match(prefs($,'Cursor').textContent,/Signed in/);
  ui.window.goBack();assert.doesNotMatch($('preferences').textContent,/to finish/);
});

test('only agents that are set up are offered; the rest are set up in Settings',()=>{
  const favorites=[{harness:'claude',provider:'claude',id:'opus',name:'Opus'},{harness:'codex',provider:'codex',id:'x',name:'Codex X'}];
  const ui=app([],false,new Map([['agents','{}'],['favoriteModels',JSON.stringify(favorites)]])),{$,sent,emit}=ui;newThread(ui);
  assert(ui.checks.length);assert.match($('content').textContent,/Checking your agents/);
  for(const [harness,state] of Object.entries({pi:'ready',claude:'ready',codex:'signed_out',cursor:'missing',opencode:'missing',antigravity:'missing'}))
    emit('harness_status',{harness,state});
  const tabs=()=>[...$('content').querySelectorAll('.harness-tab')].map(t=>t.dataset.tab);
  assert.deepEqual(tabs(),['favorites','pi','claude']);
  assert.doesNotMatch($('content').querySelector('.harness-list').textContent,/Codex|Cursor/);
  tab(ui,'favorites').click();assert.match($('content').textContent,/Opus/);assert.doesNotMatch($('content').textContent,/Codex X/);
  $('close').click();$('model').click();
  [...$('content').querySelectorAll('.row')].find(r=>/Manage agents/.test(r.textContent)).click();
  assert.equal($('preferences').dataset.page,'agents');
  assert.match(prefs($,'Codex').textContent,/Not signed in/);assert.match(prefs($,'Cursor').textContent,/Not set up/);
  prefs($,'OpenCode').click();
  [...$('preferences').querySelectorAll('button')].find(b=>b.textContent==='Set up OpenCode').click();
  assert.equal(sent.at(-1).type,'harness_models');assert.equal(sent.at(-1).harness,'opencode');
  emit('harness_models',{harness:'opencode',models:[gpt]});
  assert.match($('preferences').textContent,/OpenCode is ready/);
  assert.equal(JSON.parse(ui.local.get('agents')).opencode,'ready');
});

test('switches in Settings decide which ready agents are offered',()=>{
  const ui=app(),{$,sent,emit}=ui;newThread(ui);$('close').click();$('disconnect').click();prefs($,'Agents').click();
  const toggle=id=>$('preferences').querySelector(`[data-agent=${id}]`);
  assert.equal(toggle('cursor').getAttribute('aria-checked'),'true');
  toggle('cursor').click();assert.equal(toggle('cursor').getAttribute('aria-checked'),'false');
  assert.deepEqual(JSON.parse(ui.local.get('agentsOff')),['cursor']);
  emit('harness_status',{harness:'codex',state:'signed_out'});
  assert.equal(toggle('codex').getAttribute('aria-checked'),'false');
  toggle('codex').click();assert.equal($('preferences').dataset.page,'codex');
  ui.window.goBack();emit('harness_status',{harness:'codex',state:'ready'});
  assert.equal(toggle('codex').getAttribute('aria-checked'),'true');
  ui.window.goBack();ui.window.goBack();
  const asked=ui.checks.length;$('model').click();
  assert.equal(tab(ui,'cursor'),null);assert(tab(ui,'codex'));assert.equal(ui.checks.length,asked);
});

test('an agent that is off is never asked about, listed or opened until it is turned on',()=>{
  const thread={session:'one',cwd:home,title:'One',harness:'cursor'};
  const ui=app([thread],false,new Map([['threads',JSON.stringify([thread])],['agentsOff','["cursor"]'],['kept:chat:one',JSON.stringify([{kind:'answer',body:'Old reply',history:true}])]]));
  const {$,sent,checks,emit}=ui;emit('connected',{home});
  assert.deepEqual(checks.map(r=>r.type),['agents_off','harness_status','preload']);assert.deepEqual([...checks[0].off],['cursor']);
  $('recent').querySelector('.row').click();
  assert(!sent.some(r=>r.type==='open'));assert.match($('messages').textContent,/Old reply.*Cursor is turned off/);
  $('model').click();assert.equal(tab(ui,'cursor'),null);$('close').click();
  $('disconnect').click();prefs($,'Agents').click();
  assert.match($('preferences').textContent,/CursorOff/);
  assert(!sent.some(r=>r.type==='cursor_auth_status' || r.harness==='cursor'));
  ui.window.goBack();ui.window.goBack();
  [...$('messages').querySelectorAll('button')].find(b=>b.textContent==='Turn on Cursor').click();
  assert.equal(sent.at(-1).type,'open');assert.equal(ui.local.get('agentsOff'),'[]');
  assert.deepEqual([...checks.findLast(r=>r.type==='agents_off').off],[]);
});

test('turning off the open thread’s agent closes it, but a running task finishes first',()=>{
  const ui=app(),{$,sent,emit}=ui;newThread(ui);ui.choose('cursor',[auto]);emit('ready');
  $('draft').value='Go';$('draft').oninput();$('send').click();emit('user',{body:'Go'});
  $('disconnect').click();prefs($,'Agents').click();$('preferences').querySelector('[data-agent=cursor]').click();
  assert.doesNotMatch($('messages').textContent,/turned off/);
  emit('answer',{body:'Finished'});emit('idle');
  assert.match($('messages').textContent,/Finished.*Cursor is turned off/);assert($('send').disabled);
});

test('every harness shows its embedded logo without a network request',()=>{
  let fetched=0;
  const ui=app([],false,null,{fetch:async()=>{fetched++;return {ok:false};}}),{$,document}=ui;newThread(ui);
  const logos=[...$('content').querySelectorAll('.harness-tab .harness-logo use')].map(u=>u.getAttribute('href'));
  assert.deepEqual(logos,['#harness-pi','#harness-cursor','#harness-opencode','#harness-claude','#harness-codex','#harness-antigravity']);
  for(const href of logos) assert(document.querySelector(href),href);
  assert.equal(fetched,0);
  ui.choose('cursor',[auto]);assert.equal($('model').querySelector('use').getAttribute('href'),'#harness-cursor');
  assert.equal(fetched,0);
});

test('bundled tools offer Pi only; the Termux runtime offers every harness',()=>{
  const favorite=new Map([['favoriteModels',JSON.stringify([{harness:'claude',provider:'claude',id:'opus',name:'Opus'}])]]);
  const termux=app([],false,new Map(favorite));newThread(termux);
  assert(tab(termux,'claude'));tab(termux,'favorites').click();assert.match(termux.$('content').textContent,/Opus/);
  const bundled=app([],false,new Map(favorite),{},{embedded:()=>true,runtime:()=>'bundled',provider:()=>'openai'});
  bundled.emit('connected',{home,live:{cwd:home,session:'s',epoch:1}});bundled.emit('ready');
  bundled.$('model').click();assert.doesNotMatch(bundled.$('content').textContent,/Opus/);
  bundled.$('content').querySelector('.quick-all').click();
  assert(tab(bundled,'pi'));
  for(const id of ['cursor','opencode','claude']) assert.equal(tab(bundled,id),null,id);
  tab(bundled,'favorites').click();assert.doesNotMatch(bundled.$('content').textContent,/Opus/);
});

const claudeModels=[{id:'opus',name:'Opus',provider:'claude'},{id:'haiku',name:'Haiku',provider:'claude'}];
function claudeThread(favorites) {
  const ui=app([],false,new Map([['favoriteModels',JSON.stringify(favorites || [])]]));newThread(ui);
  ui.choose('claude',claudeModels);
  ui.emit('state',{harness:'claude',model:claudeModels[0],level:'low'});ui.emit('ready');return ui;
}
function drag(ui,...points) {
  const track=ui.$('content').querySelector('.effort-track');
  track.getBoundingClientRect=()=>({left:0,width:400});
  const [first,...rest]=points;
  track.onpointerdown({button:0,clientX:first,pointerId:1});
  for(const x of rest) track.onpointermove({clientX:x});
  return ()=>track.onpointerup();
}
test('the quick menu sets reasoning once per drag, without closing or loading models',()=>{
  const ui=claudeThread(),{$,sent,emit,window}=ui,count=type=>sent.filter(e=>e.type===type).length;
  assert.match($('model').textContent,/Opus.*Low/);
  const before=count('get_available_models');$('model').click();
  assert.equal($('veil').dataset.view,'quick');assert.equal(count('get_available_models'),before);
  assert.match($('content').textContent,/Star a model.*Loading/);
  emit('levels',{levels:['low','medium','high','xhigh']});
  assert.equal($('content').lastElementChild.className,'effort');
  const release=drag(ui,10,150,250,399);
  assert.equal(count('set_thinking_level'),0);assert.match($('model').textContent,/Extra high/);
  release();assert.equal(count('set_thinking_level'),1);assert.equal(sent.at(-1).level,'xhigh');
  assert.equal($('veil').dataset.view,'quick');assert($('veil').classList.contains('open'));
  drag(ui,399)();assert.equal(count('set_thinking_level'),1,'an unchanged level is not sent');
  const track=$('content').querySelector('.effort-track');
  track.onkeydown({key:'ArrowLeft',preventDefault(){}});assert.equal(sent.at(-1).level,'high');
  assert.equal(track.getAttribute('aria-valuetext'),'High');
  emit('error',{command:'set_thinking_level',id:sent.at(-1).id,error:'Busy'});assert.equal(sent.at(-1).type,'get_state');
  emit('state',{harness:'claude',model:claudeModels[0],level:'low'});assert.equal(track.getAttribute('aria-valuetext'),'Low');
  assert(window.goBack());assert(!$('veil').classList.contains('open'));
});

test('favorites remember reasoning and restore it after the model changes',()=>{
  const ui=claudeThread([{harness:'claude',...claudeModels[0]},{harness:'claude',...claudeModels[1],level:'high'}]),{$,sent,emit,local}=ui;
  $('model').click();emit('levels',{levels:['low','high']});drag(ui,399)();
  assert.equal(JSON.parse(local.get('favoriteModels'))[0].level,'high');
  drag(ui,1)();assert.equal(JSON.parse(local.get('favoriteModels'))[0].level,'low');
  [...$('content').querySelectorAll('.quick-favorites .row')].find(r=>/Haiku/.test(r.textContent)).click();
  assert.equal(sent.at(-1).type,'set_model');assert(!$('veil').classList.contains('open'));
  emit('state',{harness:'claude',model:claudeModels[0],level:'low'});assert.notEqual(sent.at(-1).type,'set_thinking_level','waits for the model');
  emit('changed');emit('state',{harness:'claude',model:claudeModels[1],level:null});
  assert.equal(sent.at(-1).type,'set_thinking_level');assert.equal(sent.at(-1).level,'high');
  const total=sent.length;emit('state',{harness:'claude',model:claudeModels[1],level:'high'});assert.equal(sent.length,total,'restored once');
});

test('all models loads only this harness until another is opened, and keeps the search',()=>{
  const ui=claudeThread(),{$,sent,emit}=ui;
  $('model').click();$('content').querySelector('.quick-all').click();
  const listings=()=>sent.filter(e=>e.type==='harness_models' && e.harness!=='claude').length;
  emit('models',{models:claudeModels});assert.equal(listings(),0);
  assert.match($('content').textContent,/Opus.*Haiku.*CursorShow models/);
  const search=$('content').querySelector('input');search.value='haiku';search.oninput();
  emit('levels',{levels:['low','high']});
  assert.equal($('content').querySelector('input').value,'haiku');assert.equal($('content').querySelectorAll('.model-row').length,1);
  assert($('content').querySelector('.effort'));
  $('content').querySelector('.model-row').click();assert.equal(sent.at(-1).type,'set_model');
  assert($('veil').classList.contains('open'));assert.match($('content').textContent,/Loading/);
  emit('changed');assert.equal(sent.at(-1).type,'get_available_thinking_levels');
  emit('state',{harness:'claude',model:claudeModels[1],level:null});emit('levels',{levels:[]});
  assert.equal($('content').querySelector('.effort'),null);
  tab(ui,'cursor').click();assert.equal(listings(),1);
});

function composer(harness='pi') {
  const ui=app(),{$,start,emit,sent}=ui;start();
  if(harness!=='pi') emit('state',{harness,model:{id:'local',name:'Example'}});
  const editor=$('draft');
  editor.setRangeText=(text,from,to)=>{editor.value=editor.value.slice(0,from)+text+editor.value.slice(to);editor.selectionStart=editor.selectionEnd=from+text.length;};
  const type=text=>{if(ui.document.activeElement!==editor) editor.focus();editor.value=text;editor.selectionStart=editor.selectionEnd=text.length;editor.oninput();};
  const key=name=>{let used=false;editor.onkeydown({key:name,preventDefault:()=>used=true});return used;};
  const names=()=>$('suggest').hidden?[]:[...$('suggest').querySelectorAll('button>span')].map(s=>s.firstChild.textContent);
  const pills=()=>[...$('mirror').querySelectorAll('.pill')].map(p=>p.textContent);
  const offer=()=>emit('commands',{id:sent.findLast(r=>r.type==='commands').id,skills:[{name:'review-ui',description:'Check the UI'},{name:'animate',description:''}],commands:[{name:'init',description:'Set up'}]});
  return {...ui,editor,type,key,names,pills,offer};
}

test('/ offers commands and skills only at the start; a picked one becomes a pill',()=>{
  const {type,key,names,pills,offer,editor,sent,$}=composer();
  type('/');assert.equal(names()[0],'new');assert.match($('suggest').textContent,/Loading skills/);offer();
  assert(['compact','init','animate'].every(name=>names().includes(name)));
  type('/rvw');assert.deepEqual(names(),['review-ui']);
  assert(key('Enter'));assert.equal(editor.value,'/review-ui ');assert($('suggest').hidden);
  assert.deepEqual(pills(),['/review-ui']);
  type('/review-ui the header');$('send').click();
  assert.equal(sent.at(-1).message,'/review-ui the header');assert.deepEqual(sent.at(-1).skills,['review-ui']);
  assert.deepEqual(pills(),[]);
  type('look at /');assert($('suggest').hidden);
  assert.equal(sent.filter(r=>r.type==='commands').length,1,'lists load once per thread');
});

test('$ offers only skills anywhere, and leaves prices and variables alone',()=>{
  const {type,key,names,pills,offer,editor,$,window}=composer();
  type('fix this with $');offer();assert.deepEqual(names(),['review-ui','animate']);
  assert(key('ArrowDown') && key('Tab'));assert.equal(editor.value,'fix this with $animate ');
  assert.deepEqual(pills(),['$animate']);
  type('it costs $5');assert($('suggest').hidden);assert(!key('Enter'));assert.deepEqual(pills(),[]);
  type('then $animate.');assert.deepEqual(pills(),['$animate']);
  type('try $re');assert(window.goBack());assert($('suggest').hidden);assert.equal($('composer').dataset.mode,'editing');
  type('try $rev');assert($('suggest').hidden,'stays closed for this word');
  type('try $rev and $a');assert.deepEqual(names(),['animate']);
});

test('the caret event after a key does not paint the suggestions again',()=>{
  const {type,offer,document,window,editor,$}=composer();
  Object.defineProperty(document,'activeElement',{configurable:true,get:()=>editor});
  editor.focus();type('/');offer();type('/i');
  const first=$('suggest').firstElementChild,caret=()=>document.dispatchEvent(new window.Event('selectionchange'));
  // Compare outside assert: printing a DOM node on failure takes minutes.
  caret();assert($('suggest').firstElementChild===first,'repainted');
  editor.selectionStart=editor.selectionEnd=1;caret();assert($('suggest').firstElementChild!==first,'follows the caret');
});

test('@ searches files, ignores late results and keeps pills with the draft',()=>{
  const {type,names,pills,editor,sent,emit,$,local}=composer();
  type('open @ap');const old=sent.at(-1);assert.equal(old.type,'files');assert.equal(old.query,'ap');
  type('open @app');const now=sent.at(-1);
  emit('files',{id:now.id,files:['src/app.js','my app/']});emit('files',{id:old.id,files:['late']});
  assert.deepEqual(names(),['app.js','my app']);
  $('suggest').querySelectorAll('button')[1].click();
  assert.equal(editor.value,'open @"my app/" ');assert.deepEqual(pills(),['@"my app/"']);
  assert([...local.keys()].some(k=>k.startsWith('picks:')));
  type('mail me@app');assert($('suggest').hidden);
  type('open @"my app/" now');$('send').click();
  assert.deepEqual(Object.keys(sent.at(-1)).filter(k=>['skills','command','compact'].includes(k)),[]);
});

test('Sonic’s own commands run instead of being sent, and keep the rest of the draft',()=>{
  const {type,editor,sent,$,emit,names}=composer();
  type('/compact');$('send').click();assert(!sent.some(r=>r.type==='prompt'));assert.match($('toast').textContent,/Nothing to compact/);
  type('hi');$('send').click();emit('idle');
  type('/compact keep names');$('send').click();
  assert.equal(sent.at(-1).type,'prompt');assert.equal(sent.at(-1).compact,true);
  type('/model');$('steer').click();assert.match($('toast').textContent,/isn’t available/);assert.equal(editor.value,'/model');
  emit('idle');
  type('/context');$('send').click();assert.equal(sent.at(-1).type,'context');assert.equal(editor.value,'');$('close').click();
  const count=sent.filter(r=>r.type==='prompt').length;
  type('/new try again');$('send').click();
  assert.equal(editor.value,'try again');assert.equal($('veil').dataset.view,'models');
  assert.equal(sent.filter(r=>r.type==='prompt').length,count);
  const other=composer('cursor');other.type('/comp');assert(!other.names().includes('compact'));
});

// A phone whose Termux state the test controls. Timers run only when asked.
function firstRun(state='missing',storage) {
  const native={state,mode:'bundled',urls:[],asked:0,opened:0,setups:0,signIns:[],timers:[]};
  const ui=app([],false,storage,{setTimeout:(fn,ms)=>native.timers.push({fn,ms}),clearTimeout:id=>{if(native.timers[id-1]) native.timers[id-1].fn=null;}},{
    embedded:()=>true,runtime:()=>native.mode,setRuntime:next=>{native.mode=next;},provider:()=>'',
    setupTermux:()=>native.setups++,termuxState:()=>native.state,allowTermux:()=>native.asked++,termux:()=>native.opened++,termuxSignIn:id=>native.signIns.push(id),
    openUrl:url=>native.urls.push(url)
  });
  const words=ui.$('rollWords');
  return {...ui,native,words,
    tap:text=>{const b=[...words.querySelectorAll('button')].find(b=>b.textContent.includes(text));assert(b,`no ${text} in ${words.textContent}`);b.click();},
    timer:ms=>{const t=native.timers.findLast(t=>t.fn && t.ms===ms);assert(t,'no timer '+ms);const fn=t.fn;t.fn=null;fn();},
    back:()=>ui.window.resumed()};
}
function connectedRun() {
  const ui=firstRun('allowed');ui.tap('Let’s go');ui.tap('Copy and open');ui.back();
  ui.emit('termux_setup',{done:true});ui.emit('connected',{home});ui.timer(1150);return ui;
}

test('first run walks from no Termux to connected without extra taps',()=>{
  const {$,sent,copied,emit,native,words,tap,timer,back,local}=firstRun();
  assert(!$('onboard').hidden);assert.match(words.textContent,/Three quick steps/);
  emit('connected',{home:projects});assert(!$('onboard').hidden,'the bundled runtime loads behind it');
  tap('Let’s go');tap('Get Termux');assert.deepEqual(native.urls,['https://f-droid.org/packages/com.termux/']);
  back();assert.match(words.textContent,/Grab Termux/);
  native.state='installed';back();back();assert.match(words.textContent,/Got it/);timer(1150);
  tap('Ask me');assert.equal(native.asked,1);
  emit('termux_access',{ok:false});assert.match(words.textContent,/Still closed/);
  native.state='allowed';emit('termux_access',{ok:true});back();timer(1150);
  const connects=()=>sent.filter(e=>e.type==='connect').length,before=connects();
  tap('Copy and open');
  assert.equal(native.mode,'termux');assert.equal(native.opened,1);assert.match(copied.at(-1),/allow-external-apps.*am start/);
  assert.doesNotMatch(copied.at(-1),/pkg|npm/,'only the switch is pasted');
  emit('offline',{error:''});assert.match(words.textContent,/Waiting for Termux/);assert.equal(native.setups,0);
  back();assert.equal(native.setups,1);
  emit('termux_setup',{silent:'No reply'});assert.match(words.textContent,/Waiting for Termux/);
  timer(4000);assert.equal(native.setups,2);
  emit('termux_setup',{stage:'upgrade'});emit('termux_setup',{line:'Unpacking openssl'});
  assert.match(words.textContent,/Updating Termux.*Unpacking openssl/s);back();assert.equal(native.setups,2);
  assert.equal(connects(),before);emit('termux_setup',{done:true});assert.equal(connects(),before+1);
  emit('connected',{home});assert.match(words.textContent,/Connected/);timer(1150);
  assert.match(words.textContent,/Who’s up first/);tap('Later');
  assert(!$('projects').hidden && $('onboard').hidden);assert.equal(local.get('onboarding'),'');
});

test('setup gives up politely, retries on request and resumes after a restart',()=>{
  const ui=firstRun('allowed'),{emit,words,tap,timer,back}=ui;
  tap('Let’s go');tap('Copy and open');back();
  for(const wait of [4000,10000,20000]) {emit('termux_setup',{silent:'No reply'});timer(wait);}
  emit('termux_setup',{silent:'No reply'});assert.match(words.textContent,/No answer yet/);
  tap('Check again');emit('termux_setup',{silent:'No reply'});assert.match(words.textContent,/No answer yet/);
  tap('Check again');emit('termux_setup',{stage:'node'});
  emit('termux_setup',{error:'Node.js or Git does not start.\nlibrary "libcrypto.so.4" not found'});
  assert.match(words.textContent,/hit a snag.*does not start.*libcrypto/s);
  const setups=ui.native.setups;tap('Try again');assert.equal(ui.native.setups,setups+1);
  const again=firstRun('installed',ui.local);assert(!again.$('onboard').hidden);
});

test('Pi alone skips Termux, and existing users never see the first run',()=>{
  const {$,emit,tap}=firstRun();
  tap('Just use Pi');assert(!$('setup').hidden);
  emit('connected',{home:projects});assert(!$('projects').hidden);
  const old=firstRun('missing',new Map([['configured','1']]));assert(old.$('onboard').hidden);
});

test('Claude is set up in one tap, with progress, failure and sign-in',()=>{
  const {$,sent,emit,native,words,tap,back}=connectedRun();
  tap('Claude');emit('claude_setup',{action:'status',status:{installed:false}});
  emit('error',{command:'harness_models',harness:'claude',error:'Claude is not installed in Termux. Set it up in Sonic, then try again.'});
  assert.match(words.textContent,/350 MB/);tap('Set up Claude');
  assert.equal(sent.at(-1).type,'claude_setup');assert.equal(sent.at(-1).action,'install');
  emit('claude_setup',{stage:'download',percent:40});emit('claude_setup',{stage:'download',percent:41});
  assert.match(words.textContent,/Downloading Claude · 41%/);
  tap('Cursor');assert(words.querySelector('em.busy'));tap('Claude');
  emit('error',{command:'claude_setup',action:'install',error:'The Claude download was damaged. Try again.'});
  assert.match(words.textContent,/damaged/);tap('Try again');
  emit('claude_setup',{action:'install',status:{installed:true,managed:true,version:'2.1.9',signedIn:false}});
  tap('Sign in to Claude');assert.deepEqual(native.signIns,['claude']);
  back();assert.equal(sent.findLast(e=>e.type==='claude_setup').action,'status');
  emit('claude_setup',{action:'status',status:{installed:true,managed:true,version:'2.1.9',signedIn:true}});
  emit('harness_models',{harness:'claude',models:[{id:'default',name:'Default'}]});
  assert.match(words.textContent,/Claude is ready/);tap('Start building');assert(!$('projects').hidden);
});

test('Codex signs in through the browser from the model picker',()=>{
  const {emit,words,tap,sent}=connectedRun();
  tap('Codex');
  emit('error',{command:'harness_models',harness:'codex',error:'Codex is not signed in.'});
  tap('Sign in to Codex');
  assert(sent.some(m=>m.type==='codex_auth' && m.action==='start'));
  emit('codex_auth',{action:'start',url:'https://auth.openai.com/oauth/authorize?x=1'});
  tap('Open browser');
  emit('codex_auth',{action:'done',signedIn:true});
  assert(!words.textContent.includes('Open browser'));
  assert(sent.filter(m=>m.type==='harness_models' && m.harness==='codex').length>1);
});

test('installs show what they are doing instead of a silent wait',()=>{
  const {emit,words,tap}=connectedRun();
  tap('Antigravity');
  emit('harness_progress',{harness:'antigravity',label:'Looking up the latest version'});
  assert(words.querySelector('.setup-bar').classList.contains('busy'));
  emit('harness_progress',{harness:'antigravity',label:'Downloading Antigravity',percent:3,detail:'2.7 of 89 MB · 3 KB/s · about 8 h left'});
  assert.match(words.textContent,/Downloading Antigravity · 3%.*8 h left/s);
  assert(!words.querySelector('.setup-bar').classList.contains('busy'));
  emit('error',{command:'harness_models',harness:'antigravity',error:'Antigravity is not signed in.'});
  assert(!words.querySelector('.setup-bar'));tap('Sign in to Antigravity');
});

test('usage adds up a range, switches to tokens and reads one day',()=>{
  const {$,sent,emit,start}=app();start();$('menu').click();$('workspaceSettings').click();
  prefs($,'Usage').click();
  const request=sent.findLast(r=>r.type==='usage'),pref=$('preferences');
  assert.equal(request.starts.length,90);assert.match(pref.textContent,/Adding up usage/);
  const row=(day,harness,model,input,cost,unpriced=0)=>({day,harness,model,input,output:0,cacheRead:0,cacheWrite:0,cost,unpriced});
  emit('usage',{id:'stale',rows:[],sessions:{}});assert.match(pref.textContent,/Adding up usage/);
  emit('usage',{id:request.id,priced:true,skipped:0,sessions:{claude:{89:2},pi:{10:1}},each:[],hours:[],
    rows:[row(89,'claude','claude-opus-5-6',1500000,12.5),row(88,'cursor','auto',500000,0,500000),row(10,'pi','gpt-5.6',3000000,4)]});
  const hero=()=>pref.querySelector('.usage-value').textContent;
  const press=text=>[...pref.querySelectorAll('.usage-choice button')].find(b=>b.textContent===text).click();
  assert.equal(hero(),'$12.50');assert.match(pref.textContent,/No price/);assert.match(pref.textContent,/500K tokens have no known price/);
  press('Tokens');assert.equal(hero(),'2M');assert.match(pref.textContent,/75% · 2 sessions/);
  press('90d');assert.equal(hero(),'5M');
  press('Cost');assert.equal(hero(),'$16.50');
  const plot=pref.querySelector('.usage-graph');
  plot.onkeydown({key:'End',preventDefault(){}});
  assert.equal(hero(),'$12.50');assert.match(plot.getAttribute('aria-valuetext'),/Claude \$12\.50/);
});

test('usage compares with the days before, and one tile opens at a time on the same day',()=>{
  const {$,sent,emit,start}=app();start();const pref=showUsage($);
  const row=(day,input,cost)=>({day,harness:'claude',model:'claude-opus-5-6',input,output:0,cacheRead:0,cacheWrite:0,cost,unpriced:0});
  const hour=(at,n)=>Array.from({length:24},(_,i)=>i===at?n:0);
  const report={priced:true,skipped:0,sessions:{claude:{77:1,78:1,79:1,88:1,89:2}},
    rows:[row(77,1e6,1),row(78,1e6,1),row(79,1e6,2),row(88,4e6,4),row(89,8e6,8)],
    each:[{day:88,harness:'claude',tokens:4e6,cost:4},{day:89,harness:'claude',tokens:7e6,cost:7},{day:89,harness:'claude',tokens:1e6,cost:1}],
    hours:[{day:88,tokens:hour(11,4e6),cost:hour(11,4)},{day:89,tokens:hour(23,8e6),cost:hour(23,8)}]};
  emit('usage',{...report,id:sent.findLast(r=>r.type==='usage').id});
  const press=text=>[...pref.querySelectorAll('.usage-choice button')].find(b=>b.textContent===text).click();
  const tile=name=>[...pref.querySelectorAll('.usage-tile')].find(b=>b.textContent.startsWith(name));
  const reading=()=>pref.querySelector('.usage-detail .usage-reading').textContent;
  const trends=()=>pref.querySelector('.usage-trends').textContent;
  assert.match(trends(),/Against the 7 days before/);assert.match(trends(),/3\.0×Up from \$4\.00/);
  assert.match(tile('Cost per session').textContent,/\$4\.00Across 3 sessions/);
  assert.match(tile('Priciest session').textContent,/\$7\.001\.8× the average/);
  assert.match(tile('Busiest hour').textContent,/11 PM–12 AM/);assert.match(tile('Top model').textContent,/100%claude-opus-5-6/);
  assert(!pref.querySelector('.usage-detail'));
  tile('Priciest session').click();assert.equal(tile('Priciest session').getAttribute('aria-expanded'),'true');
  assert.equal(pref.querySelectorAll('.usage-detail .usage-dot').length,3);
  pref.querySelector('.usage-graph').onkeydown({key:'End',preventDefault(){}}); // A day read above is read below too.
  assert.match(reading(),/^\$7\.00 · Today · top of 2 sessions/);
  tile('Cost per session').click();assert.equal(pref.querySelectorAll('.usage-detail').length,1);
  assert.equal(tile('Priciest session').getAttribute('aria-expanded'),'false');assert.match(reading(),/^\$4\.00 · Today · 2 sessions/);
  emit('usage',{...report,id:sent.findLast(r=>r.type==='usage').id});assert.match(reading(),/Today/); // New numbers keep the place.
  press('Tokens');assert.match(tile('Biggest session').textContent,/7M/);assert.match(reading(),/^4M · Today/);
  tile('Tokens per session').click();assert(!pref.querySelector('.usage-detail'));
  press('90d');assert.match(trends(),/Running total/); // Nothing earlier to compare with.
});

test('usage shows plan limits as each agent answers',()=>{
  const {$,sent,emit,start}=app();start();$('menu').click();$('workspaceSettings').click();prefs($,'Usage').click();
  const pref=$('preferences'),asked=()=>sent.filter(r=>r.type==='limits'),{id}=asked().at(-1);
  assert.match(pref.textContent,/Checking limits/);
  const limits=pref.querySelector('.limits'),range=pref.querySelector('[aria-label=Range]');
  assert(limits.hidden);assert(!range.hidden);
  [...pref.querySelectorAll('.usage-choice button')].find(b=>b.textContent==='Limits').click();
  assert(!limits.hidden);assert(range.hidden);assert(pref.querySelector('.usage-body').hidden);
  emit('limits',{id:'stale',agents:[],silent:[]});assert.match(pref.textContent,/Checking limits/);
  emit('limits',{id,agents:['claude','antigravity','opencode'],silent:['pi','cursor']});
  assert.equal(pref.querySelectorAll('.limit-agent.waiting').length,3);
  assert.match(pref.textContent,/Pi Durable and Cursor don’t share plan limits/);
  emit('limits',{id,harness:'claude',plan:'Pro',limits:[{name:'5 hours',used:27.6,resets:Date.now()+1000},{name:'7 days',used:.4,resets:null}]});
  emit('limits',{id,harness:'antigravity',plan:'Google AI Pro',limits:[{name:'7 days',used:100,resets:Date.now()+3*86400000}]});
  emit('limits',{id,harness:'opencode',error:'OpenCode stopped'});
  const [five,week,full]=pref.querySelectorAll('.limit');
  assert.match(five.textContent,/5 hours28% usedResets /);assert.equal(five.querySelector('[role=meter]').getAttribute('aria-valuenow'),'28');
  assert.match(week.textContent,/<1% used$/);assert.match(full.textContent,/Limit reached/);assert(full.classList.contains('full'));
  assert.match(pref.textContent,/OpenCode stopped/);
  [...pref.querySelectorAll('.limits button')].find(b=>b.textContent==='Try again').click();
  assert.equal(asked().length,2);assert.equal(pref.querySelectorAll('.limit').length,3); // Numbers stay while it asks again.
  assert.equal(pref.querySelectorAll('.limit-agent.waiting').length,1);
  // The button waits for every answer, then stays on the page to refresh.
  const again=()=>pref.querySelector('.limits button'),next=asked().at(-1);
  assert(next.fresh);assert(again().disabled);
  emit('limits',{id:next.id,agents:['claude'],silent:[]});
  emit('limits',{id:next.id,harness:'claude',plan:'Pro',limits:[{name:'5 hours',used:30,resets:null}]});
  assert.equal(again().textContent,'Refresh');assert(!again().disabled);
});

test('usage leaves out the limits of agents switched off',()=>{
  const {$,sent,emit,start}=app([],false,new Map([['threads','[]'],['agentsOff','["claude","cursor"]']]));
  start();$('menu').click();$('workspaceSettings').click();prefs($,'Usage').click();
  const request=sent.findLast(r=>r.type==='limits');assert.deepEqual(request.off,['claude','cursor']);
  emit('limits',{id:request.id,agents:['claude','codex'],silent:['pi','cursor']});
  const text=$('preferences').querySelector('.limits').textContent;
  assert.match(text,/Codex/);assert.doesNotMatch(text,/Claude|Cursor/);
});

// A second launch of the app with what the first one stored.
const relaunch=local=>{const next=app([],false,local);next.start();return next;};
const showUsage=$=>{$('menu').click();$('workspaceSettings').click();prefs($,'Usage').click();return $('preferences');};

test('usage and limits open with the last numbers, then update in place',()=>{
  const first=app();first.start();showUsage(first.$);
  const ask=(sent,type)=>sent.findLast(r=>r.type===type).id,now=Date.now();
  const row=(day,input)=>({day,harness:'claude',model:'opus',input,output:0,cacheRead:0,cacheWrite:0,cost:1,unpriced:0});
  first.emit('usage',{id:ask(first.sent,'usage'),priced:true,skipped:0,sessions:{claude:{89:2}},each:[],hours:[],rows:[row(89,2e6)]});
  const id=ask(first.sent,'limits');
  first.emit('limits',{id,agents:['claude','codex'],silent:['pi']});
  first.emit('limits',{id,harness:'claude',plan:'Pro',limits:[{name:'5 hours',used:80,resets:now-1000},{name:'7 days',used:40,resets:now+86400000}]});
  first.emit('limits',{id,harness:'codex',error:'Offline'});

  const {$,sent,emit}=relaunch(first.local),pref=showUsage($),hero=()=>pref.querySelector('.usage-value');
  [...pref.querySelectorAll('.usage-choice button')].find(b=>b.textContent==='Tokens').click();
  assert.equal(hero().textContent,'2M');assert.equal(hero().getAttribute('aria-busy'),'true');
  const [five,week]=pref.querySelectorAll('.limit');
  assert.match(five.textContent,/Has resetReset /);assert.match(week.textContent,/40% used/);
  assert.equal(pref.querySelectorAll('.limit-agent.waiting').length,1); // A failure is never saved.
  emit('usage',{id:ask(sent,'usage'),priced:true,skipped:0,sessions:{},each:[],hours:[],rows:[row(89,3e6)]});
  assert.equal(hero().textContent,'3M');assert(!hero().hasAttribute('aria-busy'));
  emit('limits',{id:ask(sent,'limits'),agents:['claude','codex'],silent:['pi']});
  emit('limits',{id:ask(sent,'limits'),harness:'claude',error:'No connection'});
  assert.match(pref.textContent,/40% used/);assert.match(pref.textContent,/Couldn’t refresh. No connection/);
});

test('saved usage moves to today’s calendar and says when it could not refresh',()=>{
  const first=app();first.start();showUsage(first.$);
  const request=first.sent.findLast(r=>r.type==='usage');
  first.emit('usage',{id:request.id,priced:true,skipped:0,sessions:{pi:{0:1,89:1}},each:[],hours:[],
    rows:[0,89].map(day=>({day,harness:'pi',model:'gpt',input:day?1000:5000,output:0,cacheRead:0,cacheWrite:0,cost:1,unpriced:0}))});
  const later=new Date(request.starts[89]);later.setDate(later.getDate()+1);later.setHours(9);
  class Tomorrow extends Date {constructor(...args) {super(...(args.length?args:[later.getTime()]));} static now() {return later.getTime();}}
  const {$,sent,emit,start}=app([],false,first.local,{Date:Tomorrow});start();
  const pref=showUsage($);[...pref.querySelectorAll('.usage-choice button')].find(b=>b.textContent==='90d').click();
  [...pref.querySelectorAll('.usage-choice button')].find(b=>b.textContent==='Tokens').click();
  assert.equal(pref.querySelector('.usage-value').textContent,'1K'); // The oldest day left the range.
  emit('error',{command:'usage',id:sent.findLast(r=>r.type==='usage').id,error:'Disk problem'});
  assert.equal(pref.querySelector('.usage-value').textContent,'1K');assert.match(pref.textContent,/Couldn’t refresh.*Disk problem/);
});

test('the picker opens with the last models and leaves an unchanged list alone',()=>{
  const models=[{id:'local',name:'Example',provider:'example'},{id:'big',name:'Bigger',provider:'example'}];
  const first=app();first.start();first.$('model').click();
  [...first.$('content').querySelectorAll('button')].find(b=>b.textContent==='All models').click();
  first.emit('models',{models});

  const {$,sent,emit}=app([],false,first.local);
  emit('connected',{home,live:{cwd:home,session:'11111111-1111-4111-8111-111111111111',harness:'pi',epoch:1}});
  emit('state',{model:{id:'local',name:'Example',provider:'example'},level:'low'});emit('ready');$('model').click();
  [...$('content').querySelectorAll('button')].find(b=>b.textContent==='All models').click();
  assert.equal(sent.filter(r=>r.type==='get_available_models').length,1);
  const rows=()=>$('content').querySelectorAll('.model-row'),shown=rows()[1];
  assert.equal(rows().length,2);assert.doesNotMatch($('content').textContent,/Loading models/);
  emit('models',{models});assert.equal(rows()[1],shown);
  emit('models',{models:models.slice(0,1)});assert.equal(rows().length,1);
});

test('signing out forgets that account’s models and limits',()=>{
  const {$,sent,emit,start,local}=app();start();showUsage($);
  emit('harness_models',{harness:'codex',models:[{id:'gpt',provider:'codex'}]});
  const {id}=sent.findLast(r=>r.type==='limits');
  emit('limits',{id,agents:['codex'],silent:[]});
  emit('limits',{id,harness:'codex',plan:'Plus',limits:[{name:'7 days',used:12,resets:null}]});
  assert(local.has('kept:models:codex'));assert.match(local.get('kept:limits'),/Plus/);
  emit('codex_auth',{action:'logout',signedIn:false});
  assert(!local.has('kept:models:codex'));assert.doesNotMatch(local.get('kept:limits'),/Plus/);
});

test('skills, reasoning, tokens and context show at once when a thread reopens',()=>{
  const {$,sent,rings,emit,start,choose,local}=app();start();
  emit('user',{body:'Hello'});emit('history',{tokens:12000});emit('levels',{levels:['low','high']});
  emit('context',{id:rings.at(-1).id,used:50000,max:200000,rows:[]});
  const type=text=>{$('draft').focus();$('draft').onfocus();$('draft').value=text;$('draft').selectionStart=$('draft').selectionEnd=text.length;$('draft').oninput();};
  type('$');
  emit('commands',{id:sent.findLast(r=>r.type==='commands').id,skills:[{name:'review',description:'Checks'}],commands:[]});
  assert.match($('suggest').textContent,/review/);
  type('');emit('idle');
  const first=JSON.parse(local.get('active'));
  $('new').click();choose();assert($('usage').hidden);assert.equal($('ringFill').getAttribute('stroke-dasharray'),'0 100');
  emit('state',{model:{id:'local',name:'Example'},level:'low'});emit('ready');
  $('model').click();assert.doesNotMatch($('content').textContent,/Loading/);$('close').click();
  const asked=sent.filter(r=>r.type==='commands').length;
  type('$');assert.match($('suggest').textContent,/review/);assert.doesNotMatch($('suggest').textContent,/Loading/);
  assert.equal(sent.filter(r=>r.type==='commands').length,asked+1); // Still asked again.
  // Back in the first thread, the header and composer don't wait for its history.
  type('');const again=app([{...first,title:'Hello'}],false,new Map([...local,['threads',JSON.stringify([{...first,title:'Hello'}])],['active',JSON.stringify(first)],['inboxOpen','']]));
  again.emit('connected',{home});
  assert.equal(again.sent.at(-1).type,'open');
  assert.equal(again.$('usage').textContent,'12.0k tokens');assert.equal(again.$('ringFill').getAttribute('stroke-dasharray'),'25 100');
  assert.match(again.$('model').textContent,/Example/);assert.equal(again.$('model').disabled,true);
});

test('a reopened thread shows its last messages at once, then swaps in the real history whole',()=>{
  const thread={session:'one',cwd:home,title:'One',harness:'claude'};
  const a=app([thread]);a.emit('connected',{home});a.$('recent').querySelector('.row').click();
  a.emit('history');a.emit('user',{body:'Look',history:true,images:[{type:'image',mimeType:'image/png',data:'SECRETBYTES'}]});
  a.emit('tool',{id:'t1',name:'bash',label:'ls'});a.emit('result',{id:'t1',body:'x'.repeat(9000)});
  a.emit('tool',{id:'t2',name:'bash',label:'unfinished'});a.emit('answer',{body:'Old reply',history:true});a.emit('ready');
  const saved=a.local.get('kept:chat:one');
  assert.match(saved,/Old reply/);assert.doesNotMatch(saved,/SECRETBYTES|unfinished/);assert(saved.length<4000);
  const b=app([thread],false,a.local);b.local.set('inboxOpen','1');b.emit('connected',{home});b.$('recent').querySelector('.row').click();
  const text=()=>b.$('messages').textContent;
  assert.match(text(),/Look/);assert.match(text(),/Old reply/);assert(b.$('send').disabled);
  b.emit('history');b.emit('user',{body:'Look',history:true});b.emit('answer',{body:'New reply',history:true});
  assert.match(text(),/Old reply/);assert.doesNotMatch(text(),/New reply/); // Held until it is whole.
  b.emit('ready');
  assert.match(text(),/New reply/);assert.doesNotMatch(text(),/Old reply/);
  assert.equal(b.$('messages').querySelectorAll('.user').length,1);
  assert.match(b.local.get('kept:chat:one'),/New reply/);
});

test('saved messages stay readable when the thread cannot open',()=>{
  const thread={session:'one',cwd:home,title:'One',harness:'claude'};
  const {$,emit}=app([thread],false,new Map([['threads',JSON.stringify([thread])],['kept:chat:one',JSON.stringify([{kind:'answer',body:'Old reply',history:true}])]]));
  emit('connected',{home});$('recent').querySelector('.row').click();
  emit('history');emit('error',{command:'open',error:'No CLI'});
  assert.match($('messages').textContent,/Old reply.*No CLI/);
});

test('a new thread takes its first message before it is ready and sends it once',()=>{
  const ui=app(),{$,sent,emit,local}=ui;newThread(ui);ui.choose('claude',[gpt]);
  assert.equal($('status').textContent,'Starting');assert(!$('welcome').hidden);
  $('draft').value='Go';$('draft').oninput();assert(!$('send').disabled);$('send').click();
  assert.equal($('draft').value,'');assert.match($('messages').textContent,/Go/);assert(!sent.some(r=>r.type==='prompt'));
  $('draft').value='Next';$('draft').oninput();assert($('send').disabled);
  emit('state',{model:gpt,harness:'claude'});emit('history');emit('ready');
  assert.deepEqual(sent.filter(r=>r.type==='prompt').map(r=>r.message),['Go']);assert.equal($('draft').value,'Next');
  emit('user',{body:'Go'});assert.equal($('messages').querySelectorAll('.user').length,1);
  assert.equal(JSON.parse(local.get('threads'))[0].title,'Go');
  emit('idle');emit('ready');assert.equal(sent.filter(r=>r.type==='prompt').length,1);
});

test('a waiting first message returns to the draft if the thread fails or is left',()=>{
  const ui=app(),{$,sent,emit,local}=ui;newThread(ui);const {session}=ui.choose('claude',[gpt]);
  const type=text=>{$('draft').value=text;$('draft').oninput();$('send').click();};
  type('Go');emit('error',{command:'open',error:'No CLI'});
  assert.equal($('draft').value,'Go');assert.equal($('messages').querySelector('.user'),null);
  [...$('messages').querySelectorAll('button')].find(b=>b.textContent==='Try again').click();
  assert.equal($('draft').value,'Go');$('send').click();
  $('more').click();$('new').click();
  assert.equal(local.get('draft:'+session),'Go');assert.equal(local.get('pending:'+session),'');assert.equal($('draft').value,'');
  assert(JSON.parse(local.get('threads')).some(t=>t.session===session));
  assert(!sent.some(r=>r.type==='prompt'));
});

test('a waiting first message is listed in the Inbox, still sends from there, and stays reachable if opening fails',()=>{
  for(const fails of [false,true]) {
    const ui=app(),{$,sent,emit,local,window}=ui;newThread(ui);const {session}=ui.choose('claude',[gpt]);
    $('draft').value='Go';$('draft').oninput();$('send').click();
    window.goBack();assert(!$('projects').hidden);
    const rows=()=>JSON.parse(local.get('threads')).filter(t=>t.session===session);
    assert.equal(rows().length,1);assert.equal($('recent').querySelectorAll('.row').length,1);
    if(fails) {
      emit('error',{command:'open',error:'No CLI'});
      assert.equal(local.get('draft:'+session),'Go');assert.equal(rows().length,1);
      assert(!sent.some(r=>r.type==='prompt'));
    } else {
      emit('ready');assert.equal(sent.filter(r=>r.type==='prompt').length,1);
      assert.equal(rows()[0].title,'Go');assert.match($('recent').textContent,/Go/);
    }
  }
});

test('the Inbox preloads the agent used last; opening a thread at launch does not',()=>{
  const thread={session:'one',cwd:home,title:'One',harness:'claude'};
  const a=app([thread]);a.emit('connected',{home});
  assert.equal(a.checks.find(r=>r.type==='preload').harness,'claude');
  const b=app([thread],false,new Map([['threads',JSON.stringify([thread])],['active',JSON.stringify(thread)]]));b.emit('connected',{home});
  assert.equal(b.sent.at(-1).type,'open');assert(!b.checks.some(r=>r.type==='preload'));
});

test('saved answers stay within their budget and give way to drafts',()=>{
  const {window,local}=app();
  assert.equal(typeof window.receive,'function');
  const box=vm.createContext({localStorage:{getItem:k=>local.get(k) ?? null,setItem:(k,v)=>local.set(k,v),removeItem:k=>local.delete(k)},toast(){}});
  const from=asset('app.js'),code=from.slice(from.indexOf('function store('),from.indexOf('// What the composer and header last showed'));
  vm.runInContext(code,box);
  vm.runInContext("for(let i=0;i<5;i++) keep('big'+i,'x'.repeat(4e5));keep('huge','x'.repeat(9e5));",box);
  assert(!local.has('kept:big0'));assert(local.has('kept:big4'));assert(!local.has('kept:huge'));
  let full=true;
  box.localStorage.setItem=(k,v)=>{if(full && k==='draft') {full=[...local.keys()].some(name=>name.startsWith('kept:big'));if(full) throw Error('Quota');}local.set(k,v);};
  vm.runInContext("store('draft','typed')",box);
  assert.equal(local.get('draft'),'typed');assert(!local.has('kept:big4'));
});

test('usage explains a failure and offers another try',()=>{
  const {$,sent,emit,start}=app();start();$('menu').click();$('workspaceSettings').click();prefs($,'Usage').click();
  emit('error',{command:'usage',id:sent.findLast(r=>r.type==='usage').id,error:'Disk problem'});
  assert.match($('preferences').textContent,/Disk problem/);
  const before=sent.length;[...$('preferences').querySelectorAll('button')].find(b=>b.textContent==='Try again').click();
  assert.equal(sent.length,before+1);
});

test('the terminal types, holds Ctrl, replays quietly and returns to the thread',async()=>{
  let term;
  class Terminal {
    cols=40;rows=20;written=[];modes={applicationCursorKeysMode:false};textarea={focus() {}};
    constructor() {term=this;}
    loadAddon() {} open() {} focus() {} blur() {} reset() {this.written=[];} scrollToBottom() {} onResize() {} onSelectionChange() {} clearSelection() {}
    onData(type) {this.type=type;}
    paste(text) {this.type(text);}
    write(data,done) {this.written.push(data);this.done=done;}
  }
  const {$,sent,emit,window,start}=app([],false,null,{getComputedStyle:()=>({getPropertyValue:()=>''})});
  window.GhosttyWeb={Terminal,FitAddon:class {fit() {}},init:async()=>{}};
  start();$('more').click();$('threadTerminal').click();
  await new Promise(setImmediate);
  assert(!$('shell').hidden);assert($('chat').hidden);
  const opened=sent.at(-1),last=()=>sent.at(-1),key=text=>[...$('shellKeys').children].find(b=>b.textContent===text);
  assert.equal(opened.type,'terminal_open');assert.equal(opened.cwd,home);assert.equal(opened.cols,40);
  emit('terminal',{id:'stale',data:'no'});assert.deepEqual(term.written,[]);
  emit('terminal',{id:opened.id,replay:true,data:'old'});
  term.type('\x1b[0n');assert.equal(last(),opened,'answers to replayed output are not typed');
  term.done();
  emit('terminal',{id:opened.id,data:'new'});term.done();
  assert.equal(last().type,'terminal_ack');assert.equal(last().size,3);
  term.type('l');assert.equal(last().data,'l');
  key('Ctrl').click();assert.equal(key('Ctrl').getAttribute('aria-pressed'),'true');
  term.type('c');assert.equal(last().data,'\x03');assert.equal(key('Ctrl').getAttribute('aria-pressed'),'false');
  key('↑').click();assert.equal(last().data,'\x1b[A');
  term.modes.applicationCursorKeysMode=true;key('↑').click();assert.equal(last().data,'\x1bOA');
  emit('attachment',{epoch:-2,text:'pasted'});assert.equal(last().data,'pasted');
  assert(window.goBack());assert(!$('chat').hidden);assert.equal(last().type,'terminal_detach');
});

test('holding a word in the terminal selects it, dragging extends and Copy takes it',async()=>{
  let term,hold;
  const rows=['$ ls /tmp/a','next line'];
  class Terminal {
    cols=20;rows=2;selected=null;textarea={focus() {}};
    buffer={active:{type:'normal',viewportY:0,getLine:y=>({getCell:x=>({getWidth:()=>1,getChars:()=>rows[y]?.[x]||''})})}};
    constructor() {term=this;}
    loadAddon() {} open() {} blur() {} onResize() {} onData() {} onSelectionChange() {}
    select(column,row,length) {this.selected=[column,row,length];}
    hasSelection() {return !!this.selected;}
    clearSelection() {this.selected=null;}
    getSelection() {return 'picked';}
  }
  const {$,copied,window,start}=app([],false,null,{getComputedStyle:()=>({getPropertyValue:()=>''}),
    setTimeout:(run,ms)=>{if(ms===450) hold=run;return 1;},setInterval:()=>1,clearInterval() {},cancelAnimationFrame() {}});
  window.GhosttyWeb={Terminal,FitAddon:class {fit() {}},init:async()=>{}};
  start();$('more').click();$('threadTerminal').click();
  await new Promise(setImmediate);
  const screen=$('shellScreen'),canvas=screen.appendChild(window.document.createElement('canvas'));
  canvas.getBoundingClientRect=()=>({left:0,top:0,width:200,height:40});
  screen.getBoundingClientRect=canvas.getBoundingClientRect;
  const touch=(type,x,y)=>{
    const event=new window.Event(type,{bubbles:true,cancelable:true});
    event.touches=[{clientX:x,clientY:y}];screen.dispatchEvent(event);return event;
  };
  touch('touchstart',65,5);hold();
  assert.deepEqual(term.selected,[5,0,6],'the whole path');
  touch('touchmove',35,25);
  assert.deepEqual(term.selected,[5,0,19],'down to the finger');
  assert(touch('touchend',35,25).defaultPrevented);
  assert(!$('shellSelection').hidden);
  $('shellSelection').click();
  assert.equal(copied.at(-1),'picked');assert.equal(term.selected,null);assert($('shellSelection').hidden);
});

test('the bundled runtime has no terminal',()=>{
  const {$}=standalone('openai');
  assert($('openTerminal').hidden);assert($('threadTerminal').hidden);
});

test('a stopped runtime shows the restart, then reconnects by itself',()=>{
  const {$,sent,emit,connect}=standalone();
  connect();
  emit('offline',{error:'Sonic stopped.',retrying:4});
  assert.equal($('setupTitle').textContent,'Restarting Sonic');
  assert.match($('setupNote').textContent,/4 seconds/);
  assert.equal($('connect').textContent,'Try now');
  assert(!$('report').hidden);$('report').click();assert.equal(sent.at(-1).type,'diagnostics');
  emit('connecting');
  assert($('connect').disabled && $('report').hidden && $('problem').hidden);
  emit('offline',{error:'Sonic stopped.',retrying:0});
  assert.equal($('setupTitle').textContent,'Couldn’t start Sonic');
  assert.equal($('connect').textContent,'Try again');
});

test('settings switch the wake lock and open the diagnostic report',()=>{
  const {$,sent,connect}=standalone();
  connect();$('disconnect').click();
  const awake=prefs($,'Keep awake during tasks');
  assert.equal(awake.getAttribute('aria-checked'),'true');
  awake.click();
  assert.equal(awake.getAttribute('aria-checked'),'false');
  assert.deepEqual({...sent.at(-1)},{type:'keepAwake',on:false});
  prefs($,'Diagnostic report').click();assert.equal(sent.at(-1).type,'diagnostics');
});

// Android stores and fires routines; this stands in for it.
function withRoutines(routines=[]) {
  const native={routines,saved:[],run:[],problem:''};
  const ui=app([],false,null,{}, {
    routines:()=>JSON.stringify(native.routines),
    saveRoutine:text=>{if(!native.problem) native.saved.push(JSON.parse(text));return native.problem;},
    routineTimes:()=>JSON.stringify([Date.now()+3600000]),
    pauseRoutine:()=>'',deleteRoutine:id=>native.routines=native.routines.filter(r=>r.id!==id),
    runRoutine:id=>native.run.push(id)
  });
  return {...ui,native};
}
const morning={id:'r1',name:'Morning summary',prompt:'Summarize new commits.',cwd:home+'/app',harness:'pi',
  model:{provider:'example',id:'local',name:'Example'},approvals:'edits',unattended:'deny',type:'cron',spec:'0 9 * * 1-5',
  maxPerDay:24,paused:false,nextAt:Date.now()+3600000,failures:0,runs:[]};

const routineChoice=($,key,title)=>{
  $('content').querySelector(`[data-choice=${key}]`).click();
  if(title) [...$('content').querySelectorAll('.routine-stage button')].find(b=>b.textContent.startsWith(title)).click();
};
const writeRoutine=($,text)=>{$('routinePrompt').value=text;$('routinePrompt').oninput();};

test('a routine made from a thread keeps its project, agent and model, and reads its schedule from the text',()=>{
  const {$,start,native}=withRoutines();start();
  $('draft').value='Run the tests';
  $('more').click();$('makeRoutine').click();
  assert.equal($('routinePrompt').value,'Run the tests');
  writeRoutine($,'Run the tests every day at 9:30pm');
  assert.equal($('content').querySelector('.routine-mirror .pill').textContent,'every day at 9:30pm');
  assert.equal($('content').querySelectorAll('.routine-runs li').length,1);
  $('routineName').value='Nightly';$('routineName').oninput();
  const save=()=>$('content').querySelector('.routine-save').click();
  native.problem='This schedule never runs.';save();
  assert.match($('content').textContent,/never runs/);
  native.problem='';save();
  const [saved]=native.saved;
  assert.deepEqual([saved.name,saved.prompt,saved.cwd,saved.harness,saved.model.id,saved.type,saved.spec,saved.unattended],
    ['Nightly','Run the tests',home,'pi','local','cron','30 21 * * *','pause']);
});

test('typed schedules are read at the start or end of a task',()=>{
  const {$,start,native}=withRoutines();start();
  for(const [text,prompt,type,spec] of [
    ['Every weekday at 9am, summarize commits','Summarize commits','cron','0 9 * * 1-5'],
    ['on Tue and Fri at 18:30 ship it','Ship it','cron','30 18 * * 2,5'],
    ['Tidy up at noon every weekend.','Tidy up','cron','0 12 * * 0,6'],
    ['check mail every 6 hours','Check mail','interval','360'],
    ['cron 0 9 1 * * pay bills','Pay bills','cron','0 9 1 * *'],
    // Not schedules: words mid-task, and a time that doesn't exist.
    ['Summarize the daily standup notes','Summarize the daily standup notes','cron','0 9 * * 1-5'],
    ['Ship every day at 45pm','Ship every day at 45pm','cron','0 9 * * 1-5']
  ]) {
    $('newRoutine').click();writeRoutine($,text);$('content').querySelector('.routine-save').click();
    const saved=native.saved.at(-1);
    assert.deepEqual([saved.prompt,saved.name,saved.type,saved.spec],[prompt,prompt,type,spec],text);
  }
});

test('editing a routine keeps what was not changed, and a picked schedule wins over the text',()=>{
  const daily={...morning,prompt:'Post the digest every day',model:{...morning.model},level:'high',spec:'30 18 * * 1,4',maxPerDay:4};
  const {$,emit,native}=withRoutines([daily]);emit('connected',{home});
  const edit=()=>{
    $('allRoutines').click();[...$('content').querySelectorAll('.row')].find(b=>b.textContent.includes('Morning summary')).click();
    [...$('content').querySelectorAll('button')].find(b=>b.textContent==='Edit').click();
  };
  const save=()=>{$('content').querySelector('.routine-save').click();return native.saved.at(-1);};
  edit();writeRoutine($,'Post the digest every day');
  const same=save();
  for(const key of ['id','name','prompt','cwd','harness','level','approvals','unattended','type','spec','maxPerDay']) assert.equal(same[key],daily[key],key);
  edit();writeRoutine($,'Every Monday, post the digest');routineChoice($,'schedule','Every day');
  routineChoice($,'approvals','Full access');
  const changed=save();
  assert.deepEqual([changed.prompt,changed.spec,changed.approvals],['Every Monday, post the digest','0 9 * * *','full']);
});

test('routine runs get their own Inbox section, and results from while the app was closed',()=>{
  const run={session:'11111111-1111-1111-1111-111111111111',status:'failed',time:Date.now()};
  const {$,emit,native,local}=withRoutines([{...morning,runs:[run]}]);
  emit('connected',{home});
  assert.match($('routineRuns').textContent,/Morning summary/);
  assert.doesNotMatch($('recent').textContent,/Morning summary/);
  const stored=()=>JSON.parse(local.get('threads')).find(t=>t.session===run.session);
  assert.deepEqual([stored().routine,stored().harness,stored().result],['r1','pi','Failed']);
  // A new run arrives while the app is open.
  const next={session:'22222222-2222-2222-2222-222222222222',status:'running',time:Date.now()};
  native.routines=[{...morning,runs:[next,run]}];emit('routines');
  assert.equal($('workingCount').textContent,'1');
  emit('idle',{session:next.session});
  native.routines=[{...morning,runs:[{...next,status:'done'},run]}];emit('routines');
  assert.equal(JSON.parse(local.get('threads')).filter(t=>t.routine).length,2);
});

test('a saved routine shows its schedule and history, and can run now',()=>{
  const {$,emit,native}=withRoutines([{...morning,runs:[{session:'',status:'skipped',note:'Daily run limit reached.',time:Date.now()}]}]);
  emit('connected',{home});
  $('allRoutines').click();assert.match($('content').textContent,/Weekdays at 9/);
  [...$('content').querySelectorAll('.row')].find(b=>b.textContent.includes('Morning summary')).click();
  assert.match($('content').textContent,/Daily run limit reached/);
  [...$('content').querySelectorAll('button')].find(b=>b.textContent==='Run now').click();
  assert.deepEqual(native.run,['r1']);
});

test('tapping a past run in a routine\'s history opens its conversation',()=>{
  const session='33333333-3333-3333-3333-333333333333';
  const {$,sent,emit}=withRoutines([{...morning,runs:[{session,status:'done',time:Date.now()}]}]);
  emit('connected',{home});
  $('allRoutines').click();
  [...$('content').querySelectorAll('.row')].find(b=>b.textContent.includes('Morning summary')).click();
  [...$('content').querySelectorAll('.row')].find(b=>b.textContent.includes('Finished')).click();
  assert(!$('chat').hidden);
  assert.equal($('projectTitle').textContent,'Morning summary');
  assert.deepEqual([sent.at(-1).type,sent.at(-1).session,sent.at(-1).cwd],['open',session,morning.cwd]);
});

test('a suggested next message is ghost text that only ever fills the draft',()=>{
  const {$,sent,emit,start,window}=app([],true);
  start();
  const editor=$('draft'),key=name=>{let used=false;editor.onkeydown({key:name,preventDefault:()=>used=true});return used;};
  emit('suggestion',{body:'Add tests'});
  assert.equal(editor.placeholder,'Add tests');assert.equal(editor.value,'');
  assert(!$('accept').hidden);assert($('send').hidden);
  const before=sent.length;
  $('accept').click();
  assert.equal(editor.value,'Add tests');assert.equal(sent.length,before,'nothing is sent');
  assert($('accept').hidden);assert(!$('send').hidden);
  editor.value='';editor.oninput();
  for(const name of ['Tab','ArrowRight']) {
    emit('suggestion',{body:'Ship it'});assert(key(name));assert.equal(editor.value,'Ship it');
    editor.value='';editor.oninput();
  }
  emit('suggestion',{body:'Ship it'});assert(key('Escape'));
  assert($('accept').hidden);assert.notEqual(editor.placeholder,'Ship it');assert(!key('Tab'));
  emit('suggestion',{body:'Stale'});
  emit('user',{body:'Next'});
  assert($('accept').hidden);assert.notEqual(editor.placeholder,'Stale');
});

test('settings turns next-message suggestions off and tells the runtime, also after reconnecting',()=>{
  const {$,sent,emit,start,local}=app();start();$('menu').click();$('workspaceSettings').click();
  const toggle=prefs($,'Suggest next message');
  assert.equal(toggle.getAttribute('aria-checked'),'true');
  toggle.click();
  assert.equal(toggle.getAttribute('aria-checked'),'false');assert.equal(local.get('suggestions'),'0');
  assert.deepEqual([sent.at(-1).type,sent.at(-1).on],['suggestions',false]);
  sent.length=0;emit('connected',{home});
  assert(sent.some(e=>e.type==='suggestions' && e.on===false));
});

test('settings lists routines and keeps their count current',()=>{
  const {$,emit,start,native}=withRoutines();start();$('menu').click();$('workspaceSettings').click();
  assert.match(prefs($,'Routines').textContent,/None/);
  native.routines=[{id:'r1',name:'Morning summary',type:'cron',spec:'0 9 * * *',cwd:home,harness:'pi',runs:[]}];
  emit('routines');
  assert.match(prefs($,'Routines').textContent,/1/);
  prefs($,'Routines').click();assert.match($('content').textContent,/Morning summary/);
});

const said=(sent,type)=>sent.filter(r=>r.type===type).at(-1);
const SHA='a'.repeat(40);
const pullRequest=props=>({number:7,title:'Add login',body:'Adds it <!-- template -->',state:'open',author:'sam',created:1,commits:2,headRefName:'login',baseRefName:'main',headRefOid:SHA,labels:[{name:'ui',color:'d73a4a'}],
  changedFiles:1,additions:2,deletions:1,mergeStateStatus:'CLEAN',canMerge:true,methods:['SQUASH','MERGE'],method:'SQUASH',talk:[],earlier:0,checks:[],hiddenChecks:0,viewerCanUpdate:true,url:'https://github.com/me/app/pull/7',...props});
const listItem=props=>({number:7,title:'Add login',author:'sam',state:'open',updated:1,comments:3,labels:[],checks:'failed',review:'',...props});
const branchPage=props=>({repo:'me/app',url:'https://github.com/me/app',defaultBranch:'main',branch:'login',own:true,ahead:1,unpushed:null,uncommitted:2,title:'Add login',body:'',counts:{pulls:4,issues:9},...props});
function github(props) {
  const ui=app();ui.start();ui.$('more').click();ui.$('github').click();
  const tap=(text,root='repo')=>{const b=[...ui.$(root).querySelectorAll('button')].find(b=>b.textContent.includes(text));assert(b,'No button '+text);b.click();};
  const answer=(data,request=said(ui.sent,'github'))=>ui.emit('github',{id:request.id,...data});
  const text=()=>ui.$('repo').textContent;
  if(props) answer(branchPage(props));
  return {...ui,tap,answer,text,last:()=>said(ui.sent,'github')};
}

test('GitHub opens on the branch and creates a pull request, keeping what was typed when it fails',()=>{
  const {$,emit,window,tap,answer,text,last}=github({});
  assert(!$('repo').hidden && $('chat').hidden);
  assert.match(text(),/login.*2 uncommitted files.*Not on GitHub yet.*No pull request yet/);assert.match(text(),/Pull requests4/);
  tap('Create pull request');
  const [title]=$('content').querySelectorAll('input');assert.equal(title.value,'Add login');title.value='Add a login page';
  tap('Push and create','content');
  const request=last();assert.deepEqual([request.action,request.title,request.base,request.draft],['create','Add a login page','main',false]);
  emit('error',{command:'github',id:request.id,error:'Git couldn’t sign in to GitHub.'});
  assert.match($('content').textContent,/couldn’t sign in/);assert.equal($('content').querySelector('input').value,'Add a login page');
  tap('Push and create','content');answer({number:7});
  assert.deepEqual([last().action,last().number],['pull',7]);
  assert(window.goBack());assert.match(text(),/uncommitted/,'the branch is shown again at once');assert.equal(last().action,'overview');
  assert(window.goBack());assert(!$('chat').hidden && $('repo').hidden);
});

test('GitHub states carry their color and their name, in lists and on the page',()=>{
  const {$,tap,answer,text,last}=github({pull:listItem({state:'merged',title:'Shipped'}),uncommitted:0});
  assert.equal([...$('repo').querySelectorAll('.gh-step .gh-mark')].at(-1).dataset.tone,'merged');
  assert.match(text(),/already merged/);assert.doesNotMatch(text(),/Create pull request/);
  tap('Pull requests');assert.match(text(),/Branch.*Issues9/,'the tabs stay while a list loads');
  answer({open:2,closed:5,items:[listItem({labels:[{name:'bug',color:'d73a4a'},{name:'odd',color:'red;x:y'}]}),listItem({number:8,state:'draft',checks:'',comments:0,review:'APPROVED'})]});
  const rows=[...$('repo').querySelectorAll('.gh-row')],marks=r=>[...r.querySelectorAll('.gh-mark')].map(m=>m.dataset.tone+' '+m.getAttribute('aria-label')).join();
  assert.deepEqual(rows.map(marks),['open Open,failed Checks: failed','draft Draft']);
  assert.match(rows[1].textContent,/Approved/);
  assert.doesNotMatch(rows[0].innerHTML,/x:y/,'only a real color is used');
  tap('Closed');assert.deepEqual([last().action,last().state],['pulls','closed']);
  tap('Issues');answer({open:1,closed:1,items:[listItem({number:3,title:'Old',state:'completed',checks:''})]});
  assert.equal($('repo').querySelector('.gh-row .gh-mark').dataset.tone,'completed');
});

test('a tab opened before the branch has loaded still gets the name and counts',()=>{
  const {tap,answer,text,last,sent}=github({}),first=last();
  tap('Issues');tap('Branch');const slow=last();tap('Issues');
  answer(branchPage({counts:{pulls:1,issues:77}}),slow);
  assert.match(text(),/Issues77/);assert.doesNotMatch(text(),/uncommitted/);assert(first.id!==slow.id);
});

test('a pull request shows checks and merges only what was on screen, after a second tap',()=>{
  const {$,emit,tap,answer,text,last}=github({});
  tap('Pull requests');answer({open:1,closed:0,items:[listItem()]});tap('Add login');
  assert.equal(last().action,'pull');
  emit('github',{id:'stale',pull:pullRequest({title:'Wrong'})});assert.doesNotMatch(text(),/Wrong/);
  answer({pull:pullRequest({checks:[{name:'lint',state:'passed'},{name:'test',state:'failed'}],mergeStateStatus:'UNSTABLE',
    history:[{sha:'abc1234',title:'Start login',author:'sam',time:1,url:'u',checks:''},{sha:'def5678',title:'Fix login',author:'kim',time:2,url:'v',checks:'failed'}],
    talk:[{author:'kim',body:'',time:1,review:'APPROVED',lines:[]}]})});
  assert.match(text(),/1 failing check.*1 of 2 passed/);assert.match(text(),/kim approved these changes/);assert.doesNotMatch(text(),/template/);
  assert.equal($('repo').querySelector('.gh-pill').dataset.tone,'open');
  tap('Commits2');
  assert.deepEqual([...$('repo').querySelectorAll('.gh-row b')].map(b=>b.textContent),['Start login','Fix login']);
  assert.match(text(),/def5678 · kim/);tap('Conversation');
  tap('failing check');assert.deepEqual([...$('repo').querySelectorAll('.gh-step b')].map(b=>b.textContent),['test','lint']);
  tap('Conversation');tap('Merge pull request');assert.equal(last().action,'pull','nothing is merged yet');
  tap('Create a merge commit','content');
  [...$('content').querySelectorAll('button')].at(-1).click();
  const merge=last();assert.deepEqual([merge.action,merge.method,merge.sha],['merge','MERGE',SHA]);
  $('close').click();emit('error',{command:'github',id:merge.id,error:'Head branch was modified'});
  assert.match($('toast').textContent,/modified/,'a failure is still told once the sheet is closed');
});

test('saved GitHub data shows at once, then refreshes, and says when it could not',()=>{
  const {$,emit,tap,answer,text,last}=github({});tap('Issues');
  const request=last(),list=title=>({open:1,closed:0,items:[listItem({title,number:3,checks:''})]});
  answer({...list('Saved'),stale:true,asOf:Date.now()-7200000},request);
  assert.match(text(),/Saved/);assert($('repo').classList.contains('updating'));
  answer(list('Refreshed'),request);assert.match(text(),/Refreshed/);assert(!$('repo').classList.contains('updating'));
  tap('Issues');assert.equal(last().fresh,true,'tapping the open tab refreshes');
  answer({...list('Refreshed'),stale:true,asOf:Date.now()-7200000});emit('error',{command:'github',id:last().id,error:'No connection'});
  assert.match(text(),/Couldn’t refresh. Showing what was saved 2h ago.*Refreshed/);
});

// Timers the test fires itself, so it can let a request go unanswered.
function slowGithub() {
  const timers=new Map();let next=0;
  const ui=app([],false,undefined,{setTimeout:(run,ms)=>{timers.set(++next,{run,ms});return next;},clearTimeout:id=>timers.delete(id)});
  ui.start();ui.$('more').click();ui.$('github').click();
  const waits=()=>[...timers.values()].filter(timer=>timer.ms===200000);
  return {...ui,waits,late:()=>{for(const [id,timer] of [...timers]) if(timer.ms===200000) {timers.delete(id);timer.run();}},
    answer:data=>ui.emit('github',{id:said(ui.sent,'github').id,...data}),text:()=>ui.$('repo').textContent,toasted:()=>ui.$('toast').textContent};
}

test('a GitHub page that never answers says so, and can be tried again',()=>{
  const {$,sent,answer,text,waits,late}=slowGithub();
  const first=said(sent,'github');assert.equal(waits().length,1);
  late();
  assert.match(text(),/GitHub took too long to answer/);assert(!$('repo').classList.contains('updating'));
  [...$('repo').querySelectorAll('button')].find(b=>b.textContent==='Try again').click();
  assert.notEqual(said(sent,'github').id,first.id);
  answer(branchPage({}));assert.match(text(),/No pull request yet/);assert.equal(waits().length,0,'an answer ends the wait');
});

test('saved GitHub data keeps waiting for the fresh answer, and closing the page drops the wait',()=>{
  const {$,answer,text,waits}=slowGithub();
  answer(branchPage({stale:true,asOf:1}));assert.equal(waits().length,1);
  $('repo').querySelector('.settings-back').click();
  assert($('repo').hidden);assert.equal(waits().length,0);
  answer(branchPage({branch:'later'}));assert.doesNotMatch(text(),/later/);
});

const pullFile=props=>({path:'src/a.js',status:'modified',additions:2,deletions:1,patch:'@@ -10,2 +10,3 @@ run()\n same\n-old\n+new\n+more',...props});
const pullThread=props=>({id:'T1',path:'src/a.js',line:10,end:11,side:'new',resolved:false,reply:5,settle:true,more:0,talk:[{author:'lee',body:'Why **this**?',time:1}],...props});
// The Files tab, with a diff view that shows its threads.
function pullFiles(files,threads=[],viewed=[]) {
  const ui=github({pull:listItem()}),views=[],{$,window,tap,answer,sent}=ui;
  window.SonicDiffs={readPatch:({patch,name})=>({patch,name}),show:options=>{
    const notes=list=>{view.notes=list;options.parent.replaceChildren(...list.map(note=>options.drawNote(note)));};
    const view={options,picks:[],pick:lines=>view.picks.push(lines),setNotes:notes,setWrap:on=>{view.wrap=on;},destroy() {view.gone=true;}};
    views.push(view);notes(options.notes);return view;}};
  const asked=action=>sent.findLast(r=>r.action===action);
  tap('Add login');answer({pull:pullRequest({id:'PR'})});tap('Files');
  answer({files},asked('pull_files'));answer({threads,viewed},asked('pull_threads'));
  const row=name=>[...$('repo').querySelectorAll('.gh-file')].find(box=>box.querySelector('b').textContent===name);
  const type=text=>{const field=$('repo').querySelector('.gh-bar textarea');field.value=text;field.oninput();};
  return {...ui,views,asked,row,type,view:()=>views.at(-1),bar:()=>$('repo').querySelector('.gh-bar'),send:()=>$('repo').querySelector('.gh-send').click(),
    names:()=>[...$('repo').querySelectorAll('.gh-path b')].map(b=>b.textContent),open:name=>row(name).querySelector('button').click(),tick:name=>row(name).querySelector('.gh-tick').click()};
}

test('changed files start closed and are ticked off, which GitHub remembers',()=>{
  const files=[pullFile({path:'README.md',additions:1,deletions:0}),pullFile(),pullFile({path:'src/new.js',status:'added',additions:90}),pullFile({path:'bun.lock',additions:900}),pullFile({path:'logo.png',patch:null,additions:0,deletions:0})];
  const {$,emit,tap,answer,sent,text,last,views,asked,row,names,open,tick}=pullFiles(files,[],['src/new.js']);
  assert.equal(views.length,0,'every diff starts closed');
  assert.match(text(),/Add login.*me\/app #7.*1\/5 viewed.*Top folder.*README\.md.*src.*a\.js/);assert.match(row('new.js').textContent,/New/);assert.match(row('bun.lock').textContent,/Generated/);
  assert.equal($('repo').querySelector('h1'),null,'the title is in the bar');
  tap('Largest');assert.deepEqual(names(),['new.js','a.js','README.md','logo.png','bun.lock']);tap('Folders');

  open('a.js');open('README.md');assert.equal(views.length,2);assert(!views[0].gone,'several can be open');
  open('logo.png');assert.match(row('logo.png').textContent,/No text diff/);
  tick('a.js');assert(views[0].gone,'a tick closes the file');assert.match(text(),/2\/5 viewed/);
  assert.deepEqual([last().action,last().node,last().path,last().on],['view','PR','src/a.js',true]);
  emit('error',{command:'github',id:last().id,error:'No connection'});assert.match(text(),/1\/5 viewed/,'a tick GitHub did not take is undone');
  tick('new.js');assert.equal(last().on,false);answer({});assert.match(text(),/0\/5 viewed/);
  open('a.js');assert(!views.at(-1).gone);
  $('repo').querySelector('[aria-label="List options"]').click();tap('Close all files','content');assert(views.every(view=>view.gone));

  const shown=[...$('repo').querySelectorAll('.gh-file')][0];
  tap('Conversation');assert.match(text(),/main ← login/);tap('Files');assert.equal(sent.filter(r=>r.action==='pull_files').length,1);
  assert.notEqual([...$('repo').querySelectorAll('.gh-file')][0],shown);assert.match(text(),/0\/5 viewed/);assert(asked('pull_threads'));
});

test('comments on lines and replies are written in the bar, and drafts are kept until sent',async()=>{
  const {$,emit,tap,answer,sent,text,last,views,asked,open,view,bar,type,send,window}=pullFiles([pullFile()],[pullThread(),pullThread({id:'T2',resolved:true})]);
  assert.equal($('repo').querySelector('.gh-said').textContent,'1');open('a.js');
  const {onLine,load}=view().options,write=()=>bar().querySelector('textarea');
  onLine({side:'new',line:40},false);assert.match($('toast').textContent,/near a change/);assert.equal(bar(),null);
  onLine({side:'new',line:11},false);assert.match(bar().textContent,/Line 11new/);assert($('repo').querySelector('.gh-dock').hidden);
  type('Rename');onLine({side:'new',line:10},false);assert.match(bar().textContent,/Line 11/,'a stray tap leaves a draft alone');
  onLine({side:'new',line:12},true);assert.match(bar().textContent,/Lines 11–12/);assert.equal(write().value,'Rename','the text goes along');
  $('repo').querySelector('[aria-label=Cancel]').click();assert.equal(bar(),null);assert(!$('repo').querySelector('.gh-dock').hidden);
  onLine({side:'new',line:12},false);assert.equal(write().value,'Rename','and is still there later');
  onLine({side:'new',line:11},true);type('Rename these');send();
  const request=asked('line_comment');assert.deepEqual([request.path,request.side,request.line,request.end,request.sha,request.body],['src/a.js','new',11,12,SHA,'Rename these']);
  emit('error',{command:'github',id:request.id,error:'No connection'});assert.equal(write().value,'Rename these','a failure keeps the text');
  send();const count=views.length;answer({},asked('line_comment'));assert.equal(bar(),null);
  answer({pull:pullRequest({id:'PR',talk:[{author:'sam',body:'x',time:1,lines:[]}]})},asked('pull'));
  assert.equal(views.length,count,'the open diff is not drawn again');assert.match(text(),/Conversation1/);
  answer({threads:[pullThread(),pullThread({id:'T3',talk:[{author:'sam',body:'Rename these',time:1}]})],viewed:[]},asked('pull_threads'));
  assert.equal(view().notes.length,2);assert.equal($('repo').querySelector('.gh-said').textContent,'2');

  tap('Why this?');tap('Reply');assert.match(bar().textContent,/Reply to leeWhy this\?/);
  type('Because');send();assert.deepEqual([last().action,last().to,last().body],['reply',5,'Because']);answer({});assert.equal(bar(),null);
  onLine({side:'old',line:11},false);assert.match(bar().textContent,/Line 11old/);open('a.js');assert.equal(bar(),null,'closing the file drops the choice');
  open('a.js');const whole=view().options.load();answer({text:'all'},asked('pull_file'));assert.equal(await whole,'all');
  assert(sent && window && load);
});

test('a thread is one line until it is opened, and a resolved one says so',()=>{
  const long='A long remark. '.repeat(30);
  const {$,tap,answer,text,asked,open,view}=pullFiles([pullFile()],[pullThread({talk:[{author:'lee',body:'**Bold** `start` <!-- hidden -->',time:1},{author:'kim',body:long,time:1}]})]);
  open('a.js');const thread=()=>$('repo').querySelector('.gh-thread');
  assert.match(thread().textContent,/^LKA long remark/);assert.doesNotMatch(text(),/Resolve|hidden/);
  thread().querySelector('.gh-line').click();assert.match(thread().textContent,/2 comments.*Bold start/);assert(thread().querySelector('.cut'));
  tap('Show more');assert.equal(thread().querySelector('.cut'),null);tap('Show less');
  tap('Resolve');assert.deepEqual([asked('resolve').thread,asked('resolve').on],['T1',true]);answer({},asked('resolve'));
  answer({threads:[pullThread({resolved:true})],viewed:[]},asked('pull_threads'));
  assert.match(thread().textContent,/^Resolved · 1 comment/);assert.equal($('repo').querySelector('.gh-said'),null);
  thread().querySelector('.gh-line').click();tap('Reopen');assert.equal(asked('resolve').on,false);assert.equal(view().notes.length,1);
});

test('Settings saves a GitHub token without keeping it on the page',()=>{
  const {$,start,emit,sent,local}=app();start();$('menu').click();$('workspaceSettings').click();
  prefs($,'GitHub').click();
  const status=said(sent,'github_account');assert.equal(status.action,'status');
  emit('github_account',{id:status.id,account:null});
  const field=$('preferences').querySelector('input');assert.equal(field.type,'password');
  field.value='secret-token';[...$('preferences').querySelectorAll('button')].find(b=>b.textContent==='Save token').click();
  const save=said(sent,'github_account');assert.deepEqual([save.action,save.value],['save','secret-token']);assert.equal(field.value,'');
  emit('github_account',{id:save.id,account:{login:'sam',source:'sonic'}});
  assert.match($('preferences').textContent,/sam.*Token saved in Sonic.*Remove token/);
  assert(![...local.values()].some(value=>value.includes('secret-token')));
});

test('Markdown loads pictures from GitHub and from no other host',()=>{
  const {$,emit,start}=app();start();
  emit('answer',{body:'![a](https://github.com/user-attachments/assets/1) ![b](https://raw.githubusercontent.com/o/r/main/b.png) ![c](https://github.com.evil.test/c.png) ![d](http://github.com/d.png)'});
  const answer=$('messages').querySelector('.markdown');
  assert.deepEqual([...answer.querySelectorAll('img.markdown-image')].map(img=>img.getAttribute('src')),
    ['https://github.com/user-attachments/assets/1','https://raw.githubusercontent.com/o/r/main/b.png']);
  assert.match(answer.textContent,/\[Image: c\].*\[Image: d\]/);
});

test('a published visual shows in the conversation, live and from history',()=>{
  const {document,window,emit,start,sent,$}=app([],false,undefined,{},{render:(...args)=>sent.push({type:'nativeRender',args})});start();
  const id='a'.repeat(64),cards=()=>[...$('messages').querySelectorAll('.visual')];
  emit('tool',{id:'r1',name:'html_render',label:'Sales'});assert.equal(cards().length,0);
  emit('result',{id:'r1',body:`Shown to the user. [render:${id}]`});
  const [card]=cards(),frame=card.querySelector('iframe');
  assert.equal(card.querySelector('figcaption span').textContent,'Sales');
  assert.equal(frame.getAttribute('sandbox'),'allow-scripts');
  const request=sent.at(-1);assert.equal(request.type,'render');assert.equal(request.render,id);
  emit('render',{id:request.id,html:'<p>Hi'});
  assert.equal(frame.src,'https://render.invalid/frame.html');
  card.querySelector('button').click();
  assert.deepEqual([...sent.at(-1).args],['Sales','<p>Hi',document.documentElement.dataset.theme]);
  // Failed calls and other tools' output never open one.
  emit('tool',{id:'r2',name:'html_render',label:'Bad'});emit('result',{id:'r2',failed:true,body:`[render:${id}]`});
  emit('tool',{id:'r3',name:'bash',label:'echo'});emit('result',{id:'r3',body:`[render:${id}]`});
  assert.equal(cards().length,1);
  emit('tool',{id:'r4',name:'html_render',label:'Old'});emit('result',{id:'r4',body:`[render:${'b'.repeat(64)}]`});
  emit('error',{command:'render',id:sent.at(-1).id,error:'ENOENT'});
  assert.match(cards()[1].textContent,/no longer available/);
});

test('what a tool saw shows under its row and opens full screen',()=>{
  const {document,emit,start,sent,$}=app([],false,undefined,{},{render:(...args)=>sent.push({type:'nativeRender',args})});start();
  const looks=()=>[...$('messages').querySelectorAll('.looks .picture')],name='c'.repeat(64)+'.jpeg';
  emit('tool',{id:'p1',name:'html_preview',label:'a.html'});
  assert(looks()[0].classList.contains('drawing'));
  emit('result',{id:'p1',body:'It is too wide: the content needs 468 px.',pictures:[name]});
  assert.equal(looks().length,1);assert.equal(looks()[0].textContent,'Too wide');
  const request=sent.findLast(e=>e.type==='picture');assert.equal(request.picture,name);
  emit('picture',{id:request.id,data:'aGk=',mimeType:'image/jpeg'});
  assert.equal(looks()[0].querySelector('img').src,'data:image/jpeg;base64,aGk=');
  looks()[0].click();
  assert.equal(sent.at(-1).args[0],'a.html');assert.match(sent.at(-1).args[1],/<img src="data:image\/jpeg;base64,aGk="/);
  // Repeated checks of one page share a row and a strip.
  emit('tool',{id:'p2',name:'html_preview',label:'a.html'});emit('result',{id:'p2',body:'Rendered',pictures:[name]});
  assert.match($('messages').textContent,/Checked a visual a\.html 2 times/);
  assert.equal($('messages').querySelectorAll('.looks').length,1);assert.equal(looks().length,2);
  // A picture that is no longer stored leaves no empty box.
  emit('tool',{id:'p3',name:'read',label:'gone.png'});emit('result',{id:'p3',body:'',pictures:['d'.repeat(64)+'.png']});
  emit('picture',{id:sent.findLast(e=>e.type==='picture').id});
  assert.equal(looks().length,2);
});

// Dictation.java, as the page sees it.
function speaker({ready=['en-ru-uk'],language='en'}={}) {
  const calls=[],models=[['en-ru-uk',33400935,['en','ru','uk']],['hi-mr-ur',31845582,['hi','mr','ur']],['bn',35834382,['bn']]];
  const local=new Map([['threads','[]'],...(language?[['dictation','phone'],['dictationLanguage',language]]:[])]);
  const call=name=>(...args)=>{calls.push([name,...args]);};
  const ui=app([],false,local,{navigator:{languages:['hi-IN']}},{
    speechModels:()=>JSON.stringify({extra:ready.length?0:1936861,models:models.map(([id,bytes,languages])=>({id,bytes,languages,ready:ready.includes(id)}))}),
    ...Object.fromEntries(['downloadSpeech','cancelSpeechDownload','deleteSpeech','startDictation','stopDictation','discardDictation'].map(name=>[name,call(name)]))
  });
  const id=()=>calls.findLast(c=>c[0]==='startDictation')[1];
  const say=(state,props)=>ui.emit('dictation',{epoch:id(),state,...props});
  // A finger on a microphone button.
  const touch=(mic,type,props={})=>{
    mic.setPointerCapture=()=>{};
    const event=new ui.window.Event(type,{bubbles:true});
    for(const [key,value] of Object.entries({pointerId:1,button:0,clientX:300,timeStamp:0,...props})) Object.defineProperty(event,key,{value});
    mic.dispatchEvent(event);
  };
  const box=()=>ui.document.querySelector('.dictation');
  return {...ui,ready,calls,say,touch,box,names:()=>calls.map(c=>c[0]),toast:()=>ui.$('toast').textContent};
}

test('on-device dictation shows words in the composer, adds them to the draft and never sends',()=>{
  const {$,start,sent,calls,say,box}=speaker();start();
  $('draft').value='Please';$('dictate').click();
  assert.deepEqual(calls.at(-1),['startDictation',1,'en-ru-uk','en']);assert($('composer').classList.contains('dictating'));
  say('listening');assert.match(box().textContent,/Listening/);
  say('words',{text:'Fix the login',tail:' scr',quiet:.1});assert.match(box().textContent,/^Please Fix the login scr/);
  assert.equal(box().querySelector('.dictation-tail').textContent,' scr');
  say('words',{text:'Fix the login screen.',tail:'',quiet:2.3});assert(!calls.some(c=>c[0]==='stopDictation'));
  say('words',{text:'Fix the login screen.',tail:'',quiet:2.5});assert.equal(calls.at(-1)[0],'stopDictation','silence ends it');
  assert.equal($('draft').value,'Please');
  say('done',{text:'Fix the login screen.'});
  assert.equal($('draft').value,'Please Fix the login screen.');assert(!box());assert(!$('composer').classList.contains('dictating'));
  assert(!sent.some(r=>r.type==='prompt' || r.type==='dictate'));
});

test('holding the microphone ignores silence, adds on release and discards on a slide',()=>{
  const {$,start,say,touch,box,names,calls,toast}=speaker();start();
  const mic=$('dictate');
  touch(mic,'pointerdown');say('listening');say('words',{text:'One',tail:'',quiet:30});
  assert(!names().includes('stopDictation'));
  touch(mic,'pointermove',{clientX:260});assert(box());
  touch(mic,'pointerup',{timeStamp:900});mic.click();
  assert.equal(names().filter(n=>n==='stopDictation').length,1);assert.equal(names().filter(n=>n==='startDictation').length,1);
  say('done',{text:'One'});assert.equal($('draft').value,'One');
  touch(mic,'pointerdown');say('listening');say('words',{text:'Two',tail:'',quiet:0});
  touch(mic,'pointermove',{clientX:200});assert.equal(calls.at(-1)[0],'discardDictation');assert(!box());
  touch(mic,'pointerup',{timeStamp:900});mic.click();assert(!box(),'letting go does not start another');
  assert.equal($('draft').value,'One');assert.match(toast(),/discarded/);
  $('toast').querySelector('.toast-act').click();assert.equal($('draft').value,'One Two');
  // A quick tap keeps listening.
  touch(mic,'pointerdown');say('listening');touch(mic,'pointerup',{timeStamp:120});mic.click();assert(box());
  say('words',{text:'',tail:'',quiet:9});assert(box());say('words',{text:'',tail:'',quiet:10});
  assert.equal(calls.at(-1)[0],'stopDictation');say('done',{text:''});assert.match(toast(),/Didn’t hear anything/);
});

test('leaving or going back never loses the draft, and late words from an old take are dropped',()=>{
  const {$,start,emit,say,box,window,calls}=speaker();start();
  $('dictate').click();say('listening');say('words',{text:'Keep this',tail:' too',quiet:0});
  $('menu').click();$('disconnect').click();assert(!box());assert.equal(calls.at(-1)[0],'discardDictation');assert.equal($('draft').value,'Keep this too');
  emit('dictation',{epoch:1,state:'done',text:'late'});assert.equal($('draft').value,'Keep this too');
  $('preferences').querySelector('.settings-back').click();window.goBack();
  $('quickMic').click();assert($('quickComposer').classList.contains('dictating'));say('listening');say('done',{text:'New task'});
  assert.equal($('quickDraft').value,'New task');
  $('quickDraft').value='';$('quickMic').click();say('listening');assert(window.goBack());assert(!box());assert(!$('projects').hidden);
});

test('a dictation that cannot start says why and offers Android speech',()=>{
  for(const [reason,words] of [['mic',/can’t use the microphone/],['busy',/busy/],['missing',/isn’t downloaded/],['broken',/won’t load/],['unsupported',/doesn’t work/]]) {
    const {$,start,say,box,sent,local}=speaker();start();
    $('dictate').click();say('failed',{reason});assert.match(box().textContent,words);
    [...box().querySelectorAll('button')].find(b=>/Android’s/.test(b.textContent)).click();
    assert(!box());assert.equal(local.get('dictation'),'');
    $('dictate').click();assert.equal(sent.at(-1).type,'dictate');
  }
  const {$,start,say,box,calls}=speaker();start();
  $('dictate').click();say('failed',{reason:'broken'});box().querySelector('.primary').click();
  assert.deepEqual(calls.at(-1),['downloadSpeech','en-ru-uk']);
});

test('nothing is deleted while a speech language downloads',()=>{
  const {$,start,emit,say,box,names,toast}=speaker();start();
  $('dictate').click();say('failed',{reason:'broken'});box().querySelector('.primary').click();
  $('menu').click();$('disconnect').click();prefs($,'Voice input').click();
  const remove=()=>{prefs($,'Delete').click();$('content').querySelector('.danger').click();};
  remove();assert(!names().includes('deleteSpeech'));assert.match(toast(),/Wait for the download/);
  emit('speech_model',{id:'en-ru-uk',done:true,error:''});assert.match(toast(),/English is ready/);
  remove();assert.equal(names().at(-1),'deleteSpeech');
});

test('Settings downloads a speech language, switches to it, and falls back to Android when it is deleted',()=>{
  const ui=speaker({ready:[],language:''}),{$,emit,calls,ready,local,sent,start}=ui;start();
  $('dictate').click();assert.equal(sent.at(-1).type,'dictate','Android speech is the default');emit('attachment',{epoch:sent.at(-1).epoch});
  $('menu').click();$('disconnect').click();
  assert.match(prefs($,'Voice input').textContent,/Android speech/);prefs($,'Voice input').click();
  prefs($,'On this phone').click();
  const hindi=()=>prefs($,'Hindi');
  assert.match(hindi().textContent,/हिन्दी.*Also adds Marathi, Urdu.*34 MB/);
  assert($('preferences').textContent.indexOf('Hindi')<$('preferences').textContent.indexOf('All languages'),'the phone’s language is suggested');
  assert.deepEqual(calls,[]);hindi().click();assert.deepEqual(calls.at(-1),['downloadSpeech','hi-mr-ur']);
  emit('speech_model',{id:'hi-mr-ur',percent:40});assert.match(hindi().textContent,/40% · Cancel/);
  prefs($,'Bangla').click();assert.equal(calls.length,1,'one download at a time');
  hindi().click();assert.equal(calls.at(-1)[0],'cancelSpeechDownload');
  emit('speech_model',{id:'hi-mr-ur',done:true,cancelled:true,error:''});assert.equal(local.get('dictation'),undefined);
  hindi().click();emit('speech_model',{id:'hi-mr-ur',done:true,error:'Try later.'});assert.match(ui.toast(),/Couldn’t download Hindi. Try later/);
  hindi().click();ready.push('hi-mr-ur');emit('speech_model',{id:'hi-mr-ur',done:true,error:''});
  assert.equal(local.get('dictationLanguage'),'hi');assert.equal(hindi().getAttribute('aria-current'),'true');
  $('preferences').querySelector('.settings-back').click();
  prefs($,'Delete').click();$('content').querySelector('.danger').click();assert.deepEqual(calls.at(-1),['deleteSpeech','hi-mr-ur']);
  ready.pop();emit('speech_model',{id:'hi-mr-ur',done:true,error:''});
  assert.equal(local.get('dictation'),'');assert(!prefs($,'Delete'));
});

function widgeted(threads,{tap=null,device={},storage}={}) {
  const native={tap,told:[],keyboards:0};
  const ui=app(threads,true,storage,{},{
    widgets:state=>native.told.push(JSON.parse(state)),keyboard:()=>native.keyboards++,
    widgetTap:()=>{const {tap}=native;native.tap=null;return tap?JSON.stringify(tap):undefined;},...device});
  return {...ui,native,told:()=>native.told.at(-1),press(action,session='') {native.tap={action,session};ui.window.resumed();}};
}
const widgetThreads=()=>[
  {cwd:home+'/sonic',session:'kid',title:'Worker',harness:'pi',parent:'fix',time:Date.now()},
  {cwd:home+'/sonic',session:'fix',title:'Fix login',harness:'claude',time:Date.now()},
  {cwd:home+'/ledger',session:'csv',title:'Add CSV export',harness:'codex',time:Date.now()-1000}];

test('the widget learns thread names, the open thread and where a prompt would go',()=>{
  const {told,emit,press,native}=widgeted(widgetThreads());
  emit('connected',{home});
  assert.equal(told().hint,'Ask Claude in sonic');assert.equal(told().open,'');
  assert.equal(told().threads.fix.project,'sonic');assert.equal(told().threads.fix.harness,'claude');assert.equal(told().threads.kid.parent,'fix');
  press('open','csv');assert.equal(told().open,'csv');
  const count=native.told.length;press('open','csv');assert.equal(native.told.length,count,'nothing new to tell');
});

test('a tap on the widget opens its thread, also when it starts Sonic',()=>{
  const {sent,emit,press,$}=widgeted(widgetThreads(),{tap:{action:'open',session:'csv'}});
  assert(!sent.some(r=>r.type==='open'),'waits for the runtime');
  emit('connected',{home});
  assert.equal(sent.at(-1).type,'open');assert.equal(sent.at(-1).session,'csv');
  press('open','gone');assert(!$('projects').hidden,'a deleted thread leads to the Inbox');
});

test('Changes on the widget shows them once the thread is ready',()=>{
  const {sent,emit,press}=widgeted(widgetThreads());
  emit('connected',{home});press('changes','fix');
  assert.equal(sent.at(-1).type,'open');
  emit('ready');assert.equal(sent.filter(r=>r.type==='changes').length,1);
  emit('ready');assert.equal(sent.filter(r=>r.type==='changes').length,1);
});

test('the widget starts a prompt with the last agent and folder',()=>{
  const {sent,emit,press,native}=widgeted(widgetThreads());
  emit('connected',{home});press('new');
  const opened=sent.at(-1);
  assert.equal(opened.type,'open');assert.equal(opened.cwd,home+'/sonic');assert.equal(opened.harness,'claude');assert.equal(native.keyboards,1);
  press('new');assert.equal(sent.filter(r=>r.type==='open').length,1,'an unused thread is used again');
  press('dictate');assert(!sent.some(r=>r.type==='dictate'));
  emit('ready');assert.equal(sent.filter(r=>r.type==='dictate').length,1);
});

test('the widget leaves the choice of agent to you if the last one can’t start',()=>{
  const storage=new Map([['threads',JSON.stringify(widgetThreads())],['agents',JSON.stringify({claude:'signed_out',pi:'ready'})]]);
  const {sent,emit,press,document}=widgeted([],{storage});
  emit('connected',{home});press('new');
  assert(!sent.some(r=>r.type==='open'));assert(document.querySelector('[data-tab=pi]'));
});

test('without threads the widget starts in the Inbox',()=>{
  const {told,emit,press,$,native}=widgeted([]);
  emit('connected',{home});assert.equal(told().hint,'');
  press('new');assert(!$('projects').hidden);assert.equal(native.keyboards,1);
});

test('widgets that show usage get it, without asking agents too often',()=>{
  let shown=false;
  const threads=widgetThreads(),{told,emit,sent,window}=widgeted(threads,{device:{widgetsShowUsage:()=>shown}});
  const asked=()=>sent.filter(r=>r.type==='limits' || r.type==='usage');
  emit('connected',{home});window.resumed();assert.equal(asked().length,0,'no such widget');
  shown=true;window.resumed();window.resumed();assert.deepEqual(asked().map(r=>r.type),['usage','limits']);
  const [usage,limits]=asked(),days=usage.starts.length;
  emit('usage',{id:usage.id,sessions:{},rows:[{day:days-1,harness:'claude',model:'m',input:1,output:2,cacheRead:3,cacheWrite:4,cost:0,unpriced:0}]});
  assert.equal(told().usage.start,usage.starts[0]);assert.equal(told().usage.days.length,days);assert.equal(told().usage.days.at(-1),10);
  emit('limits',{id:limits.id,agents:['codex','claude','antigravity','opencode'],silent:[]});
  emit('limits',{id:limits.id,harness:'codex',limits:[{name:'5 hours',used:5,resets:9}]});
  emit('limits',{id:limits.id,harness:'opencode',limits:[]});
  emit('limits',{id:limits.id,harness:'antigravity',error:'No reply'});
  assert.equal(told().limits.first,'codex','the first that has limits');
  emit('limits',{id:limits.id,harness:'claude',limits:[{name:'5 hours',used:38,resets:7},{name:'7 days',used:1},{name:'7 days, Opus',used:2}]});
  assert.equal(told().limits.first,'claude','better the agent you use');
  assert.deepEqual(told().limits.agents.map(a=>[a.harness,a.windows.map(w=>w.used)]),[['codex',[5]],['claude',[38,1]],['antigravity',[]]]);
});

test('the other widgets lead to the Inbox, Usage and a routine',()=>{
  const {emit,press,$}=widgeted(widgetThreads());
  emit('connected',{home});press('open','csv');assert($('projects').hidden);
  press('inbox');assert(!$('projects').hidden);
  press('limits');assert(!$('preferences').hidden);assert.match($('preferences').textContent,/Checking limits/);
  press('usage');assert(!$('preferences').hidden);assert.match($('preferences').textContent,/Adding up usage/);
  press('routine','gone');assert(!$('projects').hidden);assert.equal($('sheetTitle').textContent,'Routines');
});

test('a widget an agent made fills in a prompt but never sends it, nor replaces yours',()=>{
  const {$,emit,press,sent}=widgeted(widgetThreads());
  emit('connected',{home});press('draft','Summarize my open pull requests');
  assert.equal($('draft').value,'Summarize my open pull requests');emit('ready');
  assert(!sent.some(r=>r.type==='prompt'));
  $('draft').value='My own words';press('draft','Something else');assert.equal($('draft').value,'My own words');
});

test('Settings lists the widgets agents made, to add, change or delete',()=>{
  let made=[{name:'system-stats',title:'System stats',size:'small',placed:0}];const done=[];
  const {$,emit,document}=widgeted(widgetThreads(),{device:{customWidgets:()=>JSON.stringify(made),addWidget:name=>done.push(['add',name]),deleteWidget:name=>done.push(['delete',name])}});
  const tap=(root,text)=>[...root.querySelectorAll('button')].find(b=>b.textContent.includes(text)).click();
  emit('connected',{home});$('disconnect').click();tap($('preferences'),'Widgets');
  assert.match($('preferences').textContent,/System stats2×2/);
  tap($('preferences'),'System stats');tap($('content'),'Add to home screen');
  tap($('preferences'),'System stats');tap($('content'),'Delete');tap($('content'),'Delete');
  assert.deepEqual(done,[['add','system-stats'],['delete','system-stats']]);
  made=[];emit('custom_widgets');assert.match($('preferences').textContent,/No widgets yet/);
  made=[{name:'prs',title:'Pull requests',size:'wide',placed:1}];emit('custom_widgets');assert.match($('preferences').textContent,/Pull requests4×2 · On home screen/);
  tap($('preferences'),'Pull requests');tap($('content'),'Change it');
  assert.match($('draft').value,/“Pull requests” \(prs\)/);
});

test('losing Termux while a project is being created leaves the form usable',()=>{
  const {$,emit,start,sent}=app([],false,undefined,{},{embedded:()=>true,runtime:()=>'termux',provider:()=>''});
  const button=()=>$('content').querySelector('button.primary');
  const open=()=>{$('newProject').click();const name=$('content').querySelector('#projectName');name.value='site';name.oninput();};
  start();
  $('menu').click();emit('offline',{error:'Termux disconnected.'});emit('connected',{home});
  open();button().click();
  assert.equal(sent.at(-1).type,'createProject');assert(button().disabled);
  emit('offline',{error:'Termux disconnected.'});emit('connected',{home});
  open();
  assert.equal(button().textContent,'Create project');assert(!button().disabled);
});

test('losing Termux while a sign-in starts offers to sign in again',()=>{
  for(const [harness,name] of [['codex','Codex'],['antigravity','Antigravity']]) {
    const {$,emit,sent}=app([],false,undefined,{},{termux:()=>{}});
    const labels=()=>[...$('preferences').querySelectorAll('button')].map(b=>b.textContent);
    const open=()=>{$('disconnect').click();$('preferences').querySelector('[data-view=agents]').click();$('preferences').querySelector(`[data-view=${harness}]`).click();};
    emit('connected',{home});emit('harness_status',{harness,state:'signed_out'});
    open();
    [...$('preferences').querySelectorAll('button')].find(b=>b.textContent==='Sign in to '+name).click();
    assert(!labels().includes('Sign in to '+name));
    emit('offline',{error:'Termux disconnected.'});emit('connected',{home});emit('harness_status',{harness,state:'signed_out'});
    open();
    assert(labels().includes('Sign in to '+name),harness);
  }
});

// What a new thread asks about its project, apart from the context ring's requests.
const work=({rings},type,action)=>rings.findLast(r=>r.type===type && r.project && (!action || r.action===action));

test('a new thread picks up what is unfinished in its project',()=>{
  const time=Date.now()-2*3600e3,thread=(session,title,props)=>({session,cwd:home,title,time,harness:'claude',...props});
  const ui=app([thread('a','Home screen widgets'),thread('b','Older',{time:time-9e5}),thread('c','Settled',{time:time+9,settledAt:time}),
    thread('d','Elsewhere',{cwd:home+'/other',time:time+9}),thread('e','A subagent',{parent:'a',time:time+9})]);
  const {$,emit,start,sent}=ui;
  start();
  const rows=()=>[...$('ideas').querySelectorAll('.row')].map(row=>row.querySelector('span').textContent);
  assert($('welcome').classList.contains('waiting'));
  const asked=work(ui,'changes');assert.equal(asked.project,home);
  emit('changes',{id:asked.id,epoch:asked.epoch,branch:'tool-pictures...origin/tool-pictures',files:[
    {index:' ',work:'M',path:'a.js',added:100,deleted:41},{index:'?',work:'?',path:'b.js',added:28}]});
  assert(!$('welcome').classList.contains('waiting'));
  assert.equal($('welcomeTitle').textContent,'Pick up where you left off');
  assert.deepEqual(rows(),['Finish 2 changed files+128 −41 on tool-pictures','Continue “Home screen widgets”Claude stopped 2h ago']);
  $('ideas').querySelector('button').click();
  assert.equal($('draft').value,'Look at my uncommitted changes on tool-pictures and finish what is missing.');
  // A new agent can't see another thread, so that one is opened.
  $('ideas').querySelectorAll('button')[1].click();
  const open=sent.at(-1);assert.equal(open.type,'open');assert.equal(open.session,'a');assert.equal(open.resume,true);
});

test('a new thread offers a failing check and an issue once GitHub is connected',()=>{
  const ui=app(),{$,emit,start,window}=ui;
  emit('connected',{home});$('disconnect').click();prefs($,'GitHub').click();
  emit('github_account',{id:ui.sent.at(-1).id,account:{login:'me',source:'gh'}});
  while(window.goBack() && $('projects').hidden);
  start();
  const answer=(type,action,props)=>{const {id,epoch}=work(ui,type,action);emit(type,{id,epoch,...props});};
  const item=(number,title,props)=>({number,title,author:'you',labels:[],...props});
  const rows=()=>[...$('ideas').querySelectorAll('.row')].map(row=>row.querySelector('span').textContent);
  answer('github','pulls',{stale:true,items:[item(9,'Theirs',{checks:'failed'}),item(8,'Mine',{checks:'failed',author:'me'})]});
  answer('github','issues',{items:[item(36,'Add CI')]});
  assert($('welcome').classList.contains('waiting'),'Git has not answered');
  const {id,epoch}=work(ui,'changes');emit('error',{command:'changes',id,epoch,error:'not a git repository'});
  assert(!$('welcome').classList.contains('waiting'));
  assert.deepEqual(rows(),['Fix the failing check on #8Mine','Start on #36Add CI']);
  const kept=$('ideas').firstElementChild;
  answer('github','pulls',{items:[item(8,'Mine',{checks:'failed',author:'me'})]});
  assert.equal($('ideas').firstElementChild,kept,'the same rows stay in place');
  kept.click();assert.match($('draft').value,/pull request #8 \(Mine\)/);
});

test('a project with nothing unfinished offers ways to begin',()=>{
  const ui=app(),{$,emit,start}=ui;start();
  const {id,epoch}=work(ui,'changes');emit('changes',{id,epoch,branch:'main',files:[]});
  assert.equal($('welcomeTitle').textContent,'What should we build?');assert($('welcomeNote').hidden);
  assert.deepEqual([...$('ideas').querySelectorAll('.row')].map(row=>row.textContent),['Implement a feature','Fix a bug','Run project checks']);
});


test('a streaming reply redraws only what changed, and always matches a full render',()=>{
  const body=['# Title','Some **bold** text with a [late link][1]\nand a second line.','- one\n- two\n\n  loose\n- [x] three',
    '| a | b |\n|:--|--:|\n| 1 | 2 |','```ts\nconst a=1;\n\nconst b=2;\n```','> quoted\n> more','<details><summary>More</summary>\n\ninside\n\n</details>','one<br>\ntwo',
    '<pre>a<br>\nb</pre>','$$\nx^2\n$$','![far](https://github.com/a.png)','Last words.','[1]: https://example.com'].join('\n\n');
  const ui=app(),{$,emit,start,frames,run}=ui;start();
  const draw=()=>{while(frames.length) frames.shift()();};draw();
  run('globalThis.dressed=0;{const dress=dressMarkdown;dressMarkdown=(root,...rest)=>{dressed+=root.children.length;return dress(root,...rest);};}');
  for(let i=0;i<body.length;i++) {
    emit('delta',{body:body[i]});draw();
    const shown=$('messages').querySelector('.answer>div').innerHTML,held=run('dressed');
    run(`globalThis.whole=el('div');markdown(whole,${JSON.stringify(body.slice(0,i+1))},false,true)`);
    assert.equal(shown,run('whole.innerHTML'),`after ${JSON.stringify(body.slice(Math.max(0,i-20),i+1))}`);
    run(`dressed=${held}`);
  }
  assert(run('dressed')<body.length*2,'finished blocks are left alone'); // About one block an update, not all of them.
  emit('answer',{body});draw();
  run(`globalThis.whole=el('div');markdown(whole,${JSON.stringify(body)},true)`);
  assert.equal($('messages').querySelector('.answer>div').innerHTML,run('whole.innerHTML'));
});

test('finished blocks stay the same nodes while a reply streams',()=>{
  const {$,emit,start,frames}=app();start();
  const draw=()=>{while(frames.length) frames.shift()();};
  emit('delta',{body:'First.\n\n```js\na\n```\n\nThi'});draw();
  const box=$('messages').querySelector('.answer>div'),[first,code,last]=box.childNodes;
  emit('delta',{body:'rd.\n\nFourth.'});draw();
  assert.equal(box.childNodes[0],first);assert.equal(box.childNodes[1],code);
  assert.notEqual(box.childNodes[2],last);assert.equal(box.childNodes[2].textContent,'Third.');assert.equal(box.childNodes.length,4);
});

test('replayed tool calls do not search the chat for clocks, and live ones still do',()=>{
  const {$,emit,start,sent}=app();start();
  const log=$('messages'),find=log.querySelectorAll.bind(log);let searches=0;
  log.querySelectorAll=selector=>{if(selector==='[data-since]') searches++;return find(selector);};
  const calls=from=>{for(let i=from;i<from+5;i++) {emit('tool',{id:'t'+i,name:'bash',label:'ls'});emit('result',{id:'t'+i,body:'ok'});}};
  const {epoch,cwd,session}=sent.findLast(request=>request.type==='open');
  emit('connected',{home,live:{epoch,cwd,session}}); // Opening again starts a replay.
  emit('history');calls(0);assert.equal(searches,0);
  emit('ready');calls(5);assert(searches>0);
});

// A thread that has more than it opened with.
function longThread(ready={}) {
  const ui=app(),{emit,start,sent}=ui;start();
  const {epoch,cwd,session}=sent.findLast(request=>request.type==='open');
  emit('connected',{home,live:{epoch,cwd,session}});emit('history');
  emit('rows',{events:[{kind:'user',body:'Newest question',history:true},{kind:'answer',body:'Newest answer',history:true}]});
  emit('ready',{older:5,first:'The very first',...ready});
  return {...ui,more:()=>ui.$('messages').querySelector('.earlier')};
}
test('a long thread opens at its end, and earlier messages are added above',()=>{
  const {$,emit,sent,more}=longThread(),log=$('messages'),newest=[...log.children].slice(1);
  assert.equal(log.firstElementChild,more());assert.match(log.textContent,/Newest question.*Newest answer/s);
  more().click();more().click();
  const asks=sent.filter(r=>r.type==='older');assert.equal(asks.length,1);assert(more().disabled);
  const [{id}]=asks;
  emit('older',{id:'another',events:[{kind:'answer',body:'Wrong'}],older:0});assert.doesNotMatch(log.textContent,/Wrong/);
  emit('error',{command:'older',id,error:'Busy'});assert(!more().disabled);assert.doesNotMatch(log.textContent,/Busy/);
  more().click();const again=sent.at(-1).id;
  emit('older',{id:again,part:true,events:[{kind:'user',body:'Older question',history:true},{kind:'tool',id:'t1',name:'bash',label:'ls'}]});
  assert.doesNotMatch(log.textContent,/Older question/);
  emit('older',{id:again,events:[{kind:'result',id:'t1',body:'ok'},{kind:'answer',body:'Older answer',history:true}],older:1});
  assert.match(log.textContent,/Older question.*Ran command ls.*Older answer.*Newest question.*Newest answer/s);
  assert.deepEqual([...log.children].slice(-newest.length),newest,'what was there is not drawn again');
  assert.equal(log.querySelectorAll('.earlier').length,1);assert.equal(log.firstElementChild,more());
  more().click();emit('older',{id:sent.at(-1).id,events:[{kind:'user',body:'The very first',history:true}],older:0});
  assert.equal(more(),null);assert.match(log.firstElementChild.textContent,/The very first/);
});
test('earlier messages leave a running reply and its calls alone',()=>{
  const {$,emit,sent,more}=longThread({busy:true}),log=$('messages');
  emit('tool',{id:'t1',name:'bash',label:'sleep'});more().click();
  emit('older',{id:sent.at(-1).id,events:[{kind:'tool',id:'t1',name:'read',label:'a.ts'},{kind:'result',id:'t1',body:'old'},{kind:'tool',id:'t2',name:'read',label:'b.ts'}],older:0});
  const [old,live]=log.querySelectorAll('.operations,.tool');
  assert.equal(old.dataset.state,'fail','a call that never finished');assert.equal(live.dataset.state,'running');
  emit('result',{id:'t1',body:'done'});assert.equal(live.dataset.state,'ok');
  emit('delta',{body:'More'});assert.match(log.lastElementChild.className,/answer/);
});
test('an unanswered question among the earlier messages is not taken for an unsent one',()=>{
  for(const asked of ['Fix it',undefined]) {
    const ui=app(),{$,emit,start,sent}=ui;start();$('draft').value='Fix it';$('send').click();
    const {epoch,cwd,session}=sent.findLast(request=>request.type==='open');
    emit('connected',{home,live:{epoch,cwd,session}});emit('history');
    emit('rows',{events:[{kind:'answer',body:'Working',history:true}]});emit('ready',{older:3,asked});
    assert.equal($('draft').value,asked?'':'Fix it');
  }
});
test('a routine made from a long thread starts from its first message',()=>{
  const ui=longThread();assert.equal(ui.run('firstAsked'),'The very first');
  ui.run('routineFromThread()');assert.equal(ui.$('content').querySelector('textarea').value,'The very first');
});
test('long output of a reopened thread is fetched when its call is opened',()=>{
  const ui=app(),{$,emit,start,sent}=ui;start();
  const {epoch,cwd,session}=sent.findLast(request=>request.type==='open');
  emit('connected',{home,live:{epoch,cwd,session}});emit('history');
  emit('rows',{events:[{kind:'tool',id:'a',name:'bash',label:'make'},{kind:'result',id:'a',body:'start\n…',more:7},
    {kind:'tool',id:'b',name:'bash',label:'ls'},{kind:'result',id:'b',body:'short'}]});emit('ready');
  assert(!sent.some(r=>r.type==='outputs'));
  $('messages').querySelector('.operations').click();
  const ask=sent.at(-1);assert.equal(ask.type,'outputs');assert.deepEqual(ask.numbers,[7]);
  assert.match($('content').textContent,/start/);
  emit('outputs',{id:ask.id,bodies:['start\nmiddle\nthe end']});
  assert.match($('content').textContent,/the end/);
  $('content').querySelector('.call-open').click();assert.match($('content').textContent,/middle/);
  assert.equal(sent.filter(r=>r.type==='outputs').length,1);
});

const turnOf=(props={})=>({turn:'t1',title:'Fix login',latest:true,committed:false,count:2,
  files:[{path:'src/a.js',status:'M',added:3,deleted:1},{path:'new.js',status:'A',added:5,deleted:0}],...props});
test('a turn with many files lists a few until asked for the rest',()=>{
  const {emit,start,document}=app();start();
  emit('turn',turnOf({count:9,files:Array.from({length:8},(_,i)=>({path:`f${i}.js`,status:'M',added:1,deleted:0}))}));
  const card=document.querySelector('.turn-card'),more=card.querySelector('li button.more');
  assert.equal(card.querySelectorAll('li button.line').length,5);assert.equal(more.textContent,'Show 3 more files');
  more.click();
  assert.equal(card.querySelectorAll('li button.line').length+card.querySelectorAll('li.line').length,9);assert.match(card.textContent,/f7\.js.*And 1 more file\./);
  assert(!card.querySelector('li button.more'));
});
test('a file of a turn opens what that turn changed in it',()=>{
  const {$,emit,start,sent,document}=app();start();
  emit('turn',turnOf());
  document.querySelectorAll('.turn-card li button')[1].click();
  assert(!$('editor').hidden);assert.equal($('editorTitle').textContent,'Fix login');
  assert.deepEqual(sent.filter(r=>r.type==='turn_file').map(r=>[r.turn,r.path]),[['t1','src/a.js'],['t1','new.js']]);
  assert(!sent.some(r=>r.type==='file'),'not compared with the last commit');
});
test('a finished turn offers to undo its files, and to redo them',()=>{
  const {$,emit,start,sent,document}=app();start();
  const card=()=>document.querySelector('.turn-card');
  emit('turn',turnOf());
  assert.match(card().textContent,/^2 files changed\+8−1Undosrc\/a\.js\+3−1new\.jsNew\+5$/);
  card().querySelector('button').click();
  assert.match($('content').textContent,/before “Fix login”.*src\/a\.jsWill be changed back.*new\.jsWill be deleted/);
  assert(!sent.some(r=>r.type==='undo_turn'),'asks first');
  [...$('content').querySelectorAll('button')].find(b=>b.textContent==='Undo').click();
  const ask=sent.at(-1);assert.deepEqual([ask.type,ask.turn,ask.redo],['undo_turn','t1',false]);
  emit('undo_turn',{id:ask.id,restored:1,kept:['new.js'],next:turnOf({turn:'t0',title:'Earlier',latest:false,count:1})});
  assert.match($('toast').textContent,/1 file put back, 1 kept as changed since/);
  assert.equal(document.querySelectorAll('.turn-card').length,1);assert.match(card().textContent,/^“Earlier” · 1 file changed/);
  $('toast').querySelector('button').click();
  assert.deepEqual([sent.at(-1).turn,sent.at(-1).redo],['t1',true]);
  emit('error',{command:'undo_turn',id:sent.at(-1).id,error:'These files have changed since.'});
  assert.match($('toast').textContent,/changed since/);assert(card());
  // A new message starts a new turn.
  $('draft').value='Next';$('draft').oninput?.();$('send').click();assert.equal(sent.at(-1).type,'prompt');assert(!card());
});

test('commits chosen files with a message and branch, asking who you are only when Git needs it',()=>{
  const {$,emit,start,sent}=app();start();
  $('draft').value='Fix the login page';$('send').click();emit('idle');
  $('changes').click();
  const files=[{index:' ',work:'M',path:'src/a.js',added:3},{index:'?',work:'?',path:'notes.txt'}];
  emit('changes',{id:sent.at(-1).id,branch:'main...origin/main',files:[files[0]]});
  assert(!$('gitFoot').hidden && $('gitReview').hidden,'one file can be committed too');
  emit('idle');emit('changes',{id:sent.findLast(r=>r.type==='changes').id,branch:'main...origin/main',files});
  $('gitCommit').click();
  const field=id=>$('content').querySelector('#commit-'+id),submit=()=>$('content').querySelector('button.primary');
  const type=(id,value)=>{field(id).value=value;field(id).oninput();};
  assert.equal(field('message').value,'Fix the login page');assert.equal(field('branch').value,'main');
  assert.match($('content').textContent,/can’t push this branch/);assert.equal(submit().textContent,'Commit 2 files');
  $('content').querySelectorAll('[role=checkbox]')[1].click();assert.equal(submit().textContent,'Commit 1 file');
  type('message','');assert(submit().disabled);type('message','Fix login');type('branch','login');
  assert.match($('content').textContent,/Creates this branch/);
  submit().click();
  let ask=sent.at(-1);assert.deepEqual([ask.type,ask.message,ask.branch,ask.paths,ask.project],['commit','Fix login','login',['src/a.js'],undefined]);
  assert(submit().disabled);
  emit('commit',{id:ask.id,identity:true});
  assert(submit().disabled);assert.equal(field('message').value,'Fix login');
  type('name','Ada');type('email','ada@example.com');submit().click();
  ask=sent.at(-1);assert.deepEqual([ask.name,ask.email,ask.paths],['Ada','ada@example.com',['src/a.js']]);
  emit('error',{command:'commit',id:ask.id,error:'The hook failed.'});
  assert.match($('content').querySelector('[role=alert]').textContent,/hook failed/);
  submit().click();emit('commit',{id:sent.at(-1).id,commit:'abc1234',branch:'login'});
  assert.match($('toast').textContent,/Committed abc1234 on login/);assert($('sheet').parentElement.inert);assert(!$('git').hidden);
});

test('a new thread can move to a separate copy, which stays listed under its project',()=>{
  const {$,emit,start,sent,document,local,run}=app();start();
  const work=sent.find(r=>r.type==='changes' && r.passive) || {id:run('workAsked')};
  assert($('separate').hidden,'not before Git has answered');
  emit('changes',{id:work.id,branch:'main',files:[]});assert(!$('separate').hidden);
  $('draft').value='Try an idea';
  $('separate').click();const ask=sent.at(-1);assert.deepEqual([ask.type,ask.action,ask.project],['copy','create',home]);
  assert($('separate').disabled);
  const copy=home+'/.sonic/worktrees/home-1a2b3c4d';
  emit('copy',{id:ask.id,action:'create',cwd:copy,project:home,branch:'sonic/1a2b3c4d',left:2});
  const open=sent.findLast(r=>r.type==='open');assert.equal(open.cwd,copy);assert.equal(open.harness,'pi');
  assert.equal($('draft').value,'Try an idea');assert.match($('toast').textContent,/2 uncommitted changes stayed in Home/);
  emit('state',{model:{id:'local',name:'Example'},level:'low'});emit('ready');
  $('send').click();emit('idle');
  assert.equal(run(`projectOf(${JSON.stringify(copy)})`),home);assert.deepEqual([...run('workspacePaths()')],[home]);
  $('more').click();assert(!$('separateCopy').hidden);$('separateCopy').click();
  emit('copy',{id:sent.at(-1).id,action:'state',project:home,branch:'sonic/1a2b3c4d',into:'main',changed:0,ahead:1});
  const press=text=>[...$('content').querySelectorAll('button')].find(b=>b.textContent===text).click();
  press('Merge into main');press('Merge');assert.deepEqual([sent.at(-1).action,sent.at(-1).project],['merge',copy]);
  emit('error',{command:'copy',id:sent.at(-1).id,error:'Both changed the same lines.'});assert.match($('toast').textContent,/same lines/);
  $('more').click();$('separateCopy').click();
  emit('copy',{id:sent.at(-1).id,action:'state',project:home,branch:'sonic/1a2b3c4d',into:'main',changed:0,ahead:0});
  press('Remove copy');press('Remove');
  emit('copy',{id:sent.at(-1).id,action:'remove',project:home,branch:''});
  assert(!$('projects').hidden);assert(JSON.parse(local.get('threads')).find(t=>t.cwd===copy).archivedAt);
});

test('an approval answered from its notification leaves the page too',()=>{
  const {$,emit,start,run}=app();start();
  $('draft').value='Go';$('send').click();
  const session=run('current.session');
  emit('approval',{id:'r1',session,body:'npm test'});assert(!$('approval').hidden);
  emit('answered',{session,id:'old',value:'Allow once'});assert(!$('approval').hidden,'another request');
  emit('answered',{session,id:'r1',value:'Allow once'});assert($('approval').hidden);
  assert.equal(run(`runs.get(${JSON.stringify(session)})`),'Running');
});

test('shared text and pictures wait in a draft for a project, and nothing is sent',()=>{
  let tap=null;const asked=[];
  const {$,emit,start,sent,window}=app([],false,null,{}, {widgetTap:()=>{const value=tap;tap=null;return value;},sharedImage:epoch=>asked.push(epoch)});
  start();$('draft').value='Go';$('send').click();emit('idle');
  tap=JSON.stringify({action:'share',text:'Look at https://example.com',images:2});
  const before=sent.filter(r=>r.type==='prompt').length;
  window.resumed();
  assert(!$('projects').hidden);assert.equal($('quickDraft').value,'Look at https://example.com');
  assert.match($('sheetTitle').textContent,/New thread in/);
  $('content').querySelector('.folder-row').click();
  assert.equal($('draft').value,'Look at https://example.com');assert.equal(asked.length,0,'not before the thread is ready');
  $('content').querySelector('[data-tab=pi]').click();$('content').querySelector('.model-row').click();
  emit('state',{model:{id:'local',name:'Example'},level:'low'});emit('ready');
  assert.equal(asked.length,1);
  emit('attachment',{epoch:asked[0],data:'AAAA'});assert.equal(asked.length,2);
  emit('attachment',{epoch:asked[1],error:'Could not read this image.'});assert.equal(asked.length,2);
  assert.equal($('attachments').querySelectorAll('.photo').length,1);
  assert.equal(sent.filter(r=>r.type==='prompt').length,before);
});

test('a newer release is offered in the Inbox and Settings, and can be skipped or turned off',()=>{
  const opened=[];
  const {$,emit,sent,run,local}=app([],true,null,{}, {openUrl:url=>opened.push(url)});
  emit('connected',{home});
  const own=run('appVersion()'),url='https://github.com/harsh-m-patil/sonic/releases/tag/v99.0.0';
  assert($('update').hidden);
  assert(run(`newerVersion('0.10.0','0.9.9')`) && !run(`newerVersion('0.9.0','0.9.0')`) && !run(`newerVersion('0.9.9','1.0.0')`));
  run('checkUpdate()');const asks=()=>sent.filter(r=>r.type==='update');assert.equal(asks().length,1);
  emit('update',{id:asks()[0].id,version:own,url});assert($('update').hidden);
  run('checkUpdate()');assert.equal(asks().length,1,'once a day');
  run('checkUpdate(true)');emit('update',{id:asks()[1].id,version:'99.0.0',url,body:'**New** things'});
  assert.match($('content').textContent,/You have .*New things/);
  assert.match($('update').textContent,/Sonic 99\.0\.0 is available/);assert(!$('update').hidden);
  $('content').querySelector('button.primary').click();assert.deepEqual(opened,[url]);
  $('update').click();[...$('content').querySelectorAll('button')].find(b=>/Skip/.test(b.textContent)).click();assert($('update').hidden);
  local.delete('updateSkipped');local.set('updateChecked','0');local.set('updates','0');
  run('paintUpdate();checkUpdate()');assert($('update').hidden);assert.equal(asks().length,2);
});

test('the update is downloaded and installed from inside Sonic',()=>{
  const asked=[],opened=[];
  const {$,emit,sent,run}=app([],true,null,{}, {openUrl:url=>opened.push(url),updateApp:version=>asked.push(version)});
  emit('connected',{home});
  run('checkUpdate(true)');
  emit('update',{id:sent.findLast(r=>r.type==='update').id,version:'99.0.0',url:'https://github.com/harsh-m-patil/sonic/releases/tag/v99.0.0'});
  assert.equal($('updateGo').textContent,'Update');
  $('updateGo').click();assert.deepEqual(asked,['99.0.0']);
  emit('app_update',{state:'downloading',percent:42});
  assert.equal($('updateGo').textContent,'Downloading… 42%');assert($('updateGo').disabled);
  emit('app_update',{state:'ready',reason:'Agents are still working. Install when they finish.'});
  assert.equal($('updateGo').textContent,'Install');assert(!$('updateGo').disabled);
  assert.match($('updateStatus').textContent,/still working/);
  emit('app_update',{state:'permission'});assert.match($('updateStatus').textContent,/Allow Sonic/);
  assert.deepEqual(opened,[]);
});

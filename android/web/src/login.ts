'use strict';
// One transient sheet, separate from chat, drafts, and the task RPC.
let loginSheet: LoginSheet | null | undefined,loginComplete=false;
function loginAction(action: string,item='',value: string | undefined='') {
  if(loginSheet) Device.providerAction(loginSheet.id,action,item,value);
}
function endLogin() {
  loginAction('cancel');loginSheet=null;
  panel.replaceChildren();
}
function loginPage(title: string,...children: Node[]) {
  modal('provider',title);panel.append(...children);
}
function loginStatus(message: string) {
  const status=el('p','login-status',message);status.setAttribute('role','status');
  status.prepend(icon('workingIcon'));loginPage(loginSheet!.title,status);
}
function startLogin() {
  loginSheet={id:uuid(),title:'Model providers',items:[]};
  loginStatus('Loading sign-in options…');Device.manageProvider(loginSheet!.id);
}
function loginRow(name: string,note: string,action: ()=>unknown,active=false) {
  const item=row('layers',name,note,action,active);
  const badge=el('b','login-icon',name.replace(/^Sign in with /,'').slice(0,1).toUpperCase());
  badge.setAttribute('aria-hidden','true');item.firstChild!.replaceWith(badge);
  if(!active) item.append(icon('right'));
  return item;
}
function loginCatalog(keys=false) {
  const {items,active}=loginSheet!;
  loginPage('Model providers');
  const connected=items.filter(p=>p.connected);
  if(connected.length) {
    panel.append(el('div','caption','Saved connections'));
    for(const p of connected) panel.append(loginRow(p.name,(p.id===active?'Active · ':'')+
      (p.connected==='oauth'?'Account':'API key'),()=>loginAccount(p),p.id===active));
  }
  const tabs=el('div','line levels appearance');
  for(const [label,useKey] of [['Sign in',false],['API key',true]] as const) {
    const tab=button(label,()=>loginCatalog(useKey),keys===useKey?'selected':'');
    tab.setAttribute('aria-pressed',String(keys===useKey));tabs.append(tab);
  }
  panel.append(el('div','caption','Add a connection'),tabs);
  const providers=items.filter(p=>keys?p.apiKey:p.oauth);
  const rank=(p: LoginProvider)=>p.id==='openai'?0:p.id==='openai-codex'?1:2;
  if(!keys) providers.sort((a,b)=>rank(a)-rank(b));
  filterList(panel,providers.map(p=>({value:p,text:`${p.name} ${p.id} ${keys?p.apiKey:p.oauth} ${p.id==='openai-codex'?'ChatGPT':''}`.toLowerCase()})),
    'Find a provider…',p=>{
      const codex=p.id==='openai-codex';
      const title=keys?p.name:codex?'ChatGPT via Codex':p.oauth;
      const note=p.connected?'Replace saved connection':keys?p.apiKey:codex?'Codex models · Browser or device code':p.id==='openai'?'OpenAI models · Browser sign-in':'';
      return loginRow(title!,note!,()=>loginBegin(p,keys?'api_key':'oauth'));
    });
}
function loginAccount(p: LoginProvider) {
  loginPage(p.name,el('p','','Switching providers sends future tasks and relevant chat history to the selected provider. Signing out removes this connection from Sonic only.'));
  if(p.id!==loginSheet!.active) panel.append(button('Use provider',()=>loginBegin(p,'','use'),'primary'));
  panel.append(button('Sign out',()=>loginBegin(p,'','logout'),'secondary danger'),button('Back to providers',()=>loginCatalog()));
}
function loginBegin(p: LoginProvider,method?: string,action='login') {
  const begin=()=>{
    Object.assign(loginSheet!,{selected:p,method,action,title:p.name,host:''});
    loginStatus(action==='login'?'Connecting…':'Updating connection…');loginAction(action,p.id,method);
  };
  if(action!=='login' || !p.connected) return begin();
  loginPage('Reconnect '+p.name+'?',el('p','','A successful sign-in replaces your saved connection for this provider. Other providers are kept.'),
    button('Continue',begin,'primary'),button('Back to providers',()=>loginCatalog()));
}
function loginBrowser() {
  loginStatus('Waiting for browser sign-in…');
  panel.append(el('p','',`Finish signing in${loginSheet!.host?' on '+loginSheet!.host:''} and return here. Sonic will check and save the connection.`),
    button('Open browser',()=>loginAction('visit'),'primary'));
}
function loginPrompt({id,prompt,link}: LoginPrompt) {
  const {type,message,options}=prompt;
  const answer=(value: string)=>{loginStatus('Finishing sign-in…');loginAction('answer',id,value);};
  if(type==='select') {
    loginPage(loginSheet!.title,el('p','',message));
    for(const {label,id} of options!) panel.append(row('right',label,'',()=>answer(id)));
    return;
  }
  const manual=type==='manual_code',secret=type==='secret';
  const input=el('input');input.type=manual || secret?'password':'text';
  input.autocomplete='off';input.autocapitalize='off';input.spellcheck=false;input.maxLength=16384;
  input.placeholder=prompt.placeholder || (manual?'Paste the redirect URL':'');input.setAttribute('aria-label',message);
  const submit=()=>{
    const value=input.value.trim();
    if(!value && (manual || secret)) {input.focus();return;}
    if(value.length>16384) return toast('Value too long.','blocked');
    input.value='';answer(value);
  };
  input.onkeydown=e=>{if(e.key==='Enter') {e.preventDefault();submit();}};
  const fields=[el('p','',message),input,button('Continue',submit,'primary')];
  if(manual && link) {
    loginBrowser();
    const fallback=el('details');fallback.append(el('summary','','Having trouble? Paste the redirect manually'),...fields);panel.append(fallback);
  } else {
    loginPage(loginSheet!.title,...fields);
    if(secret) panel.append(el('p','notice','API usage may be billed separately from your subscription.'));
    if(link) panel.append(button(secret?'Get an API key':'Open browser',()=>loginAction('visit')));
  }
}
function loginError({reason,status}: {reason: string; status?: number}) {
  const {selected,method,action,items}=loginSheet!;
  const detail={
    startup:'The local runtime is unavailable. Close this sheet and reconnect to Sonic.',
    busy:'Wait for all tasks to finish before changing providers.',
    storage:'Android couldn’t save the encrypted connection. Check available storage and unlock your phone before retrying.',
    callback:'Sonic couldn’t verify the browser redirect. Start again and use only the newest browser tab.',
    scope:'ChatGPT didn’t grant access to OpenAI models for this sign-in. Check your plan or try Codex.',
    exchange:`The provider didn’t complete the token exchange${status?` (HTTP ${status})`:''}. Start a fresh sign-in.`,
    response:'The provider returned incomplete or unexpected account details.',
    tls:'Sonic couldn’t verify the provider’s certificate. Check the date and time or try another network.',
    network:'Sonic couldn’t reach the provider. Check your connection and try again.',
    port:'Another login is using port 1455. Close any pending Pi or Codex logins and try again.',
    timeout:'Sign-in expired. Start again with a new browser tab.'
  }[reason] ||  'The provider didn’t complete sign-in. Try again or choose a different method.';
  loginPage(selected?.name || 'Model providers',el('p','error',detail));
  if(action==='login') panel.append(button('Try again',()=>loginBegin(selected!,method),'primary'));
  const codex=items.find(p=>p.id==='openai-codex' && p.oauth);
  if(selected?.id==='openai' && method==='oauth' && codex && reason!=='storage')
    panel.append(button('Try ChatGPT via Codex',()=>loginBegin(codex,'oauth')));
  panel.append(button('Back to providers',startLogin));
}
function loginEvent(data: any) {
  if(sheet!=='provider' || data.flow!==loginSheet?.id) return;
  switch(data.action) {
    case 'catalog':loginSheet!.items=data.providers;loginSheet!.active=data.active;loginCatalog();break;
    case 'prompt':loginPrompt(data);break;
    case 'notify': {
      const event=data.event;
      if(event.type==='auth_url') {loginSheet!.host=event.host;loginBrowser();}
      else if(event.type==='device_code') {
        loginPage(loginSheet!.title,el('p','',`Enter this code on ${event.host} and return to Sonic. Only approve a request you started.`),
          el('div','login-code',event.userCode),button('Open browser',()=>loginAction('visit'),'primary'));
        if(event.copyCodeOnConfirm!==false) panel.append(button('Copy code',()=>{Device.copy(event.userCode);toast('Code copied');}));
      } else loginStatus(event.message || 'Finishing sign-in…');
      break;
    }
    case 'done':loginComplete=true;loginStatus('Opening Sonic…');break;
    case 'error':loginError(data);break;
    case 'recovery':loginPage('Reset saved accounts?',el('p','','If Sonic can’t unlock your accounts, you can remove all saved sign-ins on this phone. Projects won’t be removed.'),
      button('Remove saved accounts',()=>{loginStatus('Resetting…');loginAction('reset');},'secondary danger'),button('Cancel',close));break;
  }
}

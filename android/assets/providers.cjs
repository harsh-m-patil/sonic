// Standalone only. Native dialogs use private process pipes, never WebView RPC.
// Pi owns all provider-specific login, callback, polling and refresh logic.
function providerAccounts(encoded,control) {
  const valid=id=>typeof id==='string' && /^[a-z0-9][a-z0-9-]*$/.test(id) && id!=='google-ai-ultra';
  const usable=c=>c?.type==='api_key' ? typeof c.key==='string' && !!c.key.trim() :
    c?.type==='oauth' && typeof c.access==='string' && !!c.access;
  let active='',entries=new Map();
  try {
    const data=JSON.parse(Buffer.from(encoded,'base64').toString('utf8'));
    // The first alpha stored one encrypted {provider,key}. Migrate at next save.
    if(data.provider) {
      active=data.provider;
      entries=new Map(Object.entries(data.credentials || {[active]:{type:'api_key',key:data.key}}));
      if(!entries.has(active)) throw Error();
      for(const [id,c] of entries) {
        if(!valid(id) || !usable(c)) throw Error();
      }
    } else if(!data || Array.isArray(data) || Object.keys(data).length) throw Error();
  } catch {throw Error('Invalid saved provider credentials.');}

  let pending,flow,closed=false,queue=Promise.resolve();
  const send=data=>process.stdout.write(JSON.stringify(data)+'\n');
  function persist(next,provider) {
    if(closed) throw Error('Provider storage unavailable.');
    return new Promise((resolve,reject)=>{
      const id=randomUUID();
      const timer=setTimeout(()=>pending?.finish(false),15000);
      pending={id,finish(ok){
        clearTimeout(timer);pending=null;
        if(!ok) return reject(Error('Could not save provider credentials.'));
        entries=next;active=provider;resolve();
      }};
      const data=provider?{provider,credentials:Object.fromEntries(next)}:{};
      send({action:'store',id,payload:Buffer.from(JSON.stringify(data)).toString('base64')});
    });
  }
  // A single encrypted snapshot backs all threads, including delegated agents.
  // Serialize the whole read-modify-write, not just writes: refresh tokens rotate.
  function serial(fn,options) {
    const job=queue.then(()=>{options?.signal?.throwIfAborted();return fn();});
    queue=job.catch(()=>{});return job;
  }
  const store={
    async read(id,options) {options?.signal?.throwIfAborted();return entries.get(id);},
    async list() {return [...entries].map(([providerId,c])=>({providerId,type:c.type}));},
    modify(id,fn,options) {
      return serial(async()=>{
        const credential=await fn(entries.get(id));
        if(credential!==undefined) {
          if(!valid(id) || !usable(credential)) throw Error('Invalid provider credential');
          const next=new Map(entries).set(id,credential);
          await persist(next,(flow?.login===id || !active)?id:active);
        }
        return entries.get(id);
      },options);
    },
    delete(id,options) {
      return serial(async()=>{
        const next=new Map(entries);next.delete(id);
        await persist(next,id===active?(next.keys().next().value || ''):active);
      },options);
    }
  };
  function redact(text) {
    if(!text) return text;
    for(const c of entries.values()) for(const secret of [c.key,c.access,c.refresh,...Object.values(c.env || {})]) {
      if(typeof secret==='string' && secret) text=text.replaceAll(secret,'[redacted]');
    }
    return text;
  }
  async function handle(req,current) {
    const {provider,method,action}=req,{signal}=current.abort;
    const emit=event=>{if(current===flow && !signal.aborted) send({...event,flow:req.flow});};
    let models;
    try {
      const {runtime}=await loadEngine();
      models=await runtime.ModelRuntime.create({credentials:store,modelsPath:null,signal});
      signal.throwIfAborted();
      // Pi's Google AI Ultra client is licensed for Pi only. Do not use it here.
      const providers=models.getProviders().filter(p=>valid(p.id) && models.getModels(p.id).length);
      if(action==='catalog') {
        emit({action:'catalog',active,providers:providers.map(p=>({id:p.id,name:p.name,
          oauth:p.auth.oauth?.login ? p.auth.oauth.loginLabel || p.auth.oauth.name : undefined,
          apiKey:p.auth.apiKey?.login ? p.auth.apiKey.name : undefined,connected:entries.get(p.id)?.type}))});
        return;
      }
      const p=providers.find(p=>p.id===provider);
      if(!p) throw Error();
      if(action==='use' && entries.has(provider)) await serial(()=>persist(entries,provider),{signal});
      else if(action==='logout' && entries.has(provider)) await models.logout(provider,{signal});
      else if(action==='login' && (method==='oauth' || method==='api_key')) {
        current.login=provider;
        await models.login(provider,method,{
          signal,
          notify(event) {emit({action:'notify',event});},
          prompt({signal:step,...prompt}) {
            // No AWS profile or gcloud credential chain in the app sandbox.
            if(prompt.type==='select' && method==='api_key') {
              const preferred=provider==='amazon-bedrock'?'bearer-token':provider==='google-vertex'?'api-key':null;
              if(preferred && prompt.options.some(o=>o.id===preferred)) return Promise.resolve(preferred);
            }
            return new Promise((resolve,reject)=>{
              const id=randomUUID(),cancel=()=>finish();
              function finish(value) {
                signal.removeEventListener('abort',cancel);step?.removeEventListener('abort',cancel);
                current.question=null;
                if(value===undefined) reject(Error('Prompt cancelled'));else resolve(value);
              }
              if(signal.aborted || step?.aborted) return cancel();
              current.question={id,finish};
              signal.addEventListener('abort',cancel,{once:true});step?.addEventListener('abort',cancel,{once:true});
              emit({action:'prompt',id,prompt});
            });
          }
        },{agentName:'sonic-alpha',getDeviceId:()=>req.deviceId});
      } else throw Error();
      emit({action:'done'});
    } catch {
      // OAuth errors can include token responses or pasted redirect URLs.
      emit({action:'error'});
    } finally {
      if(flow===current) flow=null;
      await models?.dispose();
    }
  }
  function cancel() {flow?.abort.abort();flow=null;}
  async function listen() {
    for await(const line of control) {
      const req=JSON.parse(line);
      if(req.action==='saved') {
        if(pending && pending.id===req.id) pending.finish(req.ok===true);
      } else if(req.action==='answer') {
        if(flow && flow.id===req.flow && flow.question?.id===req.id && typeof req.value==='string') flow.question.finish(req.value);
      } else if(req.action==='cancel') {
        if(flow?.id===req.flow) cancel();
      } else if(['catalog','login','logout','use'].includes(req.action)) {
        cancel();flow={id:req.flow,abort:new AbortController()};
        handle(req,flow).catch(()=>{});
      }
    }
  }
  listen().catch(cancel);
  return {store,redact,get provider(){return active;},close(){closed=true;cancel();pending?.finish(false);process.stdin.destroy();}};
}

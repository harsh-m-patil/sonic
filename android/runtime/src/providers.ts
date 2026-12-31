// Standalone only. Credential snapshots stay on the private process pipes.
// Pi owns login, callback, polling and refresh. Report only fixed categories:
// Pi errors can contain a whole token response or a pasted redirect URL.
import {loadEngine} from './durable.ts';
import {randomUUID} from './runtime-prelude.ts';
import {attempt, attemptSync, decodeJson, fail, objectWith, type SonicError, streamOf} from './sonic-path.ts';

function loginFailure(error: ProviderErrorLike | undefined, stage: string): ProviderFailure {
  for(let i=0;error && i<6;i++,error=error.cause) {
    const message=String(error.message || ''),code=String(error.code || '');
    if(/^Could not save provider credentials|^Credential store (modify|delete) failed/.test(message)) return {reason:'storage'};
    if(code==='EADDRINUSE' || /^Port 1455 is in use/.test(message)) return {reason:'port'};
    if(/CERT|TLS|SSL|UNABLE_TO_VERIFY/.test(code)) return {reason:'tls'};
    if(/^(ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONN|ETIMEDOUT|EACCES|UND_ERR_)/.test(code)) return {reason:'network'};
    if(/^(OpenAI OAuth grant did not include|OpenAI OAuth token response has invalid scope)/.test(message)) return {reason:'scope'};
    const http=/^OpenAI (?:OAuth token request|Codex token exchange) failed \(([45]\d\d)\)/.exec(message);
    if(http) return {reason:'exchange',status:Number(http[1])};
    if(/^(OpenAI OAuth token response|Failed to extract accountId|OpenAI Codex token exchange response)/.test(message)) return {reason:'response'};
    if(/state mismatch|callback URL|authorization code|Missing OAuth state/i.test(message)) return {reason:'callback'};
    if(message==='fetch failed') stage='network';
  }
  return {reason:stage};
}
export function providerAccounts(encoded: string, control: AsyncIterable<string>) {
  const valid=(id: string)=>typeof id==='string' && /^[a-z0-9][a-z0-9-]*$/.test(id) && id!=='google-ai-ultra';
  const usable=(c: ProviderCredential | undefined)=>c?.type==='api_key' ? typeof c.key==='string' && !!c.key.trim() :
    c?.type==='oauth' && typeof c.access==='string' && !!c.access;
  let active='',entries=new Map<string, ProviderCredential>();
  try {
    const data: ProviderSnapshot = JSON.parse(Buffer.from(encoded,'base64').toString('utf8'));
    // Legacy builds stored one encrypted {provider,key}. Migrate at next save.
    if(data.provider) {
      active=data.provider;
      entries=new Map(Object.entries(data.credentials || {[active]:{type:'api_key',key:data.key}}));
      if(!entries.has(active)) throw Error();
      for(const [id,c] of entries) {
        if(!valid(id) || !usable(c)) throw Error();
      }
    } else if(!data || Array.isArray(data) || Object.keys(data).length) throw Error();
  } catch {throw Error('Invalid saved provider credentials.');}

  let pending: ProviderPending | null | undefined, flow: ProviderFlow | null | undefined, closed=false;
  const send=(data: object)=>process.stdout.write(JSON.stringify(data)+'\n');
  // Hands the whole snapshot to the app, which answers once it is saved.
  const persist=(next: Map<string, ProviderCredential>, provider: string)=>Effect.suspend(()=>{
    if(closed) return fail('Provider storage unavailable.');
    const unsaved=()=>fail('Could not save provider credentials.');
    return Effect.callback<void, SonicError>(resume=>{
      const id=randomUUID();
      pending={id,finish(ok: boolean){
        pending=null;
        if(!ok) return resume(unsaved());
        entries=next;active=provider;resume(Effect.void);
      }};
      const data=provider?{provider,credentials:Object.fromEntries(next)}:{};
      send({action:'store',id,payload:Buffer.from(JSON.stringify(data)).toString('base64')});
    }).pipe(Effect.timeoutOrElse({duration:'15 seconds',orElse:()=>{pending=null;return unsaved();}}));
  });
  // A single encrypted snapshot backs all threads, including delegated agents.
  // Serialize the whole read-modify-write, not just writes: refresh tokens rotate.
  const writing=Semaphore.makeUnsafe(1);
  const serial=<T>(work: Effect.Effect<T, Error>, options?: {signal?: AbortSignal})=>
    attemptSync(()=>options?.signal?.throwIfAborted()).pipe(Effect.andThen(work),writing.withPermits(1));
  const store={
    async read(id: string,options?: {signal?: AbortSignal}) {options?.signal?.throwIfAborted();return entries.get(id);},
    async list() {return [...entries].map(([providerId,c])=>({providerId,type:c.type}));},
    modify(id: string, fn: (credential: ProviderCredential | undefined) => ProviderCredential | undefined | Promise<ProviderCredential | undefined>, options?: {signal?: AbortSignal}) {
      return Effect.runPromise(serial(Effect.gen(function*() {
        const credential=yield* attempt(async()=>fn(entries.get(id)));
        if(credential!==undefined) {
          if(!valid(id) || !usable(credential)) return yield* fail('Invalid provider credential');
          const next=new Map(entries).set(id,credential);
          yield* persist(next,(flow?.login===id || !active)?id:active);
        }
        return entries.get(id);
      }),options));
    },
    delete(id: string, options?: {signal?: AbortSignal}) {
      return Effect.runPromise(serial(Effect.suspend(()=>{
        const next=new Map(entries);next.delete(id);
        return persist(next,id===active?(next.keys().next().value || ''):active);
      }),options));
    }
  };
  function redact(text: string | undefined) {
    if(!text) return text;
    for(const c of entries.values()) for(const secret of [c.key,c.access,c.refresh,...Object.values(c.env || {})]) {
      if(typeof secret==='string' && secret) text=text.replaceAll(secret,'[redacted]');
    }
    return text;
  }
  // A question from Pi's sign-in, answered by the app.
  const ask=(current: ProviderFlow, question: Record<string, unknown>, signals: (AbortSignal | undefined)[], emit: (event: {action: string; [field: string]: unknown})=>void)=>
    Effect.callback<string, SonicError>(resume=>{
      const id=randomUUID(),cancel=()=>finish();
      function finish(value?: string) {
        for(const signal of signals) signal?.removeEventListener('abort',cancel);
        current.question=null;
        resume(value===undefined ? fail('Prompt cancelled') : Effect.succeed(value));
      }
      if(signals.some(signal=>signal?.aborted)) return cancel();
      current.question={id,finish};
      for(const signal of signals) signal?.addEventListener('abort',cancel,{once:true});
      emit({action:'prompt',id,prompt:question});
    });
  const handle=(req: ProviderRequest, current: ProviderFlow)=>Effect.suspend(()=>{
    const {provider,method,action}=req as ProviderRequest & {provider: string; method: string},{signal}=current.abort;
    const emit=(event: {action: string; [field: string]: unknown})=>{if(current===flow && !signal.aborted) send({...event,flow:req.flow});};
    let models: ProviderModelRuntime | undefined, runtime: ProviderEngine | undefined, stage='startup';
    return Effect.gen(function*() {
      ({runtime}=yield* attempt(()=>loadEngine()));
      models=yield* attempt(()=>runtime!.ModelRuntime.create({credentials:store,modelsPath:null,signal}));
      yield* attemptSync(()=>signal.throwIfAborted());
      // Pi's Google AI Ultra client is licensed for Pi only. Do not use it here.
      const providers=models.getProviders().filter(p=>valid(p.id) && models!.getModels(p.id).length);
      if(action==='catalog') {
        emit({action:'catalog',active,providers:providers.map(p=>({id:p.id,name:p.name,
          oauth:p.auth.oauth?.login ? p.auth.oauth.loginLabel || p.auth.oauth.name : undefined,
          apiKey:p.auth.apiKey?.login ? p.auth.apiKey.name : undefined,connected:entries.get(p.id)?.type}))});
        return;
      }
      const p=providers.find(p=>p.id===provider);
      if(!p) return yield* fail('Unknown provider');
      if(action==='use' && entries.has(provider)) yield* serial(Effect.suspend(()=>persist(entries,provider)),{signal});
      else if(action==='logout' && entries.has(provider)) yield* attempt(()=>models!.logout(provider,{signal}));
      else if(action==='login' && (method==='oauth' || method==='api_key')) {
        current.login=provider;stage='login';
        yield* attempt(()=>models!.login(provider,method,{
          signal,
          notify(event) {
            if(event.type==='auth_url') stage='callback';
            if(event.type==='progress' && stage==='callback') stage='exchange';
            emit({action:'notify',event});
          },
          prompt({signal:step,...prompt}) {
            // No AWS profile or gcloud credential chain in the app sandbox.
            if(prompt.type==='select' && method==='api_key') {
              const preferred=provider==='amazon-bedrock'?'bearer-token':provider==='google-vertex'?'api-key':null;
              if(preferred && prompt.options!.some(o=>o.id===preferred)) return Promise.resolve(preferred);
            }
            return Effect.runPromise(ask(current,prompt,[signal,step],emit));
          }
        },{agentName:'Sonic',getDeviceId:()=>req.deviceId}));
      } else return yield* fail('Unknown request');
      emit({action:'done'});
    }).pipe(
      Effect.catchCause(cause=>Effect.sync(()=>{
        const error=Cause.squash(cause) as ProviderErrorLike & {providerId?: string; operation?: string};
        // Pi may fail to rebuild the throwaway model catalog *after* committing.
        // The next bridge builds it afresh. Never prompt for a second grant here.
        if(runtime?.CredentialSynchronizationError && error instanceof runtime.CredentialSynchronizationError &&
            error.providerId===provider && error.operation===action) emit({action:'done'});
        else emit({action:'error',...loginFailure(error,stage)});
      })),
      Effect.ensuring(attempt(async()=>{
        if(flow===current) flow=null;
        await models?.dispose();
      }).pipe(Effect.ignore)),
    );
  });
  function cancel() {flow?.abort.abort();flow=null;}
  const receive=(line: string)=>decodeJson(objectWith({action:Schema.String}))(line).pipe(Effect.flatMap(decoded=>Effect.gen(function*() {
    const req=decoded as unknown as ProviderControl;
    if(req.action==='saved') {
      if(pending && pending.id===req.id) pending.finish(req.ok===true);
    } else if(req.action==='answer') {
      if(flow && flow.id===req.flow && flow.question?.id===req.id && typeof req.value==='string') flow.question!.finish(req.value);
    } else if(req.action==='cancel') {
      if(flow?.id===req.flow) cancel();
    } else if(['catalog','login','logout','use'].includes(req.action)) {
      cancel();flow={id:req.flow,abort:new AbortController()};
      yield* Effect.forkDetach(handle(req,flow),{startImmediately:true});
    }
  })));
  const listen=Effect.suspend(()=>streamOf(control).pipe(Stream.runForEach(receive)));
  Effect.runFork(listen.pipe(Effect.catch(()=>Effect.sync(cancel))));
  return {store,redact,get provider(){return active;},close(){closed=true;cancel();pending?.finish(false);process.stdin.destroy();}};
}

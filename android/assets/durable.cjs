// Appended to bridge.cjs. Resolve pinned modules only from Sonic's Termux install,
// never from a repository's node_modules. Pi's model runtime owns login/refresh.
async function loadEngine() {
  const base=path.join(process.env.SONIC_RUNTIME || path.join(home,'.pi','sonic'),'node_modules','@earendil-works');
  const load=file=>import(require('node:url').pathToFileURL(path.join(base,file+'.js')).href);
  const core=file=>load('pi-coding-agent/dist/core/'+file);
  try {
    const [durable,context,schema,storage,environment,coding,ai,runtime,resolver,...search]=await Promise.all([
      load('pi-durable/dist/index'),load('chord/dist/context/index'),load('pi-schema/dist/index'),
      load('pi-durable/dist/storage/sqlite/node'),load('pi-durable/dist/env/node'),load('pi-durable/dist/tools/index'),
      load('pi-ai/dist/models'),core('model-runtime'),core('model-resolver'),...['ls','find','grep'].map(name=>core('tools/'+name))
    ]);
    return {durable,ctx:context.BACKGROUND_CONTEXT,schema,storage,environment,coding,ai,runtime,resolver,search,core};
  } catch(err) {throw Error('Install Pi Durable with Copy setup in Termux, then reconnect. '+err.message);}
}

// An old Pi session is a tree. Import the selected context, never replay its
// user inputs as requests. Write all entries in one transaction or none.
async function importLegacy(dir,session,root,engine) {
  const file=fs.readdirSync(dir).find(name=>name.endsWith('_'+session+'.jsonl'));
  if(!file) return;
  const {ctx,core}=engine;
  const {SessionManager}=await core('session-manager');
  const old=SessionManager.open(path.join(dir,file)).buildSessionContext();
  await root.commit(async tx=>{
    for(const m of old.messages) {
      let entry=m;
      if(m.role==='compactionSummary' || m.role==='branchSummary') entry={role:'user',content:'Previous context: '+m.summary,timestamp:m.timestamp};
      if(['user','assistant','toolResult'].includes(entry.role)) await tx.appendEntry(root.id,{kind:'sonic.legacy',model:[entry]});
    }
  },ctx);
}

async function openDurable(dir,{cwd,session},emit) {
  const engine=await loadEngine();
  const {durable,ctx,schema,storage,environment,coding,ai,runtime,resolver,search}=engine;
  const {Harness,createRegistry,defineExtension,defineTool,defineSignal,hook,ToolTask,GenerationTask}=durable;
  const models=await runtime.ModelRuntime.create();
  const settingsFile=path.join(home,'.pi','agent','settings.json');
  const settings=fs.existsSync(settingsFile)?JSON.parse(fs.readFileSync(settingsFile,'utf8')):{};
  const initial=await resolver.findInitialModel({modelRuntime:models,scopedModels:[],defaultProvider:settings.defaultProvider,
    defaultModelId:settings.defaultModel,defaultThinkingLevel:settings.defaultThinkingLevel,modelThinkingLevels:settings.modelThinkingLevels});
  const ref=m=>({provider:m.provider,modelId:m.id});
  const agent={cwd,instructions:'You are Sonic, a coding assistant in Termux on Android. Work in '+cwd+'. Inspect files before editing. Ask before destructive changes. Never retry a denied command.'};
  if(initial.model) Object.assign(agent,{model:ref(initial.model),thinkingLevel:ai.clampThinkingLevel(initial.model,initial.thinkingLevel)});
  const registry=createRegistry();
  registry.install(coding.createCodingTools());
  const tools=[search[0].createLsTool(cwd),search[1].createFindTool(cwd),search[2].createGrepTool(cwd)].map(t=>defineTool({
    name:t.name,description:t.description,parameters:t.parameters,
    async execute(args,api,context) {
      const response=await t.execute(String(api.taskId),args,context.abortSignal);
      return {output:response.content};
    }
  }));
  // Each signal belongs to one tool task. Park before execution; only the
  // explicit decision persists. A task-wide grant never survives a restart.
  const Approval=defineSignal({name:'sonic.approval',version:1,schema:schema.obj({allow:schema.bool()})});
  let granted=false,pending,shown,stopping=false;
  registry.install(defineExtension({name:'sonic',tools,hooks:[
    hook(GenerationTask,{onRunEnd(){granted=false;}}),
    hook(ToolTask,{async beforeTool(call,api,context) {
      if(call.name!=='bash') return;
      const decision=await api.readSignal(Approval,'decision',context);
      if(decision) return decision.value?.allow ? undefined : {block:'Command not approved. Do not retry it.'};
      if(granted) return;
      pending={task:api.taskId,id:session+':'+api.taskId,body:call.arguments.command};
      return {sleep:{signals:[Approval.key('decision')]}};
    }})
  ]}));
  const env=new environment.NodeExecutionEnv({cwd,shellPath:path.join(bin,'bash')});
  // Durable requires a single writer. SQLite releases this separate ownership
  // lock on process death, including SIGKILL, without stale PID files.
  const file=path.join(dir,session+'.sqlite');
  const lock=new (require('node:sqlite').DatabaseSync)(file+'.lock');
  let harness,watch,closing=false;
  async function close() {
    closing=true;
    try {await watch?.stop();await harness?.close(ctx);}
    finally {lock.close();}
  }
  try {
    lock.exec('PRAGMA busy_timeout=3000; BEGIN EXCLUSIVE');
    harness=await Harness.open(await storage.openNodeSqliteStorage(file),{
      models:models.models,registry,env:()=>env,settings:{toolExecution:'sequential'}
    },ctx);
    const root=await harness.root(ctx,{agent});
    const saved=await root.agent(ctx);
    let current=saved.model && models.getModel(saved.model.provider,saved.model.modelId),level=saved.thinkingLevel;
    const state=()=>emit({kind:'state',model:model(current),level});
    const levels=()=>current?ai.getSupportedThinkingLevels(current):[];
    if(! (await root.entries({},1,undefined,ctx)).items.length) await importLegacy(dir,session,root,engine);
    watch=await root.watch(ctx,{min:150,max:300});
    let view=watch.value,partial='',busy=false,activity='';
    function update(next,replay=false) {
      const live=next.docs['pi.live'] || {};
      const last=view.entries.at(-1)?.id;
      const start=replay?0:next.entries.findIndex(e=>e.id===last)+1;
      const messages=next.entries.slice(start).flatMap(entry=>entry.model || []);
      view=next;
      if(replay) {
        state();
        const usage=Object.values(view.docs['pi.usage']?.models || {});
        const total=usage.reduce((sum,u)=>sum+tokens({role:'assistant',usage:u}),0);
        const legacy=view.entries.filter(e=>e.kind==='sonic.legacy').flatMap(e=>e.model).reduce((sum,m)=>sum+tokens(m),0);
        emit({kind:'history',partial:!!view.before || messages.length>150,tokens:total+legacy});
        partial='';shown=null;activity='';
      }
      const rows=messages.slice(-150).flatMap(m=>message(m,replay));
      let budget=6*maxImageChars;
      for(const row of rows.slice().reverse()) if(row.images) {
        for(const image of row.images) budget-=image.data.length;
        if(budget<0) delete row.images;
      }
      for(const row of rows) {if(row.kind==='answer') partial='';emit(row);}
      const generation=live.generation;
      const body=text(generation?.message?.content);
      if(body.length>partial.length) emit({kind:'delta',body:body.slice(partial.length)});
      partial=body;
      const wasBusy=busy;busy=!!live.run;
      if(live.runFailure && live.runFailure.reason!=='aborted' && (replay || wasBusy && !busy) && !rows.some(r=>r.error)) {
        emit({kind:'answer',body:'',history:replay,error:live.runFailure.detail || live.runFailure.reason});
      }
      if(replay) emit({kind:'ready',busy});
      if(!busy) {
        pending=null;shown=null;activity='';
        if(!replay && wasBusy) emit({kind:'idle',aborted:stopping || live.runFailure?.reason==='aborted'});
        stopping=false;
        return;
      }
      // Only the current block indicates thinking, not the whole run or the
      // model's configured reasoning level. Never forward its contents.
      const block=generation?.message?.content?.at(-1)?.type;
      const thinking=!live.compactions?.length && !generation?.retry && block==='thinking';
      const status=live.compactions?.length?'Compacting context…':generation?.retry?'Retrying: '+generation.retry.error:
        thinking?'Thinking…':block==='toolCall'?'Preparing a tool…':generation?(body?'Writing a reply…':'Waiting for the model…'):'';
      if(status && activity!==status) emit({kind:'activity',body:status,thinking});
      else if(!status && activity==='Thinking…' && !rows.length) emit({kind:'activity',body:'Working…',thinking:false});
      activity=status;
      if(pending && shown!==pending.id && live.tools?.some(t=>t.taskId===pending.task && t.status==='sleeping')) {
        shown=pending.id;emit({kind:'approval',id:pending.id,body:pending.body});
      }
    }
    watch.start(async call=>{if(call.kind==='value') update(call.value);});
    watch.closed.then(end=>{if(!closing) emit({kind:'closed',error:end.error?.message || 'Pi Durable stopped. Reopen the thread.'});});
    async function command(req) {
      switch(req.type) {
        case 'get_state':return state();
        case 'get_available_models':return emit({kind:'models',models:(await models.getAvailable()).map(model)});
        case 'get_available_thinking_levels':return emit({kind:'levels',levels:levels()});
        case 'set_model': {
          const m=models.getModel(req.provider,req.modelId);
          if(!m) throw Error('Unknown model');
          const thinkingLevel=ai.clampThinkingLevel(m,level);
          await root.configure({model:ref(m),thinkingLevel},ctx);
          current=m;level=thinkingLevel;return emit({kind:'changed'});
        }
        case 'set_thinking_level':
          if(!levels().includes(req.level)) throw Error('Unsupported reasoning level');
          await root.configure({thinkingLevel:req.level},ctx);level=req.level;return emit({kind:'changed'});
        case 'decision': {
          if(!pending || pending.id!==req.request || shown!==req.request) throw Error('This approval is no longer pending.');
          const question=pending;
          const allow=req.value==='Allow once' || req.value==='Allow for task';
          granted=req.value==='Allow for task';
          try {
            if(await harness.signal(question.task,Approval,'decision',{allow},ctx)!=='delivered') throw Error('Approval expired.');
          } catch(err) {granted=false;throw err;}
          if(pending===question) pending=null;
          return;
        }
        case 'abort':stopping=true;granted=false;await root.abort(ctx);return;
        case 'prompt':case 'steer': {
          if(!current) throw Error('No model available. Run /login in Pi and reopen the thread.');
          const steering=req.type==='steer';
          const content=req.images?.length?[...(req.message?[{type:'text',text:req.message}]:[]),...req.images]:req.message;
          await root.submit({type:'input',content,...(steering?{whenBusy:'steer',whenIdle:'reject'}:{whenBusy:'reject'})},ctx);
          if(steering) emit({kind:'steered',id:req.id,queued:true});
        }
      }
    }
    return {close,command,replay:()=>update(view,true)};
  } catch(err) {await close();throw err;}
}

// Appended to bridge.cjs. Resolve pinned modules only from Sonic's runtime,
// never from a repository's node_modules.
async function loadEngine(): Promise<DurableEngine> {
  if(embedded && !process.env.SONIC_RUNTIME) throw Error('Sonic runtime not found.');
  const base=path.join(sonicRuntimeRoot(),'node_modules','@earendil-works');
  const load=(file: string): Promise<unknown> => import((require('node:url') as typeof import('node:url')).pathToFileURL(path.join(base,file+'.js')).href);
  const core=(file: string) => load('pi-coding-agent/dist/core/'+file);
  try {
    const [durable,context,schema,storage,environment,coding,ai,runtime,resolver,estimate,...search]=await Promise.all([
      load('pi-durable/dist/index'),load('chord/dist/context/index'),load('pi-schema/dist/index'),
      load('pi-durable/dist/storage/sqlite/node'),load('pi-durable/dist/env/node'),load('pi-durable/dist/tools/index'),
      load('pi-ai/dist/models'),core('model-runtime'),core('model-resolver'),load('pi-ai/dist/utils/estimate'),...['ls','find','grep'].map(name=>core('tools/'+name))
    ]) as [DurableEngine['durable'],{BACKGROUND_CONTEXT: DurableEngine['ctx']},DurableEngine['schema'],DurableEngine['storage'],DurableEngine['environment'],
      DurableEngine['coding'],DurableEngine['ai'],DurableEngine['runtime'],DurableEngine['resolver'],DurableEngine['estimate'],...DurableEngine['search']];
    return {durable,ctx:context.BACKGROUND_CONTEXT,schema,storage,environment,coding,ai,runtime,resolver,estimate,search,core} as DurableEngine;
  } catch(err) {
    throw Error((embedded?'Could not load the bundled Sonic runtime. ':'Install Pi Durable with Copy setup in Termux, then reconnect. ')+(err as SonicErrorLike).message);
  }
}

// An old Pi session is a tree. Import the selected context, never replay its
// user inputs as requests. Write all entries in one transaction or none.
async function importLegacy(dir: string, session: string, root: DurableRoot, engine: DurableEngine): Promise<void> {
  const file=fs.readdirSync(dir).find(name=>name.endsWith('_'+session+'.jsonl'));
  if(!file) return;
  const {ctx,core}=engine;
  const {SessionManager}=await core('session-manager');
  const old=SessionManager.open(path.join(dir,file)).buildSessionContext();
  await root.commit(async tx=>{
    for(const m of old.messages) {
      let entry: DurableMessage=m;
      if(m.role==='compactionSummary' || m.role==='branchSummary') entry={role:'user',content:'Previous context: '+m.summary,timestamp:m.timestamp};
      if(['user','assistant','toolResult'].includes(entry.role)) await tx.appendEntry(root.id,{kind:'sonic.legacy',model:[entry]});
    }
  },ctx);
}

// Watch windows are bounded, but the transcript is not. Read a stable ID range
// in pages on replay or when a live window no longer overlaps the previous one.
async function transcriptEntries(root: DurableRoot, previous: DurableView, next: DurableView, replay: boolean, ctx: DurableCtx): Promise<DurableEntry[]> {
  const last=previous.entries.at(-1)?.id ?? previous.before;
  const end=next.entries.at(-1)?.id ?? next.before;
  if(end===undefined || !replay && last!==undefined && end<=last) return [];
  const overlap=last===undefined?-1:next.entries.findIndex(e=>e.id===last);
  if(!replay && (overlap>=0 || last===undefined && next.before===undefined))
    return next.entries.slice(overlap+1);
  const query: DurableEntriesQuery={order:'ascending',maxEntryId:end};
  if(!replay && last!==undefined) query.minEntryId=last+1;
  const entries: DurableEntry[]=[];
  let cursor: number | undefined;
  do {
    const page=await root.entries(query,150,cursor,ctx);
    for(const entry of page.items) entries.push(entry);
    cursor=page.next;
  } while(cursor!==undefined);
  return entries;
}

interface DurablePreparedModels { models: DurableModels; initial: DurableInitial; available?: DurableModelInfo[] }
async function prepareModels({runtime,resolver}: Pick<DurableEngine,'runtime'|'resolver'>, login: DurableLogin | undefined): Promise<DurablePreparedModels> {
  if(embedded) {
    // No auth.json, models.json, catalog cache or user-selected API endpoints.
    const models=await runtime.ModelRuntime.create({credentials:login!.store,modelsPath:null});
    if(!login!.provider) return {models,initial:{},available:[]};
    const available=await models.getAvailable(login!.provider);
    const preferred=resolver.findProviderDefault(models,login!.provider,available) || available[0];
    const initial=preferred ? await resolver.findInitialModel({modelRuntime:models,scopedModels:[{model:preferred}]}) : {};
    return {models,initial,available};
  }
  const models=await runtime.ModelRuntime.create();
  const settingsFile=path.join(home!,'.pi','agent','settings.json');
  const settings=(fs.existsSync(settingsFile)?JSON.parse(fs.readFileSync(settingsFile,'utf8')) as object:{}) as DurableSettings;
  const initial=await resolver.findInitialModel({modelRuntime:models,scopedModels:[],defaultProvider:settings.defaultProvider,
    defaultModelId:settings.defaultModel,defaultThinkingLevel:settings.defaultThinkingLevel,modelThinkingLevels:settings.modelThinkingLevels});
  return {models,initial};
}

async function listedModels(models: DurableModels, login: DurableLogin | undefined): Promise<ModelInfo[]> {
  if(embedded) {
    if(!login?.provider) return [];
    return (await models.getAvailable(login.provider)).map(model) as ModelInfo[];
  }
  const settingsFile=path.join(home!,'.pi','agent','settings.json');
  let provider: string | undefined;
  if(fs.existsSync(settingsFile)) {
    try {provider=(JSON.parse(fs.readFileSync(settingsFile,'utf8')) as DurableSettings).defaultProvider;} catch {}
  }
  if(provider) {
    try {
      const list=await models.getAvailable(provider);
      if(list.length) return list.map(model) as ModelInfo[];
    } catch {}
  }
  const out: ModelInfo[]=[],seen=new Set<string>();
  for(const p of models.getProviders()) {
    let list: DurableModelInfo[];
    try {list=await models.getAvailable(p.id);} catch {continue;}
    for(const m of list) {
      const key=m.provider+':'+m.id;
      if(seen.has(key)) continue;
      seen.add(key);out.push(model(m) as ModelInfo);
    }
  }
  return out;
}

async function listPiModels(login: DurableLogin | undefined): Promise<ModelInfo[]> {
  const {models}=await prepareModels(await loadEngine(),login);
  try {return await listedModels(models,login);}
  finally {await models.dispose();}
}

async function openDurable(dir: string, thread: SonicThread, emit: Emit, launch: BridgeLaunch, seed: HarnessSeed | undefined, deps: SubagentDeps) {
  const {cwd,session}=thread;
  const {login}=deps as DurableDeps;
  const engine=await loadEngine();
  const {durable,ctx,schema,storage,environment,coding,ai,estimate,search}=engine;
  const {Harness,createRegistry,defineExtension,defineTool,defineSignal,hook,ToolTask,GenerationTask}=durable;
  const {models,initial,available}=await prepareModels(engine,login);
  const ref=(m: DurableModelInfo) => ({provider:m.provider,modelId:m.id});
  const platform=embedded?'in Sonic’s private Android workspace':'in Termux on Android';
  const agent: DurableAgentConfig={cwd,instructions:`You are Sonic, a coding assistant ${platform}. Work in ${cwd}. Inspect files before editing. Ask before destructive changes. Never retry a denied command.`};
  if(initial.model) Object.assign(agent,{model:ref(initial.model),thinkingLevel:ai.clampThinkingLevel(initial.model,initial.thinkingLevel)});
  if(seed) {
    const {model:chosen,level:wanted}=seed.info,m=chosen && models.getModel(chosen.provider,chosen.id);
    if(m) Object.assign(agent,{model:ref(m),thinkingLevel:ai.clampThinkingLevel(m,wanted || initial.thinkingLevel || 'off')});
    agent.instructions+=SUBAGENT_ROLE;
  }
  agent.instructions+=RENDER_NOTE;
  const Lineage: DurableDoc<BridgeLineage>=durable.defineDoc<BridgeLineage>({scope:'session',kind:'sonic.lineage',version:1,
    initial:()=>({children:[]}),checkpointWhen:()=>true});
  let lineage: BridgeLineage | undefined;
  const registry=createRegistry();
  registry.install(coding.createCodingTools());
  const tools=[search[0].createLsTool(cwd),search[1].createFindTool(cwd),search[2].createGrepTool(cwd)].map(t=>defineTool({
    name:t.name,description:t.description,parameters:t.parameters,
    async execute(args,api,context) {
      const response=await t.execute(String(api.taskId),args,context.abortSignal);
      return {output:response.content};
    }
  }));
  // A tool replay reuses the same child IDs, and each child's first input
  // has a durable requestId. Neither side of a restart duplicates work.
  async function delegate(tasks: SubagentTask[], selection: ReturnType<HarnessRuntime['selection']>, api?: DurableToolApi, context?: DurableCtx) {
    const plan=()=>planSubagents(tasks,{session,cwd,lineage,harness:'pi',selection,mode:thread.mode},deps);
    const children: SubagentChild[]=api ? await api.memo('subagents',context) || await api.memo('subagents',await plan(),context) : await plan();
    await harness.commit(async tx=>{
      const doc=await tx.doc(Lineage);
      for(const child of children) if(!doc.children.some(c=>c.session===child.session)) doc.children.push(child);
    },context || ctx);
    lineage=await harness.snapshot(Lineage,ctx);
    return subagentReports(children,await Promise.allSettled(children.map((child,i)=>
      launch(child,tasks[i].task as string,api && {signal:context!.abortSignal}))));
  }
  const delegation=subagentTools().map(({name,description,inputSchema})=>defineTool<DurableDelegationArgs>({
    name,replay:'safe',description,parameters:schema.unsafe(inputSchema),
    async execute(args,api,context) {
      const {model:own,thinkingLevel}=await api.agent(context);
      const {isError,text}: {isError?: boolean; text: string}=name==='subagent_models' ? await describeModels(args,deps) :
        await delegate(args.tasks,{model:own && model(models.getModel(own.provider,own.modelId)),level:thinkingLevel},api,context);
      return {isError:!!isError,output:[{type:'text',text}]};
    }
  }));
  tools.push(...delegation);
  tools.push(...renderTools(cwd).map(({name,description,inputSchema,call})=>defineTool<Record<string, unknown>>({
    name,replay:'safe',description,parameters:schema.unsafe(inputSchema),
    async execute(args,_api,context) {
      const {isError,content}=await call(args,context.abortSignal);
      return {isError,output:content};
    }
  })));
  if(seed?.info.depth!>=2) agent.tools={remove:delegation};
  // Each signal belongs to one tool task. Park before execution; only the
  // explicit decision persists. A task-wide grant never survives a restart.
  const Approval=defineSignal({name:'sonic.approval',version:1,schema:schema.obj({allow:schema.bool()})});
  const granted=new Set<string>(); // Kinds of work.
  const kinds: Record<string, string | undefined>={bash:'commands',edit:'edits',write:'edits'};
  let pending: DurableApproval | null | undefined, shown: string | null | undefined, stopping=false;
  registry.install(defineExtension({name:'sonic',tools,hooks:[
    hook(GenerationTask,{
      onRunEnd(){granted.clear();},
      afterResponse(message) {
        // Provider errors can echo a rejected key. Redact before Durable stores it.
        if(login && message.errorMessage) message.errorMessage=login.redact(message.errorMessage);
      }
    }),
    hook(ToolTask,{async beforeTool(call,api,context) {
      const kind=kinds[call.name],args=call.arguments;
      if(!kind) return;
      const decision=await api.readSignal(Approval,'decision',context);
      if(decision) return decision.value?.allow ? undefined : {block:deniedNote(kind)};
      if(granted.has(kind) || !mustAsk(thread.mode,kind)) return;
      pending={task:api.taskId,id:session+':'+api.taskId,kind,card:kind==='commands'?{body:args.command}:
        editReview(cwd,args.path,Array.isArray(args.edits)?args.edits.map(e=>[e?.oldText,e?.newText]):[[args.oldText,args.newText ?? args.content ?? args.edits]])};
      return {sleep:{signals:[Approval.key('decision')]}};
    }})
  ]}));
  const env=new environment.NodeExecutionEnv({cwd,shellPath:path.join(bin,'bash')});
  // Durable requires a single writer. SQLite releases this separate ownership
  // lock on process death, including SIGKILL, without stale PID files.
  const file=path.join(dir,session+'.sqlite');
  const lock: SqliteDatabaseLike = new ((require('node:sqlite') as typeof import('node:sqlite')).DatabaseSync)(file+'.lock');
  let harness: DurableHarness, watch: DurableWatch<DurableView>, graph: DurableGraph, closing=false, updates: Promise<void>=Promise.resolve();
  async function close() {
    closing=true;
    try {await graph?.stop();await watch?.stop();await updates;await harness?.close(ctx);}
    finally {lock.close();await models.dispose();}
  }
  try {
    lock.exec('PRAGMA busy_timeout=3000; BEGIN EXCLUSIVE');
    harness=await Harness.open(await storage.openNodeSqliteStorage(file),{
      models:models.models,registry,env:()=>env,settings:{toolExecution:'sequential'}
    },ctx);
    const root=await harness.root(ctx,{agent});
    const saved=await root.agent(ctx);
    let current=saved.model && models.getModel(saved.model.provider,saved.model.modelId),level=saved.thinkingLevel;
    // A restored root ignores the initial agent. Keep an explicit selection for
    // the same provider, but switch the actual Durable agent on login changes.
    if(embedded && (!current || current.provider!==login!.provider || !available!.some(m=>m.id===current!.id))) {
      current=initial.model;
      level=agent.thinkingLevel;
      if(current) await root.configure({model:ref(current),thinkingLevel:level},ctx);
    }
    lineage=await harness.snapshot(Lineage,ctx);
    if(seed && !lineage?.self) {
      await harness.commit(async tx=>{(await tx.doc(Lineage)).self=seed.info;},ctx);
      lineage=await harness.snapshot(Lineage,ctx);
    }
    const state=()=>emit({kind:'state',model:model(current),level,lineage,harness:'pi'});
    const levels=()=>current?ai.getSupportedThinkingLevels(current):[];
    if(! (await root.entries({},1,undefined,ctx)).items.length) await importLegacy(dir,session,root,engine);
    watch=await root.watch(ctx,{min:150,max:300});
    let compacting=false;
    let view: DurableView=watch.value,partial='',busy=!!view.docs['pi.live']?.run,activity='',failed=false;
    async function update(next: DurableView,replay=false) {
      const live: DurableLive=next.docs['pi.live'] || {};
      const entries=await transcriptEntries(root,view,next,replay,ctx);
      view=next;
      if(replay) {
        state();
        const usage=Object.values((view.docs['pi.usage']?.models || {}) as Record<string,DurableUsageModel>);
        const total=usage.reduce((sum,u)=>sum+tokens({role:'assistant',usage:u}),0);
        const legacy=entries.filter(e=>e.kind==='sonic.legacy').flatMap(e=>e.model!).reduce((sum,m)=>sum+tokens(m),0);
        emit({kind:'history',partial:false,tokens:total+legacy});
        partial='';shown=null;activity='';
      }
      const rows: DurableRow[]=entries.flatMap(entry=>entry.kind==='pi.compaction' ? [{kind:'notice',body:'Context compacted.'}] :
        (entry.model || []).flatMap(m=>message(m,replay) as DurableRow[]));
      let budget=6*maxImageChars;
      for(const row of rows.slice().reverse()) if(row.images) {
        for(const image of row.images) budget-=image.data.length;
        if(budget<0) delete row.images;
      }
      for(const row of rows) {
        if(row.kind==='answer') {
          partial='';
          if(!replay) failed=!!row.error;
        }
        emit(row);
      }
      const generation=live.generation;
      const body=text(generation?.message?.content);
      if(body.length>partial.length) emit({kind:'delta',body:body.slice(partial.length)});
      partial=body;
      const wasBusy=busy;busy=!!live.run;
      if(live.runFailure && live.runFailure.reason!=='aborted' && (replay || wasBusy && !busy) && !rows.some(r=>r.error)) {
        emit({kind:'answer',body:'',history:replay,error:live.runFailure.detail || live.runFailure.reason});
      }
      if(replay) emit({kind:'ready',busy:busy || compacting,stopping});
      if(!busy) {
        pending=null;shown=null;activity='';
        if(!replay && wasBusy) {
          const aborted=stopping || live.runFailure?.reason==='aborted';
          emit({kind:'idle',aborted,failed:!aborted && (failed || !!live.runFailure)});
        }
        stopping=failed=false;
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
      if(replay) publishApproval();
    }
    // After a restart the gate runs again but the conversation's tool slot
    // can stay 'sleeping' throughout. Observe the actual task parking instead.
    function publishApproval() {
      if(pending && shown!==pending.id && graph.value.tasks[pending.task]?.state.status==='sleeping') {
        shown=pending.id;emit({kind:'approval',id:pending.id,...pending.card});
      }
    }
    graph=await harness.watchTaskGraph(ctx);
    graph.start(async call=>{if(call.kind==='value') publishApproval();});
    // Serialize watch updates and replay: paged reads must finish before the
    // next snapshot advances the cursor or emits newer messages.
    function enqueue(next: DurableView | null | undefined, replay=false) {
      const job=updates.then(()=>update(next || view,replay));
      updates=job.catch((err: Error)=>{if(!closing) emit({kind:'closed',error:err.message});});
      return job;
    }
    watch.start(async call=>{if(call.kind==='value') await enqueue(call.value);});
    // Schedule surviving runs only once the bridge can route their events.
    async function replay() {await enqueue(null,true);if(busy) harness.resume();}
    async function startTask(content: DurableUserContent) {
      return root.submit({type:'input',content,requestId:'sonic.initial',whenBusy:'reject'},ctx);
    }
    async function report(submission: DurableSubmission) {
      const settled=await submission.wait(ctx);
      if(settled.status!=='done') throw Error(settled.detail || settled.reason);
      const entry=await root.commit(tx=>tx.entry(settled.answer),ctx);
      return clipReport(text(entry?.model?.find(m=>m.role==='assistant')?.content));
    }
    watch.closed.then(end=>{if(!closing) emit({kind:'closed',error:end.error?.message || 'Pi Durable stopped. Reopen the thread.'});});
    // Pi measures only each request's total. Estimate what fills it.
    async function context() {
      const {contributions,messages,head}=await root.context(ctx),sizes: Record<string, number>={};
      const add=(id: string,m: DurableMessage)=>{
        sizes[id]=(sizes[id] || 0)+estimate.estimateMessageTokens(m);
      };
      contributions.forEach((list,i)=>{
        for(const m of list) {
          if(head && !i) add('summary',m);
          else if(m.role==='system') {
            add('system',{...m,toolsAdded:[],toolsRemoved:[]});
            add('tools',{...m,content:'',sections:{}});
          } else if(m.role==='assistant') {
            const call=(b: BridgeBlock)=>b.type==='toolCall';
            add('assistant',{...m,content:(m.content as BridgeBlock[]).filter(b=>!call(b))});
            add('results',{...m,content:(m.content as BridgeBlock[]).filter(call)});
          } else add(m.role==='user'?'user':'results',m);
        }
      });
      return {used:estimate.estimateContextTokens(messages).tokens,max:current?.contextWindow,sizes};
    }
    async function compact({message}: {message?: string}) {
      if(busy || compacting) throw Error('Wait for the current turn to finish.');
      compacting=true;
      emit({kind:'user',body:message});
      emit({kind:'activity',body:'Compacting context…',thinking:false});
      let outcome: DurableOutcome;
      try {
        const task=await root.compact(message!.replace(/^\/compact\s*/,'') || undefined,ctx);
        ({outcome}=(await harness.waitForTask(task,ctx)).state);
        await updates;
      } catch(err) {outcome={status:'failed',error:err as SonicErrorLike};}
      if(closing) return;
      compacting=stopping=false;
      const aborted=outcome.status==='aborted',failed=!aborted && outcome.status!=='completed';
      const reason=outcome.error?.message || 'Could not compact this thread.';
      if(failed) emit({kind:'answer',body:'',error:login?login.redact(reason):reason});
      else if(!aborted && !outcome.result?.submissionId) emit({kind:'notice',body:'Nothing to compact yet. Pi keeps the most recent messages as they are.'});
      emit({kind:'idle',aborted,failed});
    }
    async function command(req: BridgeRequest) {
      switch(req.type) {
        case 'get_state':return state();
        case 'subagent': {
          if(!current) throw Error('Select a model first.');
          return manualSubagent(delegate([subagentRequest(req)],{model:model(current),level}));
        }
        case 'get_available_models':return emit({kind:'models',models:await listedModels(models,login)});
        case 'get_available_thinking_levels':return emit({kind:'levels',levels:levels()});
        case 'set_model': {
          const m=models.getModel(req.provider,req.modelId);
          if(!m || embedded && (m.provider!==login!.provider || !(await models.getAvailable(login!.provider)).some(item=>item.id===m.id)))
            throw Error('Unknown model');
          const thinkingLevel=ai.clampThinkingLevel(m,level);
          await root.configure({model:ref(m),thinkingLevel},ctx);
          current=m;level=thinkingLevel;return emit({kind:'changed'});
        }
        case 'set_thinking_level':
          if(!levels().includes(req.level!)) throw Error('Unsupported reasoning level');
          await root.configure({thinkingLevel:req.level},ctx);level=req.level;return emit({kind:'changed'});
        case 'decision': {
          if(!pending || pending.id!==req.request || shown!==req.request) throw Error('This approval is no longer pending.');
          const question=pending;
          const allow=req.value==='Allow once' || req.value==='Allow for task';
          if(req.value==='Allow for task') granted.add(question.kind);
          try {
            if(await harness.signal(question.task,Approval,'decision',{allow},ctx)!=='delivered') throw Error('Approval expired.');
          } catch(err) {granted.delete(question.kind);throw err;}
          if(pending===question) pending=null;
          return;
        }
        case 'abort':stopping=true;granted.clear();await root.abort(ctx);return;
        case 'prompt':case 'steer': {
          if(!current) throw Error(embedded?'Sign in to a provider or add an API key in Sonic.':'No model available. Run /login in Pi and reopen the thread.');
          if(req.compact) return void compact(req).catch((err: Error)=>emit({kind:'error',command:'prompt',error:err.message}));
          if(compacting) throw Error('Wait until the context is compacted.');
          const steering=req.type==='steer';
          const content: DurableUserContent | undefined=req.images?.length?[...(req.message?[{type:'text',text:req.message}]:[]),...req.images]:req.message;
          await root.submit({type:'input',content,...(steering?{whenBusy:'steer',whenIdle:'reject'}:{whenBusy:'reject'})},ctx);
          if(steering) emit({kind:'steered',id:req.id,queued:true});
        }
      }
    }
    return {close,command,context,startTask,report,isBusy:()=>busy || compacting,replay};
  } catch(err) {await close();throw err;}
}

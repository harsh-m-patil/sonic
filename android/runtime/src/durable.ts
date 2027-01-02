// Resolve pinned modules only from Sonic's runtime,
// never from a repository's node_modules.
import {maxImageChars, message, model, text, tokens} from './format.ts';
import {deniedNote, editReview, mustAsk} from './harness.ts';
import {RENDER_NOTE, outsideSite, renderTools} from './renders.ts';
import {routineTools} from './routines.ts';
import {bin, embedded, fs, home, path} from './runtime-prelude.ts';
import {attempt, attemptSync, fail, importModule, sonicRuntimeRoot, turnState} from './sonic-path.ts';
import {clipReport, describeModelsEffect, manualSubagent, planSubagentsEffect, SUBAGENT_ROLE, subagentReports, subagentRequest, subagentTools} from './subagent.ts';

const loadEngineEffect = Effect.gen(function*() {
  if(embedded && !process.env.SONIC_RUNTIME) return yield* fail('Sonic runtime not found.');
  const base=path.join(sonicRuntimeRoot(),'node_modules','@earendil-works');
  const load=(file: string) => importModule<unknown>(path.join(base,file+'.js'));
  const core=(file: string) => load('pi-coding-agent/dist/core/'+file);
  const modules=yield* Effect.all([
    load('pi-durable/dist/index'),load('chord/dist/context/index'),load('pi-schema/dist/index'),
    load('pi-durable/dist/storage/sqlite/node'),load('pi-durable/dist/env/node'),load('pi-durable/dist/tools/index'),
    load('pi-ai/dist/models'),core('model-runtime'),core('model-resolver'),load('pi-ai/dist/utils/estimate'),...['ls','find','grep'].map(name=>core('tools/'+name))
  ],{concurrency:'unbounded'}).pipe(Effect.catch(err=>fail(
    (embedded?'Could not load the bundled Sonic runtime. ':'Install Pi Durable with Copy setup in Termux, then reconnect. ')+err.message,err)));
  const [durable,context,schema,storage,environment,coding,ai,runtime,resolver,estimate,...search]=modules as
    [DurableEngine['durable'],{BACKGROUND_CONTEXT: DurableEngine['ctx']},DurableEngine['schema'],DurableEngine['storage'],DurableEngine['environment'],
    DurableEngine['coding'],DurableEngine['ai'],DurableEngine['runtime'],DurableEngine['resolver'],DurableEngine['estimate'],...DurableEngine['search']];
  return {durable,ctx:context.BACKGROUND_CONTEXT,schema,storage,environment,coding,ai,runtime,resolver,estimate,search,
    core:(file: string)=>Effect.runPromise(core(file))} as DurableEngine;
});
export function loadEngine(): Promise<DurableEngine> {
  return Effect.runPromise(loadEngineEffect);
}

// An old Pi session is a tree. Import the selected context, never replay its
// user inputs as requests. Write all entries in one transaction or none.
const importLegacy = (dir: string, session: string, root: DurableRoot, engine: DurableEngine) => Effect.gen(function*() {
  const file=(yield* attemptSync(()=>fs.readdirSync(dir))).find(name=>name.endsWith('_'+session+'.jsonl'));
  if(!file) return;
  const {ctx,core}=engine;
  const {SessionManager}=yield* attempt(()=>core('session-manager'));
  const old=yield* attemptSync(()=>SessionManager.open(path.join(dir,file)).buildSessionContext());
  yield* attempt(()=>root.commit(async tx=>{
    for(const m of old.messages) {
      let entry: DurableMessage=m;
      if(m.role==='compactionSummary' || m.role==='branchSummary') entry={role:'user',content:'Previous context: '+m.summary,timestamp:m.timestamp};
      if(['user','assistant','toolResult'].includes(entry.role)) await tx.appendEntry(root.id,{kind:'sonic.legacy',model:[entry]});
    }
  },ctx));
});

// Watch windows are bounded, but the transcript is not. Read a stable ID range
// in pages on replay or when a live window no longer overlaps the previous one.
const transcriptEntries = (root: DurableRoot, previous: DurableView, next: DurableView, replay: boolean, ctx: DurableCtx) => Effect.gen(function*() {
  const last=previous.entries.at(-1)?.id ?? previous.before;
  const end=next.entries.at(-1)?.id ?? next.before;
  if(end===undefined || !replay && last!==undefined && end<=last) return [] as DurableEntry[];
  const overlap=last===undefined?-1:next.entries.findIndex(e=>e.id===last);
  if(!replay && (overlap>=0 || last===undefined && next.before===undefined))
    return next.entries.slice(overlap+1) as DurableEntry[];
  const query: DurableEntriesQuery={order:'ascending',maxEntryId:end};
  if(!replay && last!==undefined) query.minEntryId=last+1;
  const entries: DurableEntry[]=[];
  let cursor: number | undefined;
  do {
    const after: number | undefined=cursor;
    const page=yield* attempt(()=>root.entries(query,150,after,ctx));
    for(const entry of page.items) entries.push(entry);
    cursor=page.next;
  } while(cursor!==undefined);
  return entries;
});

interface DurablePreparedModels { models: DurableModels; initial: DurableInitial; available?: DurableModelInfo[] }
const piSettingsFile = () => path.join(home!,'.pi','agent','settings.json');
const prepareModels = ({runtime,resolver}: Pick<DurableEngine,'runtime'|'resolver'>, login: DurableLogin | undefined) => Effect.gen(function*() {
  if(embedded) {
    // No auth.json, models.json, catalog cache or user-selected API endpoints.
    const models=yield* attempt(()=>runtime.ModelRuntime.create({credentials:login!.store,modelsPath:null}));
    if(!login!.provider) return {models,initial:{},available:[]} as DurablePreparedModels;
    const available=yield* attempt(()=>models.getAvailable(login!.provider));
    const preferred=resolver.findProviderDefault(models,login!.provider,available) || available[0];
    const initial=preferred ? yield* attempt(()=>resolver.findInitialModel({modelRuntime:models,scopedModels:[{model:preferred}]})) : {};
    return {models,initial,available} as DurablePreparedModels;
  }
  const models=yield* attempt(()=>runtime.ModelRuntime.create());
  const settings=yield* attemptSync(()=>(fs.existsSync(piSettingsFile())?JSON.parse(fs.readFileSync(piSettingsFile(),'utf8')) as object:{}) as DurableSettings);
  const initial=yield* attempt(()=>resolver.findInitialModel({modelRuntime:models,scopedModels:[],defaultProvider:settings.defaultProvider,
    defaultModelId:settings.defaultModel,defaultThinkingLevel:settings.defaultThinkingLevel,modelThinkingLevels:settings.modelThinkingLevels}));
  return {models,initial} as DurablePreparedModels;
});

const listedModels = (models: DurableModels, login: DurableLogin | undefined) => Effect.gen(function*() {
  if(embedded) {
    if(!login?.provider) return [] as ModelInfo[];
    return (yield* attempt(()=>models.getAvailable(login.provider))).map(model) as ModelInfo[];
  }
  let provider: string | undefined;
  if(fs.existsSync(piSettingsFile())) {
    try {provider=(JSON.parse(fs.readFileSync(piSettingsFile(),'utf8')) as DurableSettings).defaultProvider;} catch {}
  }
  // A provider that can't answer is passed over.
  const available=(id: string)=>attempt(()=>models.getAvailable(id)).pipe(Effect.orElseSucceed((): DurableModelInfo[]=>[]));
  if(provider) {
    const list=yield* available(provider);
    if(list.length) return list.map(model) as ModelInfo[];
  }
  const out: ModelInfo[]=[],seen=new Set<string>();
  for(const p of models.getProviders()) {
    for(const m of yield* available(p.id)) {
      const key=m.provider+':'+m.id;
      if(seen.has(key)) continue;
      seen.add(key);out.push(model(m) as ModelInfo);
    }
  }
  return out;
});

const listPiModelsEffect = (login: DurableLogin | undefined) => Effect.gen(function*() {
  const engine=yield* attempt(()=>loadEngine());
  return yield* Effect.acquireUseRelease(
    prepareModels(engine,login),
    ({models})=>listedModels(models,login),
    ({models})=>Effect.ignore(attempt(async()=>models.dispose())),
  );
});
export function listPiModels(login: DurableLogin | undefined): Promise<ModelInfo[]> {
  return Effect.runPromise(listPiModelsEffect(login));
}

const openDurableEffect = (dir: string, thread: SonicThread, emit: Emit, launch: BridgeLaunch, seed: HarnessSeed | undefined, deps: SubagentDeps) => Effect.gen(function*() {
  const {cwd,session}=thread;
  const {login}=deps as DurableDeps;
  const engine=yield* attempt(()=>loadEngine());
  const {durable,ctx,schema,storage,environment,coding,ai,estimate,search}=engine;
  const {Harness,createRegistry,defineExtension,defineTool,defineSignal,hook,ToolTask,GenerationTask}=durable;
  const {models,initial,available}=yield* prepareModels(engine,login);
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
    execute:(args,api,context)=>Effect.runPromise(attempt(()=>t.execute(String(api.taskId),args,context.abortSignal)).pipe(
      Effect.map(response=>({output:response.content}))))
  }));
  // A tool replay reuses the same child IDs, and each child's first input
  // has a durable requestId. Neither side of a restart duplicates work.
  const delegate=(tasks: SubagentTask[], selection: ReturnType<HarnessRuntime['selection']>, api?: DurableToolApi, context?: DurableCtx)=>Effect.gen(function*() {
    const plan=planSubagentsEffect(tasks,{session,cwd,lineage,harness:'pi',selection,mode:thread.mode},deps);
    let children: SubagentChild[];
    if(!api) children=yield* plan;
    else {
      const saved: SubagentChild[] | undefined=yield* attempt(()=>api.memo('subagents',context!));
      const planned=saved ? undefined : yield* plan;
      children=saved || (yield* attempt(()=>api.memo('subagents',planned!,context!)));
    }
    yield* attempt(()=>harness.commit(async tx=>{
      const doc=await tx.doc(Lineage);
      for(const child of children) if(!doc.children.some(c=>c.session===child.session)) doc.children.push(child);
    },context || ctx));
    lineage=yield* attempt(()=>harness.snapshot(Lineage,ctx));
    return subagentReports(children,yield* attempt(()=>Promise.allSettled(children.map((child,i)=>
      launch(child,tasks[i].task as string,api && {signal:context!.abortSignal})))));
  });
  const delegation=subagentTools().map(({name,description,inputSchema})=>defineTool<DurableDelegationArgs>({
    name,replay:'safe',description,parameters:schema.unsafe(inputSchema),
    execute:(args,api,context)=>Effect.runPromise(Effect.gen(function*() {
      const {model:own,thinkingLevel}=yield* attempt(()=>api.agent(context));
      const {isError,text}: {isError?: boolean; text: string}=name==='subagent_models' ? yield* describeModelsEffect(args,deps) :
        yield* delegate(args.tasks,{model:own && model(models.getModel(own.provider,own.modelId)),level:thinkingLevel},api,context);
      return {isError:!!isError,output:[{type:'text',text}]};
    }))
  }));
  tools.push(...delegation);
  tools.push(...[...renderTools(cwd,async()=>true), // Asked for by beforeTool, below.
    ...routineTools(cwd,'pi')].map(
    ({name,description,inputSchema,call})=>defineTool<Record<string, unknown>>({
    // A replayed save would make a second routine.
    name,...(name!=='routine_save' && {replay:'safe' as const}),description,parameters:schema.unsafe(inputSchema),
    execute:(args,_api,context)=>Effect.runPromise(attempt(()=>call(args,context.abortSignal)).pipe(
      Effect.map(({isError,content})=>({isError,output:content}))))
  })));
  const own=tools.slice(search.length).filter(tool=>!(seed?.info.depth!>=2 && delegation.includes(tool)));
  if(seed?.info.depth!>=2) agent.tools={remove:delegation};
  // Each signal belongs to one tool task. Park before execution; only the
  // explicit decision persists. A task-wide grant never survives a restart.
  const Approval=defineSignal({name:'sonic.approval',version:1,schema:schema.obj({allow:schema.bool()})});
  const turn=turnState(); // Grants are kinds of work.
  const kinds: Record<string, string | undefined>={bash:'commands',edit:'edits',write:'edits'};
  let pending: DurableApproval | null | undefined, shown: string | null | undefined;
  registry.install(defineExtension({name:'sonic',tools,hooks:[
    hook(GenerationTask,{
      onRunEnd(){turn.granted.clear();},
      afterResponse(message) {
        // Provider errors can echo a rejected key. Redact before Durable stores it.
        if(login && message.errorMessage) message.errorMessage=login.redact(message.errorMessage);
      }
    }),
    hook(ToolTask,{beforeTool:(call,api,context)=>Effect.runPromise(Effect.gen(function*() {
      const args=call.arguments,site=call.name==='html_preview' ? outsideSite(args.url) : '';
      const kind=site ? 'websites' : kinds[call.name];
      if(!kind) return;
      const decision=yield* attempt(()=>api.readSignal(Approval,'decision',context));
      if(decision) return decision.value?.allow ? undefined : {block:deniedNote(kind)};
      if(turn.granted.has(kind) || !mustAsk(thread.mode,kind)) return;
      pending={task:api.taskId,id:session+':'+api.taskId,kind,card:site?{action:true,grant:'websites',body:'Open '+site}:kind==='commands'?{body:args.command}:
        editReview(cwd,args.path,Array.isArray(args.edits)?args.edits.map(e=>[e?.oldText,e?.newText]):[[args.oldText,args.newText ?? args.content ?? args.edits]])};
      return {sleep:{signals:[Approval.key('decision')]}};
    }))})
  ]}));
  const env=new environment.NodeExecutionEnv({cwd,shellPath:path.join(bin,'bash')});
  // Durable requires a single writer. SQLite releases this separate ownership
  // lock on process death, including SIGKILL, without stale PID files.
  const file=path.join(dir,session+'.sqlite');
  const lock: SqliteDatabaseLike = new ((require('node:sqlite') as typeof import('node:sqlite')).DatabaseSync)(file+'.lock');
  let harness: DurableHarness, watch: DurableWatch<DurableView>, graph: DurableGraph, closing=false;
  const updating=Semaphore.makeUnsafe(1); // One view update at a time.
  const updated=Effect.void.pipe(updating.withPermits(1));
  const close=Effect.suspend(()=>{
    closing=true;
    turn.unwatch();
    return Effect.gen(function*() {
      yield* attempt(async()=>graph?.stop());
      yield* attempt(async()=>watch?.stop());
      yield* updated;
      yield* attempt(async()=>harness?.close(ctx));
    });
  }).pipe(Effect.ensuring(attempt(async()=>{lock.close();await models.dispose();}).pipe(Effect.orDie)));
  return yield* Effect.gen(function*() {
    yield* attemptSync(()=>lock.exec('PRAGMA busy_timeout=3000; BEGIN EXCLUSIVE'));
    const database=yield* attempt(()=>storage.openNodeSqliteStorage(file));
    harness=yield* attempt(()=>Harness.open(database,{
      models:models.models,registry,env:()=>env,settings:{toolExecution:'sequential'}
    },ctx));
    const root=yield* attempt(()=>harness.root(ctx,{agent}));
    const saved=yield* attempt(()=>root.agent(ctx));
    let current=saved.model && models.getModel(saved.model.provider,saved.model.modelId),level=saved.thinkingLevel;
    // A restored root ignores the initial agent. Keep an explicit selection for
    // the same provider, but switch the actual Durable agent on login changes.
    if(embedded && (!current || current.provider!==login!.provider || !available!.some(m=>m.id===current!.id))) {
      current=initial.model;
      level=agent.thinkingLevel;
      if(current) {const model=ref(current);yield* attempt(()=>root.configure({model,thinkingLevel:level},ctx));}
    }
    lineage=yield* attempt(()=>harness.snapshot(Lineage,ctx));
    if(seed && !lineage?.self) {
      yield* attempt(()=>harness.commit(async tx=>{(await tx.doc(Lineage)).self=seed.info;},ctx));
      lineage=yield* attempt(()=>harness.snapshot(Lineage,ctx));
    }
    const state=()=>emit({kind:'state',model:model(current),level,lineage,harness:'pi'});
    const levels=()=>current?ai.getSupportedThinkingLevels(current):[];
    if(!(yield* attempt(()=>root.entries({},1,undefined,ctx))).items.length) yield* importLegacy(dir,session,root,engine);
    watch=yield* attempt(()=>root.watch(ctx,{min:150,max:300}));
    let compacting=false;
    let view: DurableView=watch.value,partial='',busy=!!view.docs['pi.live']?.run,activity='',thought='',failed=false;
    const update=(next: DurableView,replay=false)=>Effect.gen(function*() {
      const live: DurableLive=next.docs['pi.live'] || {};
      const entries=yield* transcriptEntries(root,view,next,replay,ctx);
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
      for(const row of rows.slice().reverse()) if(row.kind==='user' && row.images) { // Tool pictures reach the app by name.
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
      for(const {callId,status,output} of live.tools || []) if(status==='running' && output) emit({kind:'output',id:callId,body:output});
      const generation=live.generation;
      const body=text(generation?.message?.content);
      if(body.length>partial.length) emit({kind:'delta',body:body.slice(partial.length)});
      partial=body;
      const wasBusy=busy;busy=!!live.run;
      if(live.runFailure && live.runFailure.reason!=='aborted' && (replay || wasBusy && !busy) && !rows.some(r=>r.error)) {
        emit({kind:'answer',body:'',history:replay,error:live.runFailure.detail || live.runFailure.reason});
      }
      if(replay) emit({kind:'ready',busy:busy || compacting,stopping:turn.stopping});
      if(!busy) {
        pending=null;shown=null;activity='';
        if(!replay && wasBusy) {
          const aborted=turn.stopping || live.runFailure?.reason==='aborted';
          emit({kind:'idle',aborted,failed:!aborted && (failed || !!live.runFailure)});
        }
        if(!compacting) turn.end();
        failed=false;
        return;
      }
      // Only the current block indicates thinking, not the whole run or the
      // model's configured reasoning level. Its text is sent live and never replayed.
      const last=generation?.message?.content?.at(-1);
      const block=last?.type;
      const thinking=!live.compactions?.length && !generation?.retry && block==='thinking';
      const status=live.compactions?.length?'Compacting context…':generation?.retry?'Retrying: '+generation.retry.error:
        thinking?'Thinking…':block==='toolCall'?'Preparing a tool…':generation?(body?'Writing a reply…':'Waiting for the model…'):'';
      if(status && activity!==status) emit({kind:'activity',body:status,thinking});
      else if(!status && activity==='Thinking…' && !rows.length) emit({kind:'activity',body:'Working…',thinking:false});
      activity=status;
      const reasoning=thinking?last!.thinking || '':'';
      // A new block starts over, so it is its own paragraph.
      const fresh=!thought || !reasoning.startsWith(thought);
      if(!replay && reasoning.length>(fresh?0:thought.length))
        emit({kind:'thought',body:fresh?'\n\n'+reasoning:reasoning.slice(thought.length)});
      thought=reasoning;
      if(replay) publishApproval();
    });
    // After a restart the gate runs again but the conversation's tool slot
    // can stay 'sleeping' throughout. Observe the actual task parking instead.
    function publishApproval() {
      if(pending && shown!==pending.id && graph.value.tasks[pending.task]?.state.status==='sleeping') {
        shown=pending.id;emit({kind:'approval',id:pending.id,...pending.card});
      }
    }
    graph=yield* attempt(()=>harness.watchTaskGraph(ctx));
    graph.start(async call=>{if(call.kind==='value') publishApproval();});
    // Serialize watch updates and replay: paged reads must finish before the
    // next snapshot advances the cursor or emits newer messages.
    const enqueue=(next: DurableView | null | undefined, replay=false)=>Effect.suspend(()=>update(next || view,replay)).pipe(
      Effect.tapCause(cause=>Effect.sync(()=>{if(!closing) emit({kind:'closed',error:(Cause.squash(cause) as Error).message});})),
      updating.withPermits(1));
    watch.start(async call=>{if(call.kind==='value') await Effect.runPromise(enqueue(call.value));});
    // Schedule surviving runs only once the bridge can route their events.
    const replay=enqueue(null,true).pipe(Effect.andThen(Effect.sync(()=>{if(busy) harness.resume();})));
    const startTask=(content: DurableUserContent)=>attempt(()=>root.submit({type:'input',content,requestId:'sonic.initial',whenBusy:'reject'},ctx));
    const report=(submission: DurableSubmission)=>Effect.gen(function*() {
      const settled=yield* attempt(()=>submission.wait(ctx));
      if(settled.status!=='done') return yield* fail(settled.detail || settled.reason!);
      const entry=yield* attempt(()=>root.commit(tx=>tx.entry(settled.answer),ctx));
      return clipReport(text(entry?.model?.find(m=>m.role==='assistant')?.content));
    });
    watch.closed.then(end=>{if(!closing) emit({kind:'closed',error:end.error?.message || 'Pi Durable stopped. Reopen the thread.'});});
    // Pi measures only each request's total. Estimate what fills it.
    const context=Effect.gen(function*() {
      const {contributions,messages,head}=yield* attempt(()=>root.context(ctx)),sizes: Record<string, number>={};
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
    });
    const compact=({message}: {message?: string})=>Effect.gen(function*() {
      if(busy || compacting) return yield* fail('Wait for the current turn to finish.');
      compacting=true;
      emit({kind:'user',body:message});
      emit({kind:'activity',body:'Compacting context…',thinking:false});
      const outcome: DurableOutcome=yield* Effect.gen(function*() {
        const task=yield* attempt(()=>root.compact(message!.replace(/^\/compact\s*/,'') || undefined,ctx));
        const {state}=yield* attempt(()=>harness.waitForTask(task,ctx));
        yield* updated;
        return state.outcome;
      }).pipe(Effect.catch(err=>Effect.succeed<DurableOutcome>({status:'failed',error:err as SonicErrorLike})));
      if(closing) return;
      compacting=false;
      turn.end();
      const aborted=outcome.status==='aborted',failed=!aborted && outcome.status!=='completed';
      const reason=outcome.error?.message || 'Could not compact this thread.';
      if(failed) emit({kind:'answer',body:'',error:login?login.redact(reason):reason});
      else if(!aborted && !outcome.result?.submissionId) emit({kind:'notice',body:'Nothing to compact yet. Pi keeps the most recent messages as they are.'});
      emit({kind:'idle',aborted,failed});
    });
    const configure=(change: Record<string, unknown>)=>attempt(()=>root.configure(change,ctx));
    const command=(req: BridgeRequest)=>Effect.gen(function*() {
      switch(req.type) {
        case 'get_state':return state();
        case 'subagent': {
          if(!current) return yield* fail('Select a model first.');
          return yield* manualSubagent(delegate([subagentRequest(req)],{model:model(current),level}));
        }
        case 'get_available_models':return emit({kind:'models',models:yield* listedModels(models,login)});
        case 'get_available_thinking_levels':return emit({kind:'levels',levels:levels()});
        case 'set_model': {
          const m=models.getModel(req.provider,req.modelId);
          if(!m || embedded && (m.provider!==login!.provider || !(yield* attempt(()=>models.getAvailable(login!.provider))).some(item=>item.id===m.id)))
            return yield* fail('Unknown model');
          const thinkingLevel=ai.clampThinkingLevel(m,level);
          yield* configure({model:ref(m),thinkingLevel});
          current=m;level=thinkingLevel;return emit({kind:'changed'});
        }
        case 'set_thinking_level':
          if(!levels().includes(req.level!)) return yield* fail('Unsupported reasoning level');
          yield* configure({thinkingLevel:req.level});level=req.level;return emit({kind:'changed'});
        case 'decision': {
          if(!pending || pending.id!==req.request || shown!==req.request) return yield* fail('This approval is no longer pending.');
          const question=pending;
          const allow=req.value==='Allow once' || req.value==='Allow for task';
          if(req.value==='Allow for task') turn.granted.add(question.kind);
          yield* attempt(()=>harness.signal(question.task,Approval,'decision',{allow},ctx)).pipe(
            Effect.flatMap(sent=>sent==='delivered' ? Effect.void : fail('Approval expired.')),
            Effect.onError(()=>Effect.sync(()=>{turn.granted.delete(question.kind);})));
          if(pending===question) pending=null;
          return;
        }
        case 'abort':
          turn.granted.clear();
          if(busy || compacting) {
            turn.start();turn.stop();
            // Durable owns the run, so it can't be declared over here. Closing the thread lets it be reopened.
            turn.watch(()=>{if(!closing) emit({kind:'closed',error:'Pi did not stop. Reopen the thread.'});});
          }
          yield* attempt(()=>root.abort(ctx));return;
        case 'prompt':case 'steer': {
          if(!current) return yield* fail(embedded?'Sign in to a provider or add an API key in Sonic.':'No model available. Run /login in Pi and reopen the thread.');
          if(req.compact) {
            yield* Effect.forkDetach(compact(req).pipe(Effect.catch(err=>Effect.sync(()=>emit({kind:'error',command:'prompt',error:err.message})))),
              {startImmediately:true});
            return;
          }
          if(compacting) return yield* fail('Wait until the context is compacted.');
          const steering=req.type==='steer';
          const content: DurableUserContent | undefined=req.images?.length?[...(req.message?[{type:'text',text:req.message}]:[]),...req.images]:req.message;
          yield* attempt(()=>root.submit({type:'input',content,...(steering?{whenBusy:'steer',whenIdle:'reject'}:{whenBusy:'reject'})},ctx));
          if(steering) emit({kind:'steered',id:req.id,queued:true});
        }
      }
    });
    return {
      close:()=>Effect.runPromise(close),
      command:(req: BridgeRequest)=>Effect.runPromise(command(req)),
      context:()=>Effect.runPromise(context),
      about:()=>({told:agent.instructions,files:[],tools:[
        ...Object.entries({read:undefined,write:'edits',edit:'edits',bash:'commands',ls:undefined,find:undefined,grep:undefined} as const)
          .map(([name,kind])=>({name,source:'pi',...(kind && {kind})})),
        ...own.map(({name})=>({name,source:'sonic'}))]}),
      startTask:(content: DurableUserContent)=>Effect.runPromise(startTask(content)),
      report:(submission: DurableSubmission)=>Effect.runPromise(report(submission)),
      isBusy:()=>busy || compacting,
      replay:()=>Effect.runPromise(replay),
    };
  }).pipe(Effect.onError(()=>Effect.ignore(close)));
});
export function openDurable(...args: Parameters<typeof openDurableEffect>) {
  return Effect.runPromise(openDurableEffect(...args));
}

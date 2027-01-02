// The open conversations: which is on screen, which are still busy, and when each closes.
import {listHarnessModels, openHarness, ProvidersLive} from './agents.ts';
import {listAntigravityModels, openAntigravity} from './antigravity.ts';
import {folder} from './bridge.ts';
import {listClaudeModels, openClaude} from './claude.ts';
import {listCodexModels} from './codex-runtime.ts';
import {openCodex} from './codex.ts';
import {hiddenNote, visibleText} from './composer.ts';
import {loadCursorSdkEffect} from './cursor-sdk.ts';
import {listCursorModels, openCursor} from './cursor.ts';
import {listPiModels, openDurable} from './durable.ts';
import {liveOutputs, message, model, result, text, tokens, tool} from './format.ts';
import {agentsOff, HARNESSES} from './harness.ts';
import {imageDir, keepPictures, storeImage, type StoredImage} from './pictures.ts';
import {acquireOpencodeRuntime, releaseOpencodeRuntime} from './opencode-runtime.ts';
import {listOpencodeModelsEffect, openOpencode} from './opencode.ts';
import {createHash, fs, home, path} from './runtime-prelude.ts';
import {Accounts, AppLink, Threads, type ThreadsApi} from './services.ts';
import {replayLog, rowBatches} from './replay.ts';
import {turnLog} from './snapshots.ts';
import {attempt, attemptSync, fail, saveCodeCache} from './sonic-path.ts';
import {untilAborted} from './subagent.ts';

function imageLog(file: string, harness: () => string | undefined) {
  type Entry={body: string; files: string[]};
  let replay: Entry[] | undefined;
  const read=(): Entry[]=>{
    try {return fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));}
    catch {return [];}
  };
  return (event: SonicEvent): SonicEvent => {
    if(event.kind==='history') replay=undefined;
    if(event.kind!=='user') return event;
    const body=String(event.body ?? '').trim(), images=event.images as StoredImage[] | undefined;
    try {
      if(images?.length) {
        if(!event.history) fs.appendFileSync(file,JSON.stringify({body,files:Effect.runSync(Effect.forEach(images,storeImage))})+'\n',{mode:0o600});
      } else if(event.history && (event.imageCount || harness()==='cursor')) {
        replay ??= read();
        const at=replay.findIndex(e=>e.body===body && (!event.imageCount || e.files.length===event.imageCount));
        if(at<0) return event;
        const [{files}]=replay.splice(at,1);
        return {...event,imageCount:files.length,images:files.map(name=>({type:'image',
          mimeType:'image/'+path.extname(name).slice(1),data:fs.readFileSync(path.join(imageDir,name),'base64')}))};
      }
    } catch(err) {console.error((err as Error).message);}
    return event;
  };
}
// Every event crosses Java into the WebView, so join a reply's small chunks.
// Any other event sends the waiting text first, which keeps the order.
function joinDeltas(send: (event: SonicEvent) => unknown, wait = 40): (event: SonicEvent) => unknown {
  let waiting: (SonicEvent & {body: string}) | null | undefined, timer: NodeJS.Timeout | undefined;
  const flush=()=>{
    clearTimeout(timer);
    const event=waiting;waiting=null;
    if(event) send(event);
  };
  return (event: SonicEvent) => {
    if(event.kind===waiting?.kind && waiting?.epoch===event.epoch) {waiting!.body+=event.body as string;return;}
    flush();
    if(event.kind!=='delta' && event.kind!=='thought') return send(event);
    waiting={...event} as SonicEvent & {body: string};timer=setTimeout(flush,wait);
  };
}
const makeThreads = (projectsRoot: string) => Effect.gen(function*() {
  const {send}=yield* AppLink;
  const {cursorAuth,login}=yield* Accounts;
  // Only the selected view accepts commands, except answers to approvals. Other
  // running sessions retain their own harness and approval gate, but don't stream
  // transcripts to Android.
  const threads = new Map<string | undefined, BridgeThread>();
  let selected: BridgeThread | null | undefined, disconnected=false, suggestions=true;
  function release(thread: BridgeThread) {
    if(selected===thread) selected=null;
    return thread.closing ??= thread.opening.then(()=>thread.close()).catch((err: unknown)=>console.error((err as Error).message))
      .finally(()=>threads.delete(thread.session));
  }
  function retire(thread: BridgeThread) {
    if((thread!==selected || agentsOff.has(thread.harness)) && !thread.holds && !thread.isBusy()) release(thread);
  }
  const pickerDeps: BridgeModelLists = {
    listPiModels:()=>listPiModels(login),
    listCursorModels:()=>Effect.runPromise(Effect.gen(function*() {
      const apiKey=yield* cursorAuth.requireApiKey;
      const {Cursor}=yield* loadCursorSdkEffect;
      return yield* listCursorModels(Cursor,apiKey);
    })),
    listOpencodeModels:()=>Effect.runPromise(Effect.acquireUseRelease(
      attempt(()=>acquireOpencodeRuntime()),
      runtime=>listOpencodeModelsEffect(runtime,projectsRoot),
      ()=>Effect.sync(releaseOpencodeRuntime),
    )),
    listClaudeModels:()=>listClaudeModels(projectsRoot),
    listCodexModels:()=>listCodexModels(),
    listAntigravityModels:()=>listAntigravityModels()
  };
  // Events reach the app only from the thread on screen, except these.
  function createThread(cwd: string, session: string, seed: HarnessSeed | undefined, harness: string | undefined, approvals?: string): BridgeThread {
    const dir=path.join(home,'.pi','pocket',createHash('sha256').update(cwd).digest('hex'));
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const thread={cwd,session,holds:0,harness,dir,approvals} as BridgeThread;
    // Lets a harness skip work that only helps whoever is looking.
    thread.watched=()=>thread===selected && !thread.closing;
    thread.suggests=()=>suggestions;
    threads.set(session,thread);
    const forward=joinDeltas(send);
    const keepImages=imageLog(path.join(dir,session+'.images.jsonl'),()=>thread.harness);
    const live=liveOutputs(event=>{if(thread===selected && !thread.closing) forward({...event,session,epoch:thread.epoch});});
    const past=thread.past=replayLog();
    thread.turns=turnLog(dir,cwd,session);
    // Says which turn can be undone. Only ever about the thread on screen, and not while it works.
    const tellTurn=()=>{
      Effect.runFork(thread.turns.end.pipe(Effect.map(turn=>{
        if(turn && thread===selected && !thread.isBusy?.()) forward({kind:'turn',...turn,session,epoch:thread.epoch});
      })));
    };
    const sendRows=(rows: SonicEvent[])=>{for(const events of rowBatches(rows)) forward({kind:'rows',events,session,epoch:thread.epoch});};
    const emit=(event: SonicEvent) => {
      if(threads.get(session)!==thread || thread.closing) return;
      if(event.kind==='output') return live.add(event);
      if(event.kind==='result') live.end(event.id as string);
      else if(event.kind==='idle' || event.kind==='closed') live.clear();
      // An unattended run answers for the user, after the harness has finished asking.
      if(event.kind==='approval' && thread.autoDeny) {
        const request=event.id as string;
        setImmediate(()=>thread.command({type:'decision',request,value:'Deny'}).catch((err: Error)=>console.error(err.message)));
        return;
      }
      const hidden=thread!==selected;
      if(event.kind==='user' && event.body) event={...event,body:visibleText(event.body as string)};
      event=keepPictures(keepImages(event));
      if(event.kind==='state') event={...event,approvals:thread.mode};
      if(hidden) past.clear();
      else if(event.kind==='history') past.begin();
      else if(past.hold(event)) return;
      else if(event.kind==='ready') {
        const {page,rest}=past.end(!!event.busy);
        sendRows(page);event={...event,...rest};
      }
      else if(event.kind==='idle' || event.kind==='closed') sendRows(past.take());
      if(!hidden || ['approval','idle','closed'].includes(event.kind))
        forward({...event,session,epoch:thread.epoch});
      if(event.kind==='ready') live.again(); // After the rows it belongs to.
      if(event.kind==='idle' || event.kind==='closed' || event.kind==='ready' && !event.busy) tellTurn();
      // A routine run stays open until its first turn ends.
      if(thread.routine && (event.kind==='idle' || event.kind==='closed')) {thread.routine=false;thread.holds--;}
      if(event.kind==='closed') release(thread);
      else if(event.kind==='idle') retire(thread);
    };
    const runtimeDeps: HarnessDeps = {home,openDurable,openCursor,openOpencode,openClaude,openCodex,openAntigravity,cursorAuth,login,models:(id: string)=>Effect.runPromise(listHarnessModels(id,pickerDeps).pipe(Effect.provide(ProvidersLive))),format:{message,text,tool,result,tokens,model}};
    thread.opening=openHarness(dir,thread,emit,launch,seed,harness,runtimeDeps).then(runtime=>Object.assign(thread,runtime));
    return thread;
  }
  // A parent holds a reference while collecting the exact submission's answer.
  // Changing the selected view never changes who receives that answer.
  const acquire=(cwd: string, session: string, seed: HarnessSeed | undefined, harness: string | undefined, approvals?: string)=>Effect.gen(function*() {
    if(!/^[a-f0-9-]{36}$/.test(session)) return yield* fail('Invalid session');
    // A background run can finish just as it is reopened. Wait for its
    // single-writer lock to be released before creating a replacement.
    const closing=threads.get(session)?.closing;
    if(closing) yield* attempt(()=>closing);
    if(disconnected) return yield* fail('Bridge disconnected');
    let thread: BridgeThread | null | undefined = threads.get(session);
    if(thread && thread.cwd!==cwd) return yield* fail('Session already open in another workspace.');
    // Each harness has its own runtime and history, so switching replaces it.
    if(thread && HARNESSES.has(harness as string) && thread.harness!==harness) {
      if(thread.holds || thread.isBusy()) return yield* fail('Wait for the thread to finish before changing the harness.');
      const old=thread;
      yield* attempt(()=>release(old));
      if(disconnected) return yield* fail('Bridge disconnected');
      thread=null;
    }
    const acquired=thread || (yield* attemptSync(()=>createThread(cwd,session,seed,harness,approvals)));
    acquired.holds++;
    yield* attempt(()=>acquired.opening).pipe(Effect.onError(()=>Effect.sync(()=>{threads.delete(session);})));
    if(acquired.closing) return yield* fail('Thread closed');
    return acquired;
  });
  const command=(thread: BridgeThread, req: BridgeRequest)=>Effect.gen(function*() {
    if(req.type==='prompt' && !req.compact && !thread.isBusy()) {
      const news=yield* thread.turns.begin(visibleText(req.message || ''));
      if(news) req={...req,message:(req.message || '')+hiddenNote(news)};
    }
    return yield* attempt(()=>thread.command(req));
  });
  const open=({cwd,session,epoch,harness,model,approvals}: BridgeRequest)=>Effect.gen(function*() {
    const thread=yield* acquire(yield* folder(cwd!),session!,undefined,harness,approvals);
    const previous=selected;
    selected=thread;thread.holds--;
    if(previous && previous!==thread) {previous.past.clear();retire(previous);}
    thread.epoch=epoch;
    if(model) yield* command(thread,{type:'set_model',provider:model.provider,modelId:model.id});
    yield* attempt(()=>thread.replay());
    saveCodeCache();
  });
  // A scheduled prompt in a new thread. Nothing selects or replays it.
  const runRoutine=({cwd,session,harness,model,level,approvals,unattended,message}: BridgeRequest)=>Effect.gen(function*() {
    const thread=yield* acquire(yield* folder(cwd!),session!,undefined,harness,approvals);
    yield* Effect.gen(function*() {
      thread.autoDeny=unattended==='deny';
      if(model) yield* command(thread,{type:'set_model',provider:model.provider,modelId:model.id});
      // The level is a preference: a model that no longer offers it still runs.
      if(level) yield* Effect.ignore(command(thread,{type:'set_thinking_level',level}));
      thread.routine=true;
      yield* command(thread,{type:'prompt',message});
    }).pipe(Effect.onError(()=>Effect.sync(()=>{thread.routine=false;thread.holds--;retire(thread);})));
  });
  // With `wait`, resolves to the child's final report. Without it, once the child has started.
  const launchEffect=(info: SubagentChild, task: string, wait?: {signal?: AbortSignal})=>Effect.gen(function*() {
    const {session,cwd,harness}=info;
    const child=yield* acquire(cwd,session,{info},harness);
    child.autoDeny=threads.get(info.parent)?.autoDeny;
    return yield* Effect.gen(function*() {
      yield* attemptSync(()=>wait?.signal?.throwIfAborted());
      const submission=yield* attempt(()=>child.startTask(task));
      send({kind:'subagent',thread:info,busy:child.isBusy()});
      if(wait) return yield* attempt(()=>untilAborted(child.report(submission),wait.signal));
      return undefined;
    }).pipe(Effect.ensuring(Effect.sync(()=>{child.holds--;retire(child);})));
  });
  function launch(info: SubagentChild, task: string, wait?: {signal?: AbortSignal}): Promise<string | undefined> {
    return Effect.runPromise(launchEffect(info,task,wait));
  }
  const api: ThreadsApi = {
    pickerDeps,
    selected: ()=>selected,
    deselect: ()=>{selected=null;},
    get: session=>threads.get(session),
    all: ()=>[...threads.values()],
    suggest: on=>{suggestions=on;},
    command, open, runRoutine, retire, release,
    disconnect: ()=>{disconnected=true;},
  };
  return api;
});
export const threadsLayer = (projectsRoot: string) => Layer.effect(Threads, makeThreads(projectsRoot));

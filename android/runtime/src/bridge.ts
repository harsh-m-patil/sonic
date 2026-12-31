'use strict';
// Run from the APK by runtime-loader.cjs. Secrets arrive on stdin.
// Only the bundled APK runtime owns embedded mode; Termux profiles may export SONIC_*.
import {harnessStatus, listHarnessModels, openHarness, preloadHarness, ProvidersLive} from './agents.ts';
import {listAntigravityModels, openAntigravity} from './antigravity.ts';
import {createAgyAuth} from './antigravity-runtime.ts';
import {listClaudeModels, openClaude} from './claude.ts';
import {claudeSetup, moveSonicHome} from './claude-sdk.ts';
import {openCodex} from './codex.ts';
import {createCodexAuth, listCodexModels} from './codex-runtime.ts';
import {findFiles, listOffers, visibleText, withSkills} from './composer.ts';
import {listCursorModels, openCursor} from './cursor.ts';
import {createCursorAuth} from './cursor-auth.ts';
import {loadCursorSdkEffect} from './cursor-sdk.ts';
import {listPiModels, openDurable} from './durable.ts';
import {githubAccount} from './github.ts';
import {githubAnswer} from './github-cache.ts';
import {agentsOff, changeMode, enabledHarnesses, HARNESSES, loadAgentsOff, saveAgentsOff} from './harness.ts';
import {reportLimits} from './limits.ts';
import {listOpencodeModelsEffect, openOpencode} from './opencode.ts';
import {acquireOpencodeRuntime, opencodeRuntimeStatus, releaseOpencodeRuntime} from './opencode-runtime.ts';
import {providerAccounts} from './providers.ts';
import {loadRender, previewDone, previews} from './renders.ts';
import {bin, createHash, embedded, execFile, fs, home, net, path, projects, randomUUID, run, spawn} from './runtime-prelude.ts';
import {anyObject, attempt, attemptSync, decodeJson, enableCodeCache, fail, saveCodeCache, setupProgress, type SonicError, streamOf, trapped} from './sonic-path.ts';
import {subagentTitle, untilAborted} from './subagent.ts';
import {openTerminals} from './terminal.ts';
import {usageReport} from './usage.ts';

// JSONL splits on LF only. Avoid splitting Unicode line separators in prompts/output.
export async function* lines(stream: import('node:stream').Readable): AsyncGenerator<string, void> {
  let rest = '';
  stream.setEncoding('utf8');
  for await (const chunk of stream as AsyncIterable<string>) {
    const parts = (chunk as string).split('\n');
    parts[0] = rest + parts[0];
    rest = parts.pop() as string;
    for (const line of parts) yield line;
  }
}
export const folder = (input: string) => Effect.gen(function*() {
  const expanded = input === '~' ? projects : input.startsWith('~/') ? path.join(projects, input.slice(2)) : input;
  const cwd = embedded ? (yield* inside(projects,expanded)) : fs.realpathSync(path.resolve(home, expanded));
  if (!fs.statSync(cwd).isDirectory()) return yield* fail('Not a directory');
  return cwd;
}).pipe(trapped);
const browse = (input: string) => Effect.gen(function*() {
  const cwd = yield* folder(input);
  const entries = fs.readdirSync(cwd, {withFileTypes:true}).filter(d => !d.name.startsWith('.'));
  // A link counts when it leads to a folder that may be opened.
  const shown = yield* Effect.filter(entries, d => d.isDirectory() ? Effect.succeed(true) :
    !d.isSymbolicLink() ? Effect.succeed(false) :
    folder(path.join(cwd,d.name)).pipe(Effect.as(true), Effect.orElseSucceed(() => false)));
  const names = shown.map(d => d.name).sort((a,b) => a.localeCompare(b));
  return {cwd,home:projects,parent:embedded && cwd===projects?cwd:path.dirname(cwd),names:names.slice(0,500),more:names.length>500};
}).pipe(trapped);

// Don't let local Git config rewrite the URL, supply credentials, run hooks or
// install filters. Keep only the native runtime and certificate search paths.
const setupGit = (cwd: string, url: string | undefined) => Effect.callback<void, SonicError>(resume => {
  const env: NodeJS.ProcessEnv = {HOME:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CEILING_DIRECTORIES:projects,
    GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'https'};
  for(const name of ['PATH','PREFIX','TMPDIR','LD_LIBRARY_PATH','LD_PRELOAD','GIT_EXEC_PATH','GIT_SSL_CAINFO','SSL_CERT_FILE','SSL_CERT_DIR'])
    if(process.env[name]) env[name]=process.env[name];
  const args=url ? ['-c','credential.helper=','-c','http.followRedirects=false','clone','--template=','--depth=1','--single-branch','--no-tags','--',url,'.'] :
    ['init','--template=','.'];
  const child=spawn(path.join(bin,'git'),args,{cwd,env,stdio:'ignore',detached:true});
  // Stop the HTTPS helper too, not just its parent.
  const stop=()=>{try {process.kill(-child.pid!,'SIGKILL');} catch {}};
  child.once('error',()=>resume(fail('Could not start Git.')));
  child.once('exit',code=>resume(code===0 ? Effect.void :
    fail(url?'Clone failed. Check your connection and that the GitHub repository is public.':'Could not initialize Git.')));
  return Effect.sync(stop);
}).pipe(Effect.timeoutOrElse({duration:'1 minute',orElse:()=>fail('Git timed out.')}));
const createProjectEffect = ({name,url}: {name?: unknown; url?: unknown}) => Effect.gen(function*() {
  if(typeof name!=='string' || !/^[\p{L}\p{N}_][\p{L}\p{M}\p{N} _.-]{0,79}$/u.test(name) || /[ .]$/.test(name))
    return yield* fail('Use a project name of 1–80 letters, numbers, spaces, dots, underscores or hyphens.');
  if(url!=null && url!=='' && (typeof url!=='string' || !/^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,104}\/?$/i.test(url) || /\/\.{1,2}\/?$/.test(url)))
    return yield* fail('Use a public HTTPS GitHub URL: https://github.com/owner/repository');
  const cwd=path.join(yield* folder('~'),name);
  // Reserve the destination atomically, including against dangling symlinks.
  yield* attemptSync(()=>fs.mkdirSync(cwd,{mode:0o700})).pipe(
    Effect.catch(err=>(err as BridgeProcessError).code==='EEXIST' ? fail('A project with this name already exists.') : Effect.fail(err)));
  yield* setupGit(cwd,url as string | undefined).pipe(
    Effect.onError(()=>Effect.ignore(attemptSync(()=>fs.rmdirSync(cwd))))); // Only undo an empty reservation.
  return {cwd};
});

const formats: Record<string, string> = {'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp',
  '.bmp':'image/bmp','.svg':'image/svg+xml','.md':'markdown','.markdown':'markdown','.html':'html','.htm':'html'};
export const formatOf=(file: string) => formats[path.extname(file).toLowerCase()];
const inside = (cwd: string, file: string) => Effect.gen(function*() {
  const target=fs.realpathSync(path.resolve(cwd,file));
  const relative=path.relative(cwd,target);
  if(relative==='..' || relative.startsWith('../')) return yield* fail('Outside this workspace.');
  return target;
}).pipe(trapped);
const resolvePath = (cwd: string, file: string, allowOutsideWorkspace: boolean) => Effect.gen(function*() {
  const target=fs.realpathSync(path.isAbsolute(file)?file:path.resolve(cwd,file));
  if(allowOutsideWorkspace) return target;
  const relative=path.relative(cwd,target);
  if(relative==='..' || relative.startsWith('../')) return yield* fail('Outside this workspace.');
  return target;
}).pipe(trapped);
export const readLocal = (cwd: string, file: string, limit: number, allowOutsideWorkspace = false) => Effect.gen(function*() {
  const fd=fs.openSync((yield* resolvePath(cwd,file,allowOutsideWorkspace)),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()) throw Error('Not a regular file.');
    if(stat.size>limit) throw Error(`Preview limit: ${limit/1024} KB.`);
    const buffer=Buffer.alloc(stat.size);
    const count=fs.readSync(fd,buffer,0,stat.size,0);
    return buffer.subarray(0,count);
  } finally {fs.closeSync(fd);}
}).pipe(trapped);
// Every file in the project, for the Files tree. Ignored files are listed too, as that is
// where agents often leave what they make. Hidden files and installed dependencies are not.
const listedFiles=20000;
const artifactsEffect = (cwd: string) => Effect.gen(function*() {
  const names: string[]=[],folders=[''];
  // Nearest first, so what gets cut off is deepest.
  for(let i=0;i<folders.length && names.length<=listedFiles;i++) {
    const read=attempt(()=>fs.promises.readdir(path.join(cwd,folders[i]),{withFileTypes:true}));
    // Only the project itself has to be readable.
    const entries=yield* i ? read.pipe(Effect.orElseSucceed((): import('node:fs').Dirent[]=>[])) : read;
    for(const entry of entries) {
      const name=path.join(folders[i],entry.name);
      if(entry.name.startsWith('.') || entry.name==='node_modules') continue;
      if(entry.isDirectory()) folders.push(name);else if(entry.isFile()) names.push(name);
    }
  }
  return {paths:names.slice(0,listedFiles).sort(),truncated:names.length>listedFiles};
});
const artifact = (cwd: string, file: string) => Effect.gen(function*() {
  const format=formatOf(file);
  if(!format) return yield* fail('Unsupported file type.');
  const image=format.startsWith('image/');
  const data=yield* readLocal(cwd,file,image?3*1024*1024:256*1024,image);
  return {path:file,name:path.basename(file),format,body:data.toString(image?'base64':'utf8')};
}).pipe(trapped);

export function git(cwd: string, ...args: string[]): Promise<string> {
  const opts={cwd,maxBuffer:2*1024*1024,timeout:12000,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}};
  return Effect.runPromise(attempt(()=>run(path.join(bin,'git'),['--no-pager','--literal-pathspecs','-c','core.fsmonitor=false',...args],opts)).pipe(
    Effect.map(({stdout})=>stdout as string),
    Effect.catch((err: BridgeProcessError)=>err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? fail('Git output exceeds 2 MB.') :
      fail(err.stderr?.trim() || err.message,err))));
}
const changesEffect = (cwd: string) => Effect.gen(function*() {
  // Porcelain -z paths are repo-relative, even when opening a subfolder.
  const [status,prefix]=yield* Effect.all([attempt(()=>git(cwd,'status','--porcelain=v1','-zb','-uall','--','.')),
    attempt(()=>git(cwd,'rev-parse','--show-prefix'))],{concurrency:'unbounded'});
  const rows=status.split('\0'), branch=rows[0].replace(/^## /,''), files: BridgeChangeFile[]=[];
  const relative=(name: string) => path.relative('/'+prefix.slice(0,-1),'/'+name);
  for(let i=1;rows[i];i++) {
    const line=rows[i], index=line[0], work=line[1];
    const file: BridgeChangeFile={index,work,path:relative(line.slice(3))};
    if(/[RC]/.test(line.slice(0,2))) file.old=relative(rows[++i]);
    files.push(file);
  }
  return {branch,files};
});
export function changes(cwd: string) {
  return Effect.runPromise(changesEffect(cwd));
}
const editorLimit=512*1024;
const versionOf=(data: Buffer): string => createHash('sha256').update(data).digest('hex');
// A file for the editor, with its last committed text to compare against.
// `base` is null outside a Git repository. `old` is the name before a rename.
const openFileEffect = (cwd: string, {path:name,old}: {path?: unknown; old?: unknown}) => Effect.gen(function*() {
  if(typeof name!=='string' || !name || old!=null && typeof old!=='string') return yield* fail('Choose a file.');
  let file = path.relative(cwd,path.resolve(cwd,name));
  if(file==='..' || file.startsWith('../')) return yield* fail('Outside this workspace.');
  const data: Buffer | null = yield* Effect.gen(function*() {
    file=path.relative(cwd,yield* inside(cwd,name));
    return yield* readLocal(cwd,file,editorLimit);
  }).pipe(
    Effect.catch(err=>(err as BridgeProcessError).code==='ENOENT' ? Effect.succeed(null) : Effect.fail(err)));
  const base: string | null = yield* attempt(()=>git(cwd,'show',`HEAD:./${old || file}`)).pipe(Effect.catch(err=>
    /exceeds/.test(err.message) ? Effect.fail(err) : Effect.succeed(/not a git repository/i.test(err.message) ? null : '')));
  if(data===null && !base) return yield* fail('This file no longer exists.');
  const body=data===null?base!:data.toString();
  if(body.includes('\0') || base?.includes('\0')) return yield* fail('Binary files can’t be shown here.');
  if((base?.length as number)>editorLimit) return yield* fail(`Preview limit: ${editorLimit/1024} KB.`);
  // Saving would damage text that doesn't survive being decoded.
  const locked=data===null?'This file was deleted.':Buffer.from(body).equals(data)?'':'Only UTF-8 files can be edited.';
  return {path:file,body,base,removed:data===null,locked,version:data && versionOf(data)};
});
const savePath = (cwd: string, name: string) => Effect.gen(function*() {
  const resolved=path.resolve(cwd,name),parent=path.dirname(resolved);
  const parentReal=fs.realpathSync(parent);
  const relative=path.relative(cwd,parentReal);
  if(relative==='..' || relative.startsWith('../')) return yield* fail('Outside this workspace.');
  return resolved;
}).pipe(trapped);
// Replace the file in one step, and only if it is still the version that was opened.
const saveFile = (cwd: string, {path:name,body,version,force}: {path?: unknown; body?: unknown; version?: unknown; force?: unknown}) => Effect.gen(function*() {
  if(typeof name!=='string' || typeof body!=='string') return yield* fail('Nothing to save.');
  const bytes=Buffer.from(body);
  if(bytes.length>editorLimit) return yield* fail(`Files over ${editorLimit/1024} KB can’t be saved here.`);
  // A file that has gone is only written again when asked to.
  const found = yield* inside(cwd,name).pipe(
    Effect.flatMap(target=>attemptSync(()=>({target,stat:fs.lstatSync(target)}))),
    Effect.catch(err=>(err as BridgeProcessError).code==='ENOENT' ? Effect.succeed(null) : Effect.fail(err)));
  if(!found && !force) return {conflict:true};
  const target=found ? found.target : yield* savePath(cwd,name), stat=found?.stat;
  if(stat && !stat.isFile()) return yield* fail('Not a regular file.');
  if(stat && !force && versionOf(fs.readFileSync(target))!==version) return {conflict:true};
  const mode=stat?stat.mode & 0o7777:0o644;
  if(stat) fs.accessSync(target,fs.constants.W_OK);
  const temp=path.join(path.dirname(target),`.${randomUUID()}.sonic`);
  yield* Effect.acquireUseRelease(
    attemptSync(()=>fs.openSync(temp,'wx',0o600)),
    fd=>attemptSync(()=>{fs.writeFileSync(fd,bytes);fs.fchmodSync(fd,mode);fs.fsyncSync(fd);}),
    fd=>Effect.sync(()=>fs.closeSync(fd)),
  ).pipe(
    Effect.andThen(attemptSync(()=>fs.renameSync(temp,target))),
    Effect.onError(()=>Effect.sync(()=>fs.rmSync(temp,{force:true}))),
  );
  return {version:versionOf(bytes)};
}).pipe(trapped);

export function text(content: string | BridgeBlock[] | undefined): string {
  return typeof content==='string' ? content : (content||[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
}
export function tool(id: string | undefined, name: string, args: BridgeToolArgs | undefined): SonicEvent {
  if(/^(subagent|html_)/.test(args?.toolName as string)) ({toolName:name,args}=args as {toolName: string; args: BridgeToolArgs}); // Cursor's wrapper.
  name=name.replace(/^(mcp__sonic__|sonic_[0-9a-f]{8}_)/,'');
  const tasks=name==='subagent' && Array.isArray(args?.tasks) ? (args!.tasks as SubagentTask[]).map(t=>({title:subagentTitle(t?.task ?? t),harness:t?.harness})) : undefined;
  const label=tasks ? tasks.map(t=>t.title).join(' · ') : name==='html_render' ? args?.title :
    args?.command || (args?.pattern ? args.pattern+(args.path?' in '+args.path:'') : args?.path || args?.harness);
  // Some harnesses describe a command in a few plain words.
  const title=args?.command && typeof args.description==='string' ? args.description.trim().slice(0,200) : '';
  return {kind:'tool',id,name,label:String(label || '').slice(0,2000),tasks,...(title && {title})};
}
export function result(id: string | undefined, r: {content?: string | BridgeBlock[]} | undefined, failed: boolean | undefined): SonicEvent {
  return {kind:'result',id,failed,body:text(r?.content).slice(0,32000)};
}
export const maxImageChars=4*Math.ceil(1024*1024/3);
function validImage(image: BridgeBlock | undefined): boolean {
  return image?.type==='image' && ['image/jpeg','image/png','image/webp','image/gif'].includes(image.mimeType as string) &&
    typeof image.data==='string' && image.data.length>0 && image.data.length<=maxImageChars &&
    Buffer.byteLength(image.data,'base64')<=1024*1024 &&
    image.data.length%4===0 && /^[A-Za-z0-9+/]+={0,2}$/.test(image.data);
}
// Count provider-reported usage, including cache reads and writes. Never
// estimate from text: images, reasoning and tool calls can all consume tokens.
export function tokens(m: BridgeMessage): number {
  if(m.role!=='assistant' || !m.usage) return 0;
  const {totalTokens,input=0,output=0,cacheRead=0,cacheWrite=0}=m.usage;
  const count=totalTokens || input+output+cacheRead+cacheWrite;
  return Number.isSafeInteger(count) && count>0 ? count : 0;
}
// Most harness histories keep only an image count, so Sonic keeps the images:
// each file once by hash, and per thread which message had which.
type StoredImage = NonNullable<BridgeRequest['images']>[number];
const imageDir=path.join(home,'.pi','pocket','images');
const storeImage = (image: StoredImage) => attemptSync(() => {
  const name=createHash('sha256').update(image.data!).digest('hex')+'.'+image.mimeType!.slice(6);
  fs.mkdirSync(imageDir,{recursive:true,mode:0o700});
  try {fs.writeFileSync(path.join(imageDir,name),Buffer.from(image.data!,'base64'),{flag:'wx',mode:0o600});}
  catch(err) {if((err as BridgeProcessError).code!=='EEXIST') throw err;}
  return name;
});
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
export function message(m: BridgeMessage, history = false): SonicEvent[] {
  if(m.role==='user') {
    const row: SonicEvent={kind:'user',body:text(m.content),timestamp:m.timestamp,history};
    const images=Array.isArray(m.content) ? m.content.filter(b=>b.type==='image') : [];
    if(images.length) {
      row.imageCount=images.length;
      if(images.length<=3 && images.every(validImage)) row.images=images;
    }
    return [row];
  }
  if(m.role==='assistant') {
    const records: SonicEvent[]=[{kind:'answer',body:text(m.content),timestamp:m.timestamp,error:m.errorMessage,history,tokens:history?0:tokens(m)}];
    for(const b of m.content as BridgeBlock[]) if(b.type==='toolCall') records.push(tool(b.id,b.name!,b.arguments));
    return records;
  }
  if(m.role==='toolResult') return [result(m.toolCallId,m,m.isError)];
  if(history && m.role==='bashExecution') return [{kind:'notice',body:`$ ${m.command}\n${m.output}`}];
  return [];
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
    if(event.kind==='delta' && waiting?.epoch===event.epoch) {waiting!.body+=event.body as string;return;}
    flush();
    if(event.kind!=='delta') return send(event);
    waiting={...event} as SonicEvent & {body: string};timer=setTimeout(flush,wait);
  };
}
export const model=(m: BridgeRawModel | undefined) => m && ({id:m.id,name:m.name,provider:m.provider,vision:m.input?.includes('image')});
const commands=new Set<string>(['prompt','steer','abort','decision','subagent','get_state','get_available_models','set_model','get_available_thinking_levels','set_thinking_level',
  'cursor_auth_start','cursor_auth_cancel','cursor_auth_status','cursor_auth_logout']);
// One connection to the app: reads its requests until it goes away.
const serve = Effect.gen(function*() {
  if(!embedded) {
    try {moveSonicHome();} catch(err) {console.error((err as Error).message);} // The old folder still works for Pi.
  }
  enableCodeCache();
  if(!embedded) yield* loadAgentsOff();
  const cursorAuth = createCursorAuth();
  const agyAuth = createAgyAuth();
  // Sign-in finishes later, when the browser comes back.
  const codexAuth = createCodexAuth(result=>send({kind:'codex_auth',action:'done',...result}));
  const handshake = yield* Effect.forkChild(Effect.sync(()=>process.exit(1)).pipe(Effect.delay('15 seconds')),{startImmediately:true});
  const control=lines(process.stdin);
  const {value:pair}=yield* attempt(()=>control.next());
  const [hello,reply,encoded]=(pair as string).trim().split(' ');
  if(![hello,reply].every(x=>/^[0-9a-f]{64}$/.test(x))) return yield* fail('Bad handshake');
  const login=embedded ? providerAccounts(encoded,control) : undefined;
  if(embedded) {
    fs.mkdirSync(projects,{recursive:true,mode:0o700});
    yield* folder('~'); // Reject a substituted Projects symlink before advertising it.
  }
  const socket=net.createConnection({host:'127.0.0.1',port:Number(process.argv.at(-1))});
  socket.setNoDelay(true);
  const input=lines(socket);
  socket.write(hello+'\n');
  if((yield* attempt(()=>input.next())).value!==reply) {yield* Fiber.interrupt(handshake);login?.close();socket.destroy();return;}
  yield* Fiber.interrupt(handshake);
  // Only the selected view accepts commands, except answers to approvals. Other
  // running sessions retain their own harness and approval gate, but don't stream
  // transcripts to Android.
  const threads = new Map<string | undefined, BridgeThread>();
  let selected: BridgeThread | null | undefined, disconnected=false, suggestions=true;
  const send=(obj: SonicEvent) => !socket.destroyed && socket.write(JSON.stringify(obj)+'\n');
  // Keeps serving requests while the work runs.
  const background=<A>(work: Effect.Effect<A, unknown>, done: (value: A)=>unknown, failed: (error: Error)=>unknown)=>
    Effect.forkDetach(work.pipe(
      Effect.flatMap(value=>attemptSync(()=>done(value))),
      Effect.catchCause(cause=>Effect.sync(()=>{failed(Cause.squash(cause) as Error);})),
    ),{startImmediately:true});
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
      runtime=>listOpencodeModelsEffect(runtime,projects),
      ()=>Effect.sync(releaseOpencodeRuntime),
    )),
    listClaudeModels:()=>listClaudeModels(projects),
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
    const emit=(event: SonicEvent) => {
      if(threads.get(session)!==thread || thread.closing) return;
      // An unattended run answers for the user, after the harness has finished asking.
      if(event.kind==='approval' && thread.autoDeny) {
        const request=event.id as string;
        setImmediate(()=>thread.command({type:'decision',request,value:'Deny'}).catch((err: Error)=>console.error(err.message)));
        return;
      }
      const hidden=thread!==selected;
      if(event.kind==='user' && event.body) event={...event,body:visibleText(event.body as string)};
      event=keepImages(event);
      if(event.kind==='state') event={...event,approvals:thread.mode};
      if(!hidden || ['approval','idle','closed'].includes(event.kind))
        forward({...event,session,epoch:thread.epoch});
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
  const command=(thread: BridgeThread, req: BridgeRequest)=>attempt(()=>thread.command(req));
  const open=({cwd,session,epoch,harness,model,approvals}: BridgeRequest)=>Effect.gen(function*() {
    const thread=yield* acquire(yield* folder(cwd!),session!,undefined,harness,approvals);
    const previous=selected;
    selected=thread;thread.holds--;
    if(previous && previous!==thread) retire(previous);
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
  const terminals=openTerminals(send);
  previews.send=send;
  setupProgress.send=(harness, data)=>send({kind:'harness_progress',harness,...data});
  // Loading an SDK holds up everything else, so checking on the agents waits until the
  // first thread has opened and had a moment to start its task, or until none opens.
  const quiet=Deferred.makeUnsafe<void>();
  let quietTimer: Fiber.Fiber<boolean> | undefined;
  const quietAfter=(wait: number)=>{
    quietTimer?.interruptUnsafe();
    quietTimer=Effect.runFork(Deferred.succeed(quiet,undefined).pipe(Effect.delay(wait)));
  };
  quietAfter(300);

  const handle=(req: BridgeRequest)=>{
    const {type,epoch,id,session}=req, child=selected;
    const failed=(err: unknown)=>send({kind:'error',command:type,id,epoch,session,error:(err as Error).message});
    const respond=(data: object)=>send({kind:type,id,epoch,session,...data});
    const answer=(work: Effect.Effect<object, unknown>)=>background(work,respond,failed);
    // A sign-in names the action it failed at.
    const signIn=(work: Promise<object>)=>background(attempt(()=>work),data=>respond({action:req.action,...data}),
      err=>send({kind:'error',command:type,action:req.action,error:err.message}));
    return Effect.gen(function*() {
      if(type==='browse') send({kind:'folders',id,...(yield* browse(req.path!))});
      else if(type==='store_image') {if(validImage(req.image)) yield* storeImage(req.image!);}
      else if(type==='render') send({kind:type,id,html:(yield* loadRender(req.render))});
      else if(type==='html_previewed') previewDone(req as unknown as PreviewResult);
      else if(type==='createProject') yield* background(createProjectEffect(req),data=>send({kind:type,id,...data}),failed);
      else if(type==='open') {
        quietTimer?.interruptUnsafe();
        yield* open(req).pipe(Effect.ensuring(Effect.sync(()=>quietAfter(1000))));
      }
      else if(type==='agents_off') {
        if(embedded) return; // Pi is its only agent.
        yield* saveAgentsOff(req.off);
        // A running task finishes first. Its thread closes after that.
        for(const thread of threads.values()) if(agentsOff.has(thread.harness)) retire(thread);
      }
      // Opening a thread reports what's wrong.
      else if(type==='preload') yield* background(preloadHarness(req.harness).pipe(Effect.provide(ProvidersLive)),()=>{},()=>{});
      else if(type==='suggestions') suggestions=req.on!==false;
      else if(type==='routine') yield* background(runRoutine(req),()=>{},err=>send({kind:'error',command:'prompt',session,error:err.message}));
      else if(type==='release') {
        // An archived thread gives up its idle session.
        if(child && child.session===session) {selected=null;retire(child);}
      }
      else if(type==='harness_models') {
        const {harness}=req;
        yield* background(listHarnessModels(harness!,pickerDeps).pipe(Effect.provide(ProvidersLive)),models=>respond({harness,models}),
          err=>send({kind:'error',command:type,id,epoch,session,harness,error:err.message}));
      }
      else if(type==='harness_status') {
        // Each answers on its own, so a slow agent doesn't hold back the rest.
        const logged=(work: Effect.Effect<unknown, Error>)=>work.pipe(Effect.catch(err=>Effect.sync(()=>console.error(err.message))));
        yield* Effect.forkDetach(Deferred.await(quiet).pipe(Effect.andThen(Effect.suspend(()=>{
          const checks=enabledHarnesses().map(harness=>attempt(()=>harnessStatus(harness,{login,cursorAuth,models:id=>Effect.runPromise(listHarnessModels(id,pickerDeps).pipe(Effect.provide(ProvidersLive)))})).pipe(
            Effect.map(state=>respond({harness,state}))));
          if(!agentsOff.has('cursor')) checks.push(cursorAuth.view.pipe(Effect.map(cursor=>send({kind:'cursor_auth_status',cursor}))));
          return Effect.all(checks.map(logged),{concurrency:'unbounded',discard:true});
        })),Effect.andThen(Effect.sync(saveCodeCache))),{startImmediately:true});
      }
      else if(!embedded && terminals.handles(type)) terminals.request(req);
      else if(type==='usage') yield* answer(usageReport(req));
      else if(type==='limits') {
        const off=[...agentsOff,...req.off || []];
        const cursor=off.includes('cursor') ? Effect.succeed({}) : cursorAuth.view.pipe(Effect.orElseSucceed(()=>({})));
        yield* background(cursor.pipe(Effect.flatMap(cursor=>reportLimits({login,cursor,off,fresh:req.fresh},respond).pipe(Effect.provide(ProvidersLive)))),()=>{},failed);
      }
      else if(type==='github_account') yield* background(githubAccount(req),data=>respond({action:req.action,...data}),
        err=>send({kind:'error',command:type,id,action:req.action,source:(err as {source?: string}).source,error:err.message}));
      // Sign-in downloads agy the first time, then waits for Google.
      else if(type==='agy_auth') yield* signIn(agyAuth(req));
      else if(type==='codex_auth') yield* signIn(codexAuth(req));
      else if(type==='claude_setup') yield* background(
        attempt(()=>claudeSetup(req,(stage: string, percent?: number, detail?: string)=>send({kind:type,stage,percent,detail}))),
        status=>respond({action:req.action,status}),err=>send({kind:'error',command:type,action:req.action,error:err.message}));
      // Sign-in waits minutes for the browser. Keep serving requests,
      // including the one that cancels it.
      else if(type==='cursor_auth_start') yield* answer(cursorAuth.startLogin((event: SonicEvent)=>send({...event})).pipe(
        Effect.map(cursor=>({cursor}))));
      else if(type==='cursor_auth_cancel') respond({cursor:yield* cursorAuth.cancelLogin(req.flowId)});
      else if(type==='cursor_auth_status') respond({cursor:yield* cursorAuth.view});
      else if(type==='cursor_auth_logout') respond({cursor:yield* cursorAuth.logout});
      // The Inbox answers approvals without opening their thread. The harness
      // rejects an answer whose request isn't the one it is waiting on.
      else if(type==='decision' && session!==child?.session && threads.has(session)) {
        const thread=threads.get(session)!;
        yield* attempt(()=>thread.opening);
        yield* command(thread,req);
      }
      else if(!child || child.epoch!==epoch || (session!=null && session!==child.session)) return yield* fail('Open a project first.');
      else if(type==='set_approvals') {
        yield* changeMode(child.dir,child,req.mode);
        yield* command(child,{type:'get_state'});
      }
      else if(type==='context') yield* answer(attempt(()=>child.context(!!req.passive)));
      else if(type==='commands') yield* answer(listOffers(child));
      else if(type==='files') yield* answer(findFiles(child,req.query));
      else if(type==='changes') yield* answer(changesEffect(child.cwd));
      else if(type==='github') yield* background(githubAnswer(child,req,respond),()=>{},failed);
      else if(type==='file') yield* answer(openFileEffect(child.cwd,req));
      else if(type==='save_file') respond((yield* saveFile(child.cwd,req)));
      else if(type==='artifacts') yield* answer(artifactsEffect(child.cwd));
      else if(type==='artifact') respond((yield* artifact(child.cwd,req.path!)));
      else if(commands.has(type)) {
        if((type==='prompt' || type==='steer') && req.images!=null &&
           (!Array.isArray(req.images) || req.images.length>3 || !req.images.every(validImage)))
          return yield* fail('Use up to three PNG, JPEG, WebP or GIF images, 1 MiB each.');
        // Once the user joins in, they answer approvals themselves.
        if(type==='prompt' || type==='steer') child.autoDeny=false;
        if(req.skills && (type==='prompt' || type==='steer')) req.message=yield* withSkills(child,req.message!,req.skills);
        // Preparing a subagent can start another harness. Keep serving requests.
        if(type==='subagent') yield* background(command(child,req),()=>{},failed);
        else yield* command(child,req);
      } else return yield* fail('Unknown request');
    }).pipe(Effect.catchCause(cause=>Effect.sync(()=>{failed(Cause.squash(cause));})));
  };

  send({kind:'connected',home:projects,opencode:opencodeRuntimeStatus()});
  const shutDown=Effect.suspend(()=>{
    disconnected=true;quietTimer?.interruptUnsafe();codexAuth.close();terminals.close();socket.destroy();login?.close();
    return Effect.forEach([...threads.values()],thread=>attempt(()=>release(thread)),{concurrency:'unbounded',discard:true});
  }).pipe(Effect.orDie,Effect.ensuring(Effect.sync(releaseOpencodeRuntime)));
  // Requests are handled in order. Only a line that isn't JSON ends the connection.
  yield* streamOf(input).pipe(
    // Each handler checks the fields it uses.
    Stream.mapEffect(raw=>decodeJson(anyObject())(raw).pipe(Effect.map(request=>request as unknown as BridgeRequest))),
    Stream.runForEach(handle),
    Effect.ensuring(shutDown),
  );
});
function main(): Promise<void> {
  return Effect.runPromise(serve);
}
main().catch((err: unknown)=>{console.error((err as Error).message);process.exitCode=1});

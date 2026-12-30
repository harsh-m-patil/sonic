'use strict';
// Run from the APK by runtime-loader.cjs. Secrets arrive on stdin.
// Only the bundled APK runtime owns embedded mode; Termux profiles may export SONIC_*.
if(!process.env.SONIC_RUNTIME) delete process.env.SONIC_EMBEDDED;
const embedded = process.env.SONIC_EMBEDDED==='1';
const home = process.env.HOME!;
const projects = embedded ? path.join(fs.realpathSync(home),'Projects') : home;
const bin = path.join(process.env.PREFIX!,'bin');
const run = (require('node:util') as typeof import('node:util')).promisify(execFile);

// JSONL splits on LF only. Avoid splitting Unicode line separators in prompts/output.
async function* lines(stream: import('node:stream').Readable): AsyncGenerator<string, void> {
  let rest = '';
  stream.setEncoding('utf8');
  for await (const chunk of stream as AsyncIterable<string>) {
    const parts = (chunk as string).split('\n');
    parts[0] = rest + parts[0];
    rest = parts.pop() as string;
    for (const line of parts) yield line;
  }
}
function folder(input: string): string {
  const expanded = input === '~' ? projects : input.startsWith('~/') ? path.join(projects, input.slice(2)) : input;
  const cwd = embedded ? inside(projects,expanded) : fs.realpathSync(path.resolve(home, expanded));
  if (!fs.statSync(cwd).isDirectory()) throw Error('Not a directory');
  return cwd;
}
function browse(input: string) {
  const cwd = folder(input);
  const names = fs.readdirSync(cwd, {withFileTypes:true}).filter(d => {
    if (d.name.startsWith('.')) return false;
    if (d.isDirectory()) return true;
    try { return d.isSymbolicLink() && !!folder(path.join(cwd,d.name)); }
    catch { return false; }
  }).map(d => d.name).sort((a,b) => a.localeCompare(b));
  return {cwd,home:projects,parent:embedded && cwd===projects?cwd:path.dirname(cwd),names:names.slice(0,500),more:names.length>500};
}

// Don't let local Git config rewrite the URL, supply credentials, run hooks or
// install filters. Keep only the native runtime and certificate search paths.
function setupGit(cwd: string, url: string | undefined): Promise<void> {
  const env: NodeJS.ProcessEnv = {HOME:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CEILING_DIRECTORIES:projects,
    GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'https'};
  for(const name of ['PATH','PREFIX','TMPDIR','LD_LIBRARY_PATH','LD_PRELOAD','GIT_EXEC_PATH','GIT_SSL_CAINFO','SSL_CERT_FILE','SSL_CERT_DIR'])
    if(process.env[name]) env[name]=process.env[name];
  const args=url ? ['-c','credential.helper=','-c','http.followRedirects=false','clone','--template=','--depth=1','--single-branch','--no-tags','--',url,'.'] :
    ['init','--template=','.'];
  return new Promise<void>((resolve,reject)=>{
    const child=spawn(path.join(bin,'git'),args,{cwd,env,stdio:'ignore',detached:true});
    const timer=setTimeout(()=>{
      // Stop the HTTPS helper too, not just its parent.
      try {process.kill(-child.pid!,'SIGKILL');} catch {}
      reject(Error('Git timed out.'));
    },60000);
    child.once('error',()=>{clearTimeout(timer);reject(Error('Could not start Git.'));});
    child.once('exit',code=>{
      clearTimeout(timer);
      if(code===0) resolve();
      else reject(Error(url?'Clone failed. Check your connection and that the GitHub repository is public.':'Could not initialize Git.'));
    });
  });
}
async function createProject({name,url}: {name?: unknown; url?: unknown}): Promise<{cwd: string}> {
  if(typeof name!=='string' || !/^[\p{L}\p{N}_][\p{L}\p{M}\p{N} _.-]{0,79}$/u.test(name) || /[ .]$/.test(name))
    throw Error('Use a project name of 1–80 letters, numbers, spaces, dots, underscores or hyphens.');
  if(url!=null && url!=='' && (typeof url!=='string' || !/^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,104}\/?$/i.test(url) || /\/\.{1,2}\/?$/.test(url)))
    throw Error('Use a public HTTPS GitHub URL: https://github.com/owner/repository');
  const cwd=path.join(folder('~'),name);
  // Reserve the destination atomically, including against dangling symlinks.
  try { fs.mkdirSync(cwd,{mode:0o700}); }
  catch(err) { if((err as BridgeProcessError).code==='EEXIST') throw Error('A project with this name already exists.');throw err; }
  try {await setupGit(cwd,url as string | undefined);}
  catch(err) {
    try {fs.rmdirSync(cwd);} catch {} // Only undo an empty reservation.
    throw err;
  }
  return {cwd};
}

const formats: Record<string, string> = {'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp',
  '.bmp':'image/bmp','.svg':'image/svg+xml','.md':'markdown','.markdown':'markdown','.html':'html','.htm':'html'};
const formatOf=(file: string) => formats[path.extname(file).toLowerCase()];
function inside(cwd: string, file: string): string {
  const target=fs.realpathSync(path.resolve(cwd,file));
  const relative=path.relative(cwd,target);
  if(relative==='..' || relative.startsWith('../')) throw Error('Outside this workspace.');
  return target;
}
function resolvePath(cwd: string, file: string, allowOutsideWorkspace: boolean): string {
  const target=fs.realpathSync(path.isAbsolute(file)?file:path.resolve(cwd,file));
  if(allowOutsideWorkspace) return target;
  const relative=path.relative(cwd,target);
  if(relative==='..' || relative.startsWith('../')) throw Error('Outside this workspace.');
  return target;
}
function readLocal(cwd: string, file: string, limit: number, allowOutsideWorkspace = false): Buffer {
  const fd=fs.openSync(resolvePath(cwd,file,allowOutsideWorkspace),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()) throw Error('Not a regular file.');
    if(stat.size>limit) throw Error(`Preview limit: ${limit/1024} KB.`);
    const buffer=Buffer.alloc(stat.size);
    const count=fs.readSync(fd,buffer,0,stat.size,0);
    return buffer.subarray(0,count);
  } finally {fs.closeSync(fd);}
}
// Every file in the project, for the Files tree. Ignored files are listed too, as that is
// where agents often leave what they make. Hidden files and installed dependencies are not.
const listedFiles=20000;
async function artifacts(cwd: string) {
  const names: string[]=[],folders=[''];
  // Nearest first, so what gets cut off is deepest.
  for(let i=0;i<folders.length && names.length<=listedFiles;i++) {
    let entries: import('node:fs').Dirent[];
    try {entries=await fs.promises.readdir(path.join(cwd,folders[i]),{withFileTypes:true});} catch(err) {if(!i) throw err;continue;}
    for(const entry of entries) {
      const name=path.join(folders[i],entry.name);
      if(entry.name.startsWith('.') || entry.name==='node_modules') continue;
      if(entry.isDirectory()) folders.push(name);else if(entry.isFile()) names.push(name);
    }
  }
  return {paths:names.slice(0,listedFiles).sort(),truncated:names.length>listedFiles};
}
function artifact(cwd: string, file: string) {
  const format=formatOf(file);
  if(!format) throw Error('Unsupported file type.');
  const image=format.startsWith('image/');
  const data=readLocal(cwd,file,image?3*1024*1024:256*1024,image);
  return {path:file,name:path.basename(file),format,body:data.toString(image?'base64':'utf8')};
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const opts={cwd,maxBuffer:2*1024*1024,timeout:12000,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}};
  try {
    return (await run(path.join(bin,'git'),['--no-pager','--literal-pathspecs','-c','core.fsmonitor=false',...args],opts)).stdout;
  } catch(err) {
    if((err as BridgeProcessError).code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw Error('Git output exceeds 2 MB.');
    throw Error((err as BridgeProcessError).stderr?.trim() || (err as Error).message);
  }
}
async function changes(cwd: string) {
  // Porcelain -z paths are repo-relative, even when opening a subfolder.
  const [status,prefix]=await Promise.all([git(cwd,'status','--porcelain=v1','-zb','-uall','--','.'),git(cwd,'rev-parse','--show-prefix')]);
  const rows=status.split('\0'), branch=rows[0].replace(/^## /,''), files: BridgeChangeFile[]=[];
  const relative=(name: string) => path.relative('/'+prefix.slice(0,-1),'/'+name);
  for(let i=1;rows[i];i++) {
    const line=rows[i], index=line[0], work=line[1];
    const file: BridgeChangeFile={index,work,path:relative(line.slice(3))};
    if(/[RC]/.test(line.slice(0,2))) file.old=relative(rows[++i]);
    files.push(file);
  }
  return {branch,files};
}
const editorLimit=512*1024;
const versionOf=(data: Buffer): string => createHash('sha256').update(data).digest('hex');
// A file for the editor, with its last committed text to compare against.
// `base` is null outside a Git repository. `old` is the name before a rename.
async function openFile(cwd: string, {path:name,old}: {path?: unknown; old?: unknown}) {
  if(typeof name!=='string' || !name || old!=null && typeof old!=='string') throw Error('Choose a file.');
  let data: Buffer | null = null, file = path.relative(cwd,path.resolve(cwd,name));
  if(file==='..' || file.startsWith('../')) throw Error('Outside this workspace.');
  try {
    file=path.relative(cwd,inside(cwd,name));data=readLocal(cwd,file,editorLimit);
  } catch(err) {if((err as BridgeProcessError).code!=='ENOENT') throw err;}
  let base: string | null = '';
  try {base=await git(cwd,'show',`HEAD:./${old || file}`);}
  catch(err) {
    if(/exceeds/.test((err as Error).message)) throw err;
    if(/not a git repository/i.test((err as Error).message)) base=null;
  }
  if(data===null && !base) throw Error('This file no longer exists.');
  const body=data===null?base!:data.toString();
  if(body.includes('\0') || base?.includes('\0')) throw Error('Binary files can’t be shown here.');
  if((base?.length as number)>editorLimit) throw Error(`Preview limit: ${editorLimit/1024} KB.`);
  // Saving would damage text that doesn't survive being decoded.
  const locked=data===null?'This file was deleted.':Buffer.from(body).equals(data)?'':'Only UTF-8 files can be edited.';
  return {path:file,body,base,removed:data===null,locked,version:data && versionOf(data)};
}
function savePath(cwd: string, name: string): string {
  const resolved=path.resolve(cwd,name),parent=path.dirname(resolved);
  const parentReal=fs.realpathSync(parent);
  const relative=path.relative(cwd,parentReal);
  if(relative==='..' || relative.startsWith('../')) throw Error('Outside this workspace.');
  return resolved;
}
// Replace the file in one step, and only if it is still the version that was opened.
function saveFile(cwd: string, {path:name,body,version,force}: {path?: unknown; body?: unknown; version?: unknown; force?: unknown}) {
  if(typeof name!=='string' || typeof body!=='string') throw Error('Nothing to save.');
  const bytes=Buffer.from(body);
  if(bytes.length>editorLimit) throw Error(`Files over ${editorLimit/1024} KB can’t be saved here.`);
  let target: string, stat: import('node:fs').Stats | null = null;
  try {target=inside(cwd,name);stat=fs.lstatSync(target);}
  catch(err) {
    if((err as Error).message==='Outside this workspace.') throw err;
    if((err as BridgeProcessError).code!=='ENOENT') throw err;
    if(!force) return {conflict:true};
    target=savePath(cwd,name);
  }
  if(stat && !stat.isFile()) throw Error('Not a regular file.');
  if(stat && !force && versionOf(fs.readFileSync(target))!==version) return {conflict:true};
  const mode=stat?stat.mode & 0o7777:0o644;
  if(stat) fs.accessSync(target,fs.constants.W_OK);
  const temp=path.join(path.dirname(target),`.${randomUUID()}.sonic`);
  try {
    const fd=fs.openSync(temp,'wx',0o600);
    try {fs.writeFileSync(fd,bytes);fs.fchmodSync(fd,mode);fs.fsyncSync(fd);}
    finally {fs.closeSync(fd);}
    fs.renameSync(temp,target);
  } catch(err) {fs.rmSync(temp,{force:true});throw err;}
  return {version:versionOf(bytes)};
}

function text(content: string | BridgeBlock[] | undefined): string {
  return typeof content==='string' ? content : (content||[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
}
function tool(id: string | undefined, name: string, args: BridgeToolArgs | undefined): SonicEvent {
  if(/^(subagent|html_)/.test(args?.toolName as string)) ({toolName:name,args}=args as {toolName: string; args: BridgeToolArgs}); // Cursor's wrapper.
  name=name.replace(/^(mcp__sonic__|sonic_[0-9a-f]{8}_)/,'');
  const tasks=name==='subagent' && Array.isArray(args?.tasks) ? (args!.tasks as SubagentTask[]).map(t=>({title:subagentTitle(t?.task ?? t),harness:t?.harness})) : undefined;
  const label=tasks ? tasks.map(t=>t.title).join(' · ') : name==='html_render' ? args?.title :
    args?.command || (args?.pattern ? args.pattern+(args.path?' in '+args.path:'') : args?.path || args?.harness);
  // Some harnesses describe a command in a few plain words.
  const title=args?.command && typeof args.description==='string' ? args.description.trim().slice(0,200) : '';
  return {kind:'tool',id,name,label:String(label || '').slice(0,2000),tasks,...(title && {title})};
}
function result(id: string | undefined, r: {content?: string | BridgeBlock[]} | undefined, failed: boolean | undefined): SonicEvent {
  return {kind:'result',id,failed,body:text(r?.content).slice(0,32000)};
}
const maxImageChars=4*Math.ceil(1024*1024/3);
function validImage(image: BridgeBlock | undefined): boolean {
  return image?.type==='image' && ['image/jpeg','image/png','image/webp','image/gif'].includes(image.mimeType as string) &&
    typeof image.data==='string' && image.data.length>0 && image.data.length<=maxImageChars &&
    Buffer.byteLength(image.data,'base64')<=1024*1024 &&
    image.data.length%4===0 && /^[A-Za-z0-9+/]+={0,2}$/.test(image.data);
}
// Count provider-reported usage, including cache reads and writes. Never
// estimate from text: images, reasoning and tool calls can all consume tokens.
function tokens(m: BridgeMessage): number {
  if(m.role!=='assistant' || !m.usage) return 0;
  const {totalTokens,input=0,output=0,cacheRead=0,cacheWrite=0}=m.usage;
  const count=totalTokens || input+output+cacheRead+cacheWrite;
  return Number.isSafeInteger(count) && count>0 ? count : 0;
}
// Most harness histories keep only an image count, so Sonic keeps the images:
// each file once by hash, and per thread which message had which.
type StoredImage = NonNullable<BridgeRequest['images']>[number];
const imageDir=path.join(home,'.pi','pocket','images');
function storeImage(image: StoredImage): string {
  const name=createHash('sha256').update(image.data!).digest('hex')+'.'+image.mimeType!.slice(6);
  fs.mkdirSync(imageDir,{recursive:true,mode:0o700});
  try {fs.writeFileSync(path.join(imageDir,name),Buffer.from(image.data!,'base64'),{flag:'wx',mode:0o600});}
  catch(err) {if((err as BridgeProcessError).code!=='EEXIST') throw err;}
  return name;
}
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
        if(!event.history) fs.appendFileSync(file,JSON.stringify({body,files:images.map(storeImage)})+'\n',{mode:0o600});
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
function message(m: BridgeMessage, history = false): SonicEvent[] {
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
const model=(m: BridgeRawModel | undefined) => m && ({id:m.id,name:m.name,provider:m.provider,vision:m.input?.includes('image')});
const commands=new Set<string>(['prompt','steer','abort','decision','subagent','get_state','get_available_models','set_model','get_available_thinking_levels','set_thinking_level',
  'cursor_auth_start','cursor_auth_cancel','cursor_auth_status','cursor_auth_logout']);
async function main() {
  if(!embedded) {
    try {moveSonicHome();} catch(err) {console.error((err as Error).message);} // The old folder still works for Pi.
  }
  enableCodeCache();
  if(!embedded) loadAgentsOff();
  const cursorAuth = createCursorAuth();
  const agyAuth = createAgyAuth();
  // Sign-in finishes later, when the browser comes back.
  const codexAuth = createCodexAuth(result=>send({kind:'codex_auth',action:'done',...result}));
  const timeout=setTimeout(()=>process.exit(1),15000);
  const control=lines(process.stdin);
  const {value:pair}=await control.next();
  const [hello,reply,encoded]=(pair as string).trim().split(' ');
  if(![hello,reply].every(x=>/^[0-9a-f]{64}$/.test(x))) throw Error('Bad handshake');
  const login=embedded ? providerAccounts(encoded,control) : undefined;
  if(embedded) {
    fs.mkdirSync(projects,{recursive:true,mode:0o700});
    folder('~'); // Reject a substituted Projects symlink before advertising it.
  }
  const socket=net.createConnection({host:'127.0.0.1',port:Number(process.argv.at(-1))});
  socket.setNoDelay(true);
  const input=lines(socket);
  socket.write(hello+'\n');
  if((await input.next()).value!==reply) {clearTimeout(timeout);login?.close();socket.destroy();return;}
  clearTimeout(timeout);
  // Only the selected view accepts commands, except answers to approvals. Other
  // running sessions retain their own harness and approval gate, but don't stream
  // transcripts to Android.
  const threads = new Map<string | undefined, BridgeThread>();
  let selected: BridgeThread | null | undefined, disconnected=false, suggestions=true;
  const send=(obj: SonicEvent) => !socket.destroyed && socket.write(JSON.stringify(obj)+'\n');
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
    listCursorModels:async()=>{
      const apiKey=await cursorAuth.requireApiKey();
      return listCursorModels((await loadCursorSdk()).Cursor,apiKey);
    },
    listOpencodeModels:async()=>{
      const runtime=await acquireOpencodeRuntime();
      try {return await listOpencodeModels(runtime,projects);}
      finally {releaseOpencodeRuntime();}
    },
    listClaudeModels:()=>listClaudeModels(projects),
    listCodexModels:()=>listCodexModels(),
    listAntigravityModels:()=>listAntigravityModels()
  };
  // A parent holds a reference while collecting the exact submission's answer.
  // Changing the selected view never changes who receives that answer.
  async function acquire(cwd: string, session: string, seed: HarnessSeed | undefined, harness: string | undefined, approvals?: string): Promise<BridgeThread> {
    if(!/^[a-f0-9-]{36}$/.test(session)) throw Error('Invalid session');
    // A background run can finish just as it is reopened. Wait for its
    // single-writer lock to be released before creating a replacement.
    const closing=threads.get(session)?.closing;
    if(closing) await closing;
    if(disconnected) throw Error('Bridge disconnected');
    let thread: BridgeThread | null | undefined = threads.get(session);
    if(thread && thread.cwd!==cwd) throw Error('Session already open in another workspace.');
    // Each harness has its own runtime and history, so switching replaces it.
    if(thread && HARNESSES.has(harness as string) && thread.harness!==harness) {
      if(thread.holds || thread.isBusy()) throw Error('Wait for the thread to finish before changing the harness.');
      await release(thread);
      if(disconnected) throw Error('Bridge disconnected');
      thread=null;
    }
    if(!thread) {
      const dir=path.join(home,'.pi','pocket',createHash('sha256').update(cwd).digest('hex'));
      fs.mkdirSync(dir,{recursive:true,mode:0o700});
      thread={cwd,session,holds:0,harness,dir,approvals} as BridgeThread;
      // Lets a harness skip work that only helps whoever is looking.
      thread.watched=()=>thread===selected && !thread!.closing;
      thread.suggests=()=>suggestions;
      threads.set(session,thread);
      const forward=joinDeltas(send);
      const keepImages=imageLog(path.join(dir,session+'.images.jsonl'),()=>thread!.harness);
      const emit=(event: SonicEvent) => {
        if(threads.get(session)!==thread || thread!.closing) return;
        // An unattended run answers for the user, after the harness has finished asking.
        if(event.kind==='approval' && thread!.autoDeny) {
          const request=event.id as string;
          setImmediate(()=>thread!.command({type:'decision',request,value:'Deny'}).catch((err: Error)=>console.error(err.message)));
          return;
        }
        const background=thread!==selected;
        if(event.kind==='user' && event.body) event={...event,body:visibleText(event.body as string)};
        event=keepImages(event);
        if(event.kind==='state') event={...event,approvals:thread!.mode};
        if(!background || ['approval','idle','closed'].includes(event.kind))
          forward({...event,session,epoch:thread!.epoch});
        // A routine run stays open until its first turn ends.
        if(thread!.routine && (event.kind==='idle' || event.kind==='closed')) {thread!.routine=false;thread!.holds--;}
        if(event.kind==='closed') release(thread!);
        else if(event.kind==='idle') retire(thread!);
      };
      const runtimeDeps: HarnessDeps = {home,openDurable,openCursor,openOpencode,openClaude,openCodex,openAntigravity,cursorAuth,login,models:(id: string)=>listHarnessModels(id,pickerDeps),format:{message,text,tool,result,tokens,model}};
      thread.opening=openHarness(dir,thread,emit,launch,seed,harness,runtimeDeps).then(runtime=>Object.assign(thread!,runtime));
    }
    thread.holds++;
    try {await thread.opening;}
    catch(err) {threads.delete(session);throw err;}
    if(thread.closing) throw Error('Thread closed');
    return thread;
  }
  async function open({cwd,session,epoch,harness,model,approvals}: BridgeRequest) {
    const thread=await acquire(folder(cwd!),session!,undefined,harness,approvals);
    const previous=selected;
    selected=thread;thread.holds--;
    if(previous && previous!==thread) retire(previous);
    thread.epoch=epoch;
    if(model) await thread.command({type:'set_model',provider:model.provider,modelId:model.id});
    await thread.replay();
    saveCodeCache();
  }
  // A scheduled prompt in a new thread. Nothing selects or replays it.
  async function runRoutine({cwd,session,harness,model,level,approvals,unattended,message}: BridgeRequest) {
    const thread=await acquire(folder(cwd!),session!,undefined,harness,approvals);
    try {
      thread.autoDeny=unattended==='deny';
      if(model) await thread.command({type:'set_model',provider:model.provider,modelId:model.id});
      // The level is a preference: a model that no longer offers it still runs.
      if(level) await thread.command({type:'set_thinking_level',level}).catch(()=>{});
      thread.routine=true;
      await thread.command({type:'prompt',message});
    } catch(err) {
      thread.routine=false;thread.holds--;retire(thread);
      throw err;
    }
  }
  // With `wait`, resolves to the child's final report. Without it, once the child has started.
  async function launch(info: SubagentChild, task: string, wait?: {signal?: AbortSignal}): Promise<string | undefined> {
    const {session,cwd,harness}=info;
    const child=await acquire(cwd,session,{info},harness);
    child.autoDeny=threads.get(info.parent)?.autoDeny;
    try {
      wait?.signal?.throwIfAborted();
      const submission=await child.startTask(task);
      send({kind:'subagent',thread:info,busy:child.isBusy()});
      if(wait) return await untilAborted(child.report(submission),wait.signal);
    } finally {
      child.holds--;retire(child);
    }
  }
  const terminals=openTerminals(send);
  previews.send=send;
  setupProgress.send=(harness, data)=>send({kind:'harness_progress',harness,...data});
  // Loading an SDK holds up everything else, so checking on the agents waits until the
  // first thread has opened and had a moment to start its task, or until none opens.
  const quiet=Promise.withResolvers<void>();
  let quietTimer=setTimeout(quiet.resolve,300);
  send({kind:'connected',home:projects,opencode:opencodeRuntimeStatus()});
  try {
    for await(const raw of input) {
      const req=JSON.parse(raw) as BridgeRequest;
      const {type,epoch,id,session}=req, child=selected;
      const fail=(err: unknown)=>send({kind:'error',command:type,id,epoch,session,error:(err as Error).message});
      const respond=(data: object)=>send({kind:type,id,epoch,session,...data});
      try {
        if(type==='browse') send({kind:'folders',id,...browse(req.path!)});
        else if(type==='store_image') {if(validImage(req.image)) storeImage(req.image!);}
        else if(type==='render') send({kind:type,id,html:loadRender(req.render)});
        else if(type==='html_previewed') previewDone(req as unknown as PreviewResult);
        else if(type==='createProject') createProject(req).then(data=>send({kind:type,id,...data}),fail);
        else if(type==='open') {
          clearTimeout(quietTimer);
          try {await open(req);} finally {quietTimer=setTimeout(quiet.resolve,1000);}
        }
        else if(type==='agents_off') {
          if(embedded) continue; // Pi is its only agent.
          saveAgentsOff(req.off);
          // A running task finishes first. Its thread closes after that.
          for(const thread of threads.values()) if(agentsOff.has(thread.harness)) retire(thread);
        }
        else if(type==='preload') preloadHarness(req.harness).catch(()=>{}); // Opening a thread reports what's wrong.
        else if(type==='suggestions') suggestions=req.on!==false;
        else if(type==='routine') runRoutine(req).catch((err: unknown)=>send({kind:'error',command:'prompt',session,error:(err as Error).message}));
        else if(type==='release') {
          // An archived thread gives up its idle session.
          if(child && child.session===session) {selected=null;retire(child);}
        }
        else if(type==='harness_models') {
          const {harness}=req;
          listHarnessModels(harness!,pickerDeps).then(models=>respond({harness,models}),
            (err: unknown)=>send({kind:'error',command:type,id,epoch,session,harness,error:(err as Error).message}));
        }
        else if(type==='harness_status') {
          // Each answers on its own, so a slow agent doesn't hold back the rest.
          quiet.promise.then(()=>{
            const checks=enabledHarnesses().map(harness=>harnessStatus(harness,{login,cursorAuth,models:id=>listHarnessModels(id,pickerDeps)}).then(
              state=>respond({harness,state})));
            if(!agentsOff.has('cursor')) checks.push(cursorAuth.view().then(cursor=>send({kind:'cursor_auth_status',cursor})));
            return Promise.all(checks.map(check=>check.catch((err: Error)=>console.error(err.message)))).then(saveCodeCache);
          });
        }
        else if(!embedded && terminals.handles(type)) terminals.request(req);
        else if(type==='usage') usageReport(req).then(respond,fail);
        else if(type==='limits') {
          const off=[...agentsOff,...req.off || []];
          (off.includes('cursor')?Promise.resolve({}):cursorAuth.view().catch(()=>({}))).then(cursor=>reportLimits({login,cursor,off,fresh:req.fresh},respond)).catch(fail);
        }
        else if(type==='github_account') githubAccount(req).then(data=>respond({action:req.action,...data}),
          (err: unknown)=>send({kind:'error',command:type,id,action:req.action,source:(err as {source?: string}).source,error:(err as Error).message}));
        // Sign-in downloads agy the first time, then waits for Google.
        else if(type==='agy_auth') agyAuth(req).then(data=>respond({action:req.action,...data}),
          (err: unknown)=>send({kind:'error',command:type,action:req.action,error:(err as Error).message}));
        else if(type==='codex_auth') codexAuth(req).then(data=>respond({action:req.action,...data}),
          (err: unknown)=>send({kind:'error',command:type,action:req.action,error:(err as Error).message}));
        else if(type==='claude_setup') claudeSetup(req,(stage: string, percent?: number, detail?: string)=>send({kind:type,stage,percent,detail})).then(
          status=>respond({action:req.action,status}),(err: unknown)=>send({kind:'error',command:type,action:req.action,error:(err as Error).message}));
        else if(type==='cursor_auth_start') {
          // Sign-in waits minutes for the browser. Keep serving requests,
          // including the one that cancels it.
          cursorAuth.startLogin((event: SonicEvent)=>send({...event})).then(cursor=>respond({cursor}),fail);
        }
        else if(type==='cursor_auth_cancel') {
          respond({cursor:await cursorAuth.cancelLogin(req.flowId)});
        }
        else if(type==='cursor_auth_status') {
          respond({cursor:await cursorAuth.view()});
        }
        else if(type==='cursor_auth_logout') {
          respond({cursor:await cursorAuth.logout()});
        }
        // The Inbox answers approvals without opening their thread. The harness
        // rejects an answer whose request isn't the one it is waiting on.
        else if(type==='decision' && session!==child?.session && threads.has(session)) {
          const thread=threads.get(session)!;
          await thread.opening;await thread.command(req);
        }
        else if(!child || child.epoch!==epoch || (session!=null && session!==child.session)) throw Error('Open a project first.');
        else if(type==='set_approvals') {
          await changeMode(child.dir,child,req.mode);
          await child.command({type:'get_state'});
        }
        else if(type==='context') child.context(!!req.passive).then(respond,fail);
        else if(type==='commands') listOffers(child).then(respond,fail);
        else if(type==='files') findFiles(child,req.query).then(respond,fail);
        else if(type==='changes') changes(child.cwd).then(respond,fail);
        else if(type==='github') githubAnswer(child,req,respond).catch(fail);
        else if(type==='file') openFile(child.cwd,req).then(respond,fail);
        else if(type==='save_file') respond(saveFile(child.cwd,req));
        else if(type==='artifacts') artifacts(child.cwd).then(respond,fail);
        else if(type==='artifact') respond(artifact(child.cwd,req.path!));
        else if(commands.has(type)) {
          if((type==='prompt' || type==='steer') && req.images!=null &&
             (!Array.isArray(req.images) || req.images.length>3 || !req.images.every(validImage)))
            throw Error('Use up to three PNG, JPEG, WebP or GIF images, 1 MiB each.');
          // Once the user joins in, they answer approvals themselves.
          if(type==='prompt' || type==='steer') child.autoDeny=false;
          if(req.skills && (type==='prompt' || type==='steer')) req.message=await withSkills(child,req.message!,req.skills);
          // Preparing a subagent can start another harness. Keep serving requests.
          if(type==='subagent') child.command(req).catch(fail);
          else await child.command(req);
        } else throw Error('Unknown request');
      } catch(err) {fail(err);}
    }
  } finally {disconnected=true;clearTimeout(quietTimer);codexAuth.close();terminals.close();socket.destroy();login?.close();await Promise.all([...threads.values()].map(release));releaseOpencodeRuntime();}
}
main().catch((err: unknown)=>{console.error((err as Error).message);process.exitCode=1});

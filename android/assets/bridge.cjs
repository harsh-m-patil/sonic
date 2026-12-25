'use strict';
// Executed by Termux as node -e <this file>. Only the two ephemeral secrets go on stdin.
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const {spawn,execFile} = require('node:child_process');
const {createHash} = require('node:crypto');
const {once} = require('node:events');
const home = process.env.HOME;
const bin = path.join(process.env.PREFIX,'bin');
const run = require('node:util').promisify(execFile);

// JSONL splits on LF only. Avoid splitting Unicode line separators in prompts/output.
async function* lines(stream) {
  let rest = '';
  stream.setEncoding('utf8');
  for await (const chunk of stream) {
    const parts = chunk.split('\n');
    parts[0] = rest + parts[0];
    rest = parts.pop();
    for (const line of parts) yield line;
  }
}
function folder(input) {
  const expanded = input === '~' ? home : input.startsWith('~/') ? path.join(home, input.slice(2)) : input;
  const cwd = fs.realpathSync(path.resolve(home, expanded));
  if (!fs.statSync(cwd).isDirectory()) throw Error('Not a directory');
  return cwd;
}
function browse(input) {
  const cwd = folder(input);
  const names = fs.readdirSync(cwd, {withFileTypes:true}).filter(d => {
    if (d.name.startsWith('.')) return false;
    if (d.isDirectory()) return true;
    try { return d.isSymbolicLink() && fs.statSync(path.join(cwd,d.name)).isDirectory(); }
    catch { return false; }
  }).map(d => d.name).sort((a,b) => a.localeCompare(b));
  return {cwd, home, parent:path.dirname(cwd), names:names.slice(0,500), more:names.length>500};
}

const formats={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp',
  '.bmp':'image/bmp','.svg':'image/svg+xml','.md':'markdown','.markdown':'markdown','.html':'html','.htm':'html'};
const formatOf=file=>formats[path.extname(file).toLowerCase()];
function inside(cwd,file) {
  const target=fs.realpathSync(path.resolve(cwd,file));
  const relative=path.relative(cwd,target);
  if(relative==='..' || relative.startsWith('../')) throw Error('Outside this workspace.');
  return target;
}
function readLocal(cwd,file,limit) {
  const fd=fs.openSync(inside(cwd,file),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()) throw Error('Not a regular file.');
    if(stat.size>limit) throw Error(`Preview limit: ${limit/1024} KB.`);
    const buffer=Buffer.alloc(stat.size);
    const count=fs.readSync(fd,buffer,0,stat.size,0);
    return buffer.subarray(0,count);
  } finally {fs.closeSync(fd);}
}
function artifacts(cwd,input='') {
  const dir=inside(cwd,input), relative=path.relative(cwd,dir);
  const entries=fs.readdirSync(dir,{withFileTypes:true})
    .filter(d=>!d.name.startsWith('.') && (d.isDirectory() || (d.isFile() && formatOf(d.name))))
    .map(d=>({name:d.name,path:path.join(relative,d.name),dir:d.isDirectory()}))
    .sort((a,b)=>Number(a.dir)-Number(b.dir) || a.name.localeCompare(b.name));
  return {path:relative,parent:path.dirname(relative)==='.'?'':path.dirname(relative),entries};
}
function artifact(cwd,file) {
  const format=formatOf(file);
  if(!format) throw Error('Unsupported file type.');
  const image=format.startsWith('image/');
  const data=readLocal(cwd,file,image?3*1024*1024:256*1024);
  return {name:path.basename(file),format,body:data.toString(image?'base64':'utf8')};
}

async function git(cwd,...args) {
  const opts={cwd,maxBuffer:2*1024*1024,timeout:12000,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}};
  try {
    return (await run(path.join(bin,'git'),['--no-pager','--literal-pathspecs','-c','core.fsmonitor=false',...args],opts)).stdout;
  } catch(err) {
    if(err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw Error('Git output exceeds 2 MB.');
    throw Error(err.stderr?.trim() || err.message);
  }
}
async function changes(cwd) {
  // Porcelain -z paths are repo-relative, even when opening a subfolder.
  const [status,prefix]=await Promise.all([git(cwd,'status','--porcelain=v1','-zb','-uall','--','.'),git(cwd,'rev-parse','--show-prefix')]);
  const rows=status.split('\0'), branch=rows[0].replace(/^## /,''), files=[];
  const relative=name=>path.relative('/'+prefix.slice(0,-1),'/'+name);
  for(let i=1;rows[i];i++) {
    const line=rows[i], index=line[0], work=line[1];
    const file={index,work,path:relative(line.slice(3))};
    if(/[RC]/.test(line.slice(0,2))) file.old=relative(rows[++i]);
    files.push(file);
  }
  return {branch,files};
}
async function diff(child,req) {
  const file=child.list && child.list.id===req.list && child.list.files[req.index];
  if(!file || !Number.isInteger(req.index)) throw Error('Refresh Git changes and try again.');
  const {cwd}=child, out={path:file.path,work:'',index:''};
  if(file.index==='?') {
    const target=path.resolve(cwd,file.path);
    if(fs.lstatSync(target).isSymbolicLink()) out.work='New symbolic link';
    else {
      const bytes=readLocal(cwd,file.path,256*1024);
      out.work=bytes.includes(0)?'New binary file':!bytes.length?'New empty file':
        '@@ -0,0 +1 @@\n'+bytes.toString().replace(/\n$/,'').replace(/^/gm,'+');
    }
  } else {
    for(const side of ['work','index']) {
      if(file[side]===' ') continue;
      const args=['diff','--no-ext-diff','--no-textconv','--no-color','--relative'];
      if(side==='index') args.push('--cached');
      args.push('--',file.path);
      if(file.old && /[RC]/.test(file[side])) args.push(file.old);
      const patch=await git(cwd,...args);
      out[side]=patch.length>150000 ? patch.slice(0,150000)+'\n… Preview truncated' : patch;
    }
  }
  return out;
}

function text(content) {
  return typeof content==='string' ? content : (content||[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
}
function tool(id,name,args) {
  const label=args?.command || (args?.pattern ? args.pattern+(args.path?' in '+args.path:'') : args?.path);
  return {kind:'tool',id,name,label:String(label || '').slice(0,2000)};
}
function result(id,r,failed) {
  return {kind:'result',id,failed,body:text(r?.content).slice(0,32000)};
}
const maxImageChars=4*Math.ceil(1024*1024/3);
function validImage(image) {
  return image?.type==='image' && ['image/jpeg','image/png','image/webp','image/gif'].includes(image.mimeType) &&
    typeof image.data==='string' && image.data.length>0 && image.data.length<=maxImageChars &&
    Buffer.byteLength(image.data,'base64')<=1024*1024 &&
    image.data.length%4===0 && /^[A-Za-z0-9+/]+={0,2}$/.test(image.data);
}
function message(m,history=false) {
  if(m.role==='user') {
    const row={kind:'user',body:text(m.content)};
    const images=Array.isArray(m.content) ? m.content.filter(b=>b.type==='image') : [];
    if(images.length) {
      row.imageCount=images.length;
      if(images.length<=3 && images.every(validImage)) row.images=images;
    }
    return [row];
  }
  if(m.role==='assistant') {
    const records=[{kind:'answer',body:text(m.content),error:m.errorMessage,history}];
    if(history) for(const b of m.content) if(b.type==='toolCall') records.push(tool(b.id,b.name,b.arguments));
    return records;
  }
  if(history && m.role==='toolResult') return [result(m.toolCallId,m,m.isError)];
  if(history && m.role==='bashExecution') return [{kind:'notice',body:`$ ${m.command}\n${m.output}`}];
  return [];
}
const model=m=>m && ({id:m.id,name:m.name,provider:m.provider,vision:m.input?.includes('image')});
function events(e,child) {
  switch(e.type) {
    case 'response': {
      const {data,command,id}=e;
      if(!e.success) return [{kind:'error',command,id,error:e.error}];
      switch(command) {
        case 'get_state': return [{kind:'state',model:model(data.model),level:data.thinkingLevel}];
        case 'get_available_models': return [{kind:'models',models:data.models.map(model)}];
        case 'get_available_thinking_levels': return [{kind:'levels',levels:data.levels}];
        case 'get_messages': {
          const rows=data.messages.slice(-150).flatMap(m=>message(m,true));
          // Keep recent previews without replaying a whole photo library into the WebView.
          let budget=6*maxImageChars;
          for(const row of rows.slice().reverse()) if(row.images) {
            for(const image of row.images) budget-=image.data.length;
            if(budget<0) delete row.images;
          }
          if(child.partial) rows.push({kind:'delta',body:child.partial});
          rows.push({kind:'ready',busy:child.busy});
          if(child.approval) rows.push(child.approval);
          return [{kind:'history',partial:data.messages.length>150},...rows];
        }
        case 'prompt': return data.disposition==='handled' ? [{kind:'idle'}] : [];
        case 'steer': return [{kind:'steered',id,queued:data.disposition==='queued'}];
        case 'set_model': case 'set_thinking_level': return [{kind:'changed'}];
      }
      break;
    }
    case 'extension_ui_request':
      if(e.method==='setStatus' && e.statusKey==='pocket-gate') child.gate=true;
      if(e.method==='select') {
        if(child.stopping) {
          child.stdin.write(JSON.stringify({type:'extension_ui_response',id:e.id,cancelled:true})+'\n');return [];
        }
        child.approval={kind:'approval',id:e.id,body:e.title};return [child.approval];
      }
      break;
    case 'agent_settled': return [{kind:'idle',aborted:e.aborted}];
    case 'turn_start': return [{kind:'activity',body:'Waiting for the model…'}];
    case 'message_update': {
      const a=e.assistantMessageEvent;
      if(a.type==='thinking_start') return [{kind:'activity',body:'Thinking…'}];
      if(a.type==='toolcall_start') return [{kind:'activity',body:'Preparing a tool call…'}];
      if(a.type==='text_delta') {child.partial+=a.delta;return [{kind:'delta',body:a.delta}];}
      break;
    }
    case 'message_end':
      if(e.message.role==='assistant') child.partial='';
      return message(e.message);
    case 'tool_execution_start': return [tool(e.toolCallId,e.toolName,e.args)];
    case 'tool_execution_end': return [result(e.toolCallId,e.result,e.isError)];
    case 'auto_retry_start': return [{kind:'notice',body:`Retry ${e.attempt}/${e.maxAttempts}: ${e.errorMessage}`}];
    case 'compaction_start': return [{kind:'activity',body:'Compacting context…'}];
    case 'compaction_end': return [{kind:'notice',body:e.errorMessage || 'Compaction finished.'}];
  }
  return [];
}

// The only enabled extension. No project or global extensions are discovered.
// The grant lives in Pi's process, never in a session file or the workspace.
function commandGate(pi) {
  let granted=false;
  pi.on('session_start',(_,ctx)=>ctx.ui.setStatus('pocket-gate','ready'));
  pi.on('agent_settled',()=>{granted=false;});
  pi.on('tool_call',async (event,ctx)=>{
    if(event.toolName!=='bash' || granted) return;
    const choice=ctx.hasUI && await ctx.ui.select(event.input.command,['Allow once','Allow for task','Deny'],{signal:ctx.signal,blockedKind:'permission'});
    if(choice==='Allow for task') granted=true;
    if(!granted && choice!=='Allow once') return {block:true,reason:'Command not approved. Do not retry it.'};
  });
}
const commands=new Set(['prompt','steer','abort','get_state','get_available_models','set_model','get_available_thinking_levels','set_thinking_level']);
async function main() {
  const timeout=setTimeout(()=>process.exit(1),15000);
  const {value:pair}=await lines(process.stdin).next();
  const [hello,reply]=pair.trim().split(' ');
  if(![hello,reply].every(x=>/^[0-9a-f]{64}$/.test(x))) throw Error('Bad handshake');
  const socket=net.createConnection({host:'127.0.0.1',port:Number(process.argv[1])});
  socket.setNoDelay(true);
  const input=lines(socket);
  socket.write(hello+'\n');
  if((await input.next()).value!==reply) {clearTimeout(timeout);socket.destroy();return;}
  clearTimeout(timeout);
  const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pocket-gate-'));
  const gate=path.join(tmp,'gate.js');
  fs.writeFileSync(gate,'export default '+commandGate.toString(),{mode:0o600,flag:'wx'});
  let active;
  const send=obj=>socket.write(JSON.stringify(obj)+'\n');
  const write=(child,req)=>child.stdin.write(JSON.stringify(req)+'\n');
  function decide(child,value) {
    if(!child.approval) return;
    write(child,{type:'extension_ui_response',id:child.approval.id,value});child.approval=null;
  }
  const stop=()=>{
    const child=active;active=null;
    if(!child) return;
    decide(child,'Deny');child.stdin.end('{"type":"abort"}\n');
    const deadline=setTimeout(()=>child.kill('SIGKILL'),5000);
    child.once('close',()=>clearTimeout(deadline));
  };
  socket.on('close',stop);
  function replay(child,epoch) {
    child.epoch=epoch;child.replaying=true;
    for(const type of ['get_state','get_messages']) write(child,{type,id:type});
  }
  function open({cwd,session,epoch,resume}) {
    cwd=folder(cwd);
    if(!/^[a-f0-9-]{36}$/.test(session)) throw Error('Invalid session');
    if(resume && active?.session===session && active.cwd===cwd) return replay(active,epoch);
    const dir=path.join(home,'.pi','pocket',createHash('sha256').update(cwd).digest('hex'));
    fs.mkdirSync(dir,{recursive:true,mode:0o700});stop();
    const child=active=spawn(process.execPath,[path.join(bin,'pi'),'--mode','rpc','--no-approve','--no-extensions','-e',gate,
      '--no-mcp','--no-skills','--no-prompt-templates','--session-dir',dir,'--session-id',session,
      '--tools','read,grep,find,ls,bash,edit,write'],{cwd});
    Object.assign(child,{cwd,session,busy:false,partial:''});
    let stderr='';
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-1500)});
    child.on('error',err=>{stderr=err.message});
    child.stdin.on('error',()=>{});
    child.on('close',code=>{
      if(active!==child) return;
      active=null;
      send({kind:'closed',epoch:child.epoch,error:stderr || `Pi exited (${code}). Check your Termux installation.`});
    });
    (async ()=>{
      for await(const line of lines(child.stdout)) {
        if(active!==child) continue;
        const record=JSON.parse(line);
        const batch=events(record,child);
        for(const event of batch) {
          if(event.kind==='idle' || (event.kind==='error' && event.command==='prompt')) {
            child.busy=false;child.approval=null;child.partial='';
          }
          if(event.kind==='history') child.replaying=false;
          if(child.replaying && !['state','error','idle'].includes(event.kind)) continue;
          if(!send({...event,epoch:child.epoch})) await once(socket,'drain');
        }
      }
    })().catch(err=>{stderr=err.message;child.kill()});
    replay(child,epoch);
  }
  send({kind:'connected',home});
  try {
    for await(const raw of input) {
      const req=JSON.parse(raw);
      const {type,epoch,id}=req, child=active;
      const fail=err=>send({kind:'error',command:type,id,epoch,error:err.message});
      const respond=data=>send({kind:type,id,epoch,...data});
      try {
        if(type==='browse') send({kind:'folders',...browse(req.path)});
        else if(type==='open') open(req);
        else if(!child || child.epoch!==epoch) throw Error('Open a project first.');
        else if(type==='changes') changes(child.cwd).then(data=>{child.list={id,files:data.files};respond(data);},fail);
        else if(type==='diff') diff(child,req).then(respond,fail);
        else if(type==='artifacts') respond(artifacts(child.cwd,req.path));
        else if(type==='artifact') respond(artifact(child.cwd,req.path));
        else if(type==='decision') {
          if(child.approval?.id!==req.request) throw Error('This approval is no longer pending.');
          decide(child,req.value);
        } else if(commands.has(type)) {
          if((type==='prompt' || type==='steer') && req.images!=null &&
             (!Array.isArray(req.images) || req.images.length>3 || !req.images.every(validImage)))
            throw Error('Use up to three PNG, JPEG, WebP or GIF images, 1 MiB each.');
          if(type==='prompt') {
            child.stopping=false;
            if(!child.gate) throw Error('Command approval is unavailable. Update Pi and restart the thread.');
            child.busy=true;
          }
          if(type==='steer' && !child.busy) throw Error('The task already finished. Send as a new message.');
          if(type==='abort') {child.stopping=true;decide(child,'Deny');write(child,{type:'clear_queue'});}
          if(!write(child,req)) await once(child.stdin,'drain');
        } else throw Error('Unknown request');
      } catch(err) {fail(err);}
    }
  } finally {stop();socket.destroy();fs.rmSync(tmp,{recursive:true,force:true});}
}
main().catch(err=>{console.error(err.message);process.exitCode=1});

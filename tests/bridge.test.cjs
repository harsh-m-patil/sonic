const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const {randomUUID,randomBytes,createHash} = require('node:crypto');
const {spawn,execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const asset = name => fs.readFileSync(path.join(__dirname,'../android/assets',name),'utf8');
// The smoke test has the APK's bundle. Otherwise build it as build.sh does.
const bundled = path.join(__dirname,'../android/assets/runtime.cjs');
const source = fs.existsSync(bundled) ? fs.readFileSync(bundled,'utf8') : require('../android/runtime/source.cjs').source();
const loader = asset('runtime-loader.cjs');

// A minimal APK: a ZIP holding the runtime, with the local header padding zipalign adds.
function writeApk(file, code) {
  const locals=[], central=[];
  let offset=0;
  for(const [name,text,method] of [['AndroidManifest.xml','filler',0],['assets/runtime.cjs',code,8]]) {
    const data=method ? require('node:zlib').deflateRawSync(text) : Buffer.from(text);
    const local=Buffer.alloc(30), entry=Buffer.alloc(46), padding=Buffer.alloc(3);
    local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(method,8);local.writeUInt32LE(data.length,18);
    local.writeUInt16LE(name.length,26);local.writeUInt16LE(padding.length,28);
    entry.writeUInt32LE(0x02014b50,0);entry.writeUInt16LE(method,10);entry.writeUInt32LE(data.length,20);
    entry.writeUInt16LE(name.length,28);entry.writeUInt32LE(offset,42);
    locals.push(local,Buffer.from(name),padding,data);central.push(entry,Buffer.from(name));
    offset+=local.length+name.length+padding.length+data.length;
  }
  const directory=Buffer.concat(central), end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(2,8);end.writeUInt16LE(2,10);
  end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
  fs.writeFileSync(file,Buffer.concat([...locals,directory,end]));
}

async function connect(t, valid=true, existingHome, {login,prelude='',env={}}={}) {
  const home = existingHome || fs.mkdtempSync(path.join(process.env.TMPDIR,'pocket-'));
  const server = net.createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const connected = new Promise(resolve=>server.once('connection',resolve));
  const build = fs.mkdtempSync(path.join(process.env.TMPDIR,'pocket-apk-'));
  const apk = path.join(build,'base.apk');
  writeApk(apk,source+'\n'+prelude);
  t.after(()=>fs.rmSync(build,{recursive:true,force:true}));
  // As Pocket.java does.
  const child = spawn(process.execPath,['-e',loader,apk,String(server.address().port)],{
    env:{...(process.env.SONIC_EMBEDDED==='1' ? process.env : {}),
      PATH:process.env.PATH, PREFIX:process.env.PREFIX, TMPDIR:process.env.TMPDIR, HOME:home, PI_OFFLINE:'1',
      SONIC_RUNTIME:process.env.SONIC_RUNTIME || path.join(__dirname,'../build/durable'),
      ...(login ? {SONIC_EMBEDDED:'1'} : {}),...env},
    stdio:['pipe',login?'pipe':'inherit','inherit']});
  const exited = new Promise(r=>child.on('exit',r));
  const keys = [0,1].map(()=>randomBytes(32).toString('hex'));
  if(login) keys.push(Buffer.from(JSON.stringify(login)).toString('base64'));
  const native=login && require('node:readline').createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const control=message=>child.stdin.write(JSON.stringify(message)+'\n');
  async function event(action) {
    const line=await native.next();assert(!line.done,'Native provider pipe closed');
    const message=JSON.parse(line.value);assert.equal(message.action,action);return message;
  }
  async function store(ok=true) {
    const {id,payload}=await event('store');
    control({action:'saved',id,ok});
    return JSON.parse(Buffer.from(payload,'base64').toString());
  }
  child.stdin.write(keys.join(' ')+'\n');
  if(!login) child.stdin.end();
  const socket = await connected;
  server.close();
  t.after(async()=>{socket.destroy(); await exited; if(!existingHome) fs.rmSync(home,{recursive:true,force:true})});
  const reader = (async function*(){
    socket.setEncoding('utf8');let rest='';
    for await (const chunk of socket) {
      const lines = (rest+chunk).split('\n');rest=lines.pop();
      // A reopened thread's messages come together. Tests read them one by one.
      for(const line of lines) {
        if(!line.startsWith('{"kind":"rows"')) {yield line;continue;}
        const {events,session,epoch}=JSON.parse(line);
        for(const event of events) yield JSON.stringify({...event,session,epoch});
      }
    }
  })();
  assert.equal((await reader.next()).value,keys[0]);
  socket.write((valid?keys[1]:'incorrect')+'\n');
  async function next(kind) {
    const raw = await reader.next();
    if(login?.key && !raw.done) assert(!raw.value.includes(login.key),'API key leaked to the UI');
    if (!kind) return raw;
    assert(!raw.done,'Disconnected');
    const data = JSON.parse(raw.value);
    assert.equal(data.kind,kind,raw.value.slice(0,500));return data;
  }
  async function until(kind) {
    for(let i=0;i<80;i++) {
      const record=await next();assert(!record.done);
      const e=JSON.parse(record.value);
      if(e.kind===kind) return e;
      if(e.error || e.kind==='idle') assert.fail(JSON.stringify(e));
    }
    assert.fail('Missing '+kind);
  }
  return {home,next,until,control,event,store,kill:async()=>{child.kill('SIGKILL');await exited;},send:req=>socket.write(JSON.stringify({epoch:1,...req})+'\n')};
}

async function mockProvider(t,home,reply) {
  const requests=[];
  const server=require('node:http').createServer(async(req,res)=>{
    let body='';for await(const chunk of req) body+=chunk;
    requests.push(JSON.parse(body));
    const {command,content,tasks,write,call:named}=await reply(requests.at(-1),requests.length);
    const call=named?{name:named[0],arguments:JSON.stringify(named[1])}:tasks?{name:'subagent',arguments:JSON.stringify({tasks:tasks.map(task=>typeof task==='string'?{task}:task)})}:command?{name:'bash',arguments:JSON.stringify({command})}:write?{name:'write',arguments:JSON.stringify(write)}:null;
    const delta=call?{role:'assistant',tool_calls:[{index:0,type:'function',id:'cmd1',function:call}]}:{role:'assistant',content};
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for(const choice of [{index:0,delta,finish_reason:null},{index:0,delta:{},finish_reason:call?'tool_calls':'stop'}]) {
      res.write('data: '+JSON.stringify({id:'chatcmpl-test',object:'chat.completion.chunk',model:'local',created:1,choices:[choice]})+'\n\n');
    }
    res.write('data: '+JSON.stringify({id:'chatcmpl-test',object:'chat.completion.chunk',model:'local',created:1,choices:[],usage:{prompt_tokens:120,completion_tokens:5,total_tokens:125}})+'\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
  const dir=path.join(home,'.pi','agent');fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'models.json'),JSON.stringify({providers:{mock:{baseUrl:`http://127.0.0.1:${server.address().port}/v1`,apiKey:'mock',api:'openai-completions',models:[{id:'local',name:'local',input:['text','image']}]}}}));
  fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({defaultProvider:'mock',defaultModel:'local'}));
  return requests;
}

test('local provider: image prompts and steering, approval, reattachment and history', {timeout:30000},async t=>{
  let {home,next,until,send,kill}=await connect(t);await next('connected');
  const requests=await mockProvider(t,home,(_,n)=>n===1 || n===3?{command:'echo approved > result.txt'}:{content:'Done'});
  const open={type:'open',session:randomUUID(),cwd:home};send(open);
  assert.equal((await until('state')).model.vision,true);await until('ready');
  const images=[{type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}];
  for(const invalid of [[{...images[0],mimeType:'text/html'}],[{...images[0],data:'....'}],Array(4).fill(images[0])]) {
    send({type:'prompt',message:'invalid',images:invalid});assert.equal((await next('error')).command,'prompt');
  }
  send({type:'prompt',message:'',images});
  assert.equal((await until('answer')).tokens,125);
  const approval=await until('approval');assert.match(approval.body,/echo approved/);
  assert(!fs.existsSync(path.join(home,'result.txt')));
  send({...open,resume:true});assert((await until('ready')).busy);assert.equal((await until('approval')).id,approval.id);
  await kill();
  ({next,until,send}=await connect(t,true,home));await next('connected');send(open);
  assert((await until('ready')).busy);
  const recovered=await until('approval');assert.equal(recovered.body,approval.body);
  assert.equal(requests.length,1);assert(!fs.existsSync(path.join(home,'result.txt')));
  send({type:'decision',request:'stale',value:'Allow once'});assert.equal((await next('error')).command,'decision');
  const url='data:image/png;base64,'+images[0].data;
  assert(JSON.stringify(requests[0].messages).includes(url));
  send({type:'steer',message:'summarize now',images});assert((await until('steered')).queued);
  send({type:'decision',request:recovered.id,value:'Allow once'});await until('idle');
  assert.equal(fs.readFileSync(path.join(home,'result.txt'),'utf8'),'approved\n');
  assert.match(JSON.stringify(requests.at(-1).messages),/summarize now/);
  assert(JSON.stringify(requests.at(-1).messages.at(-1)).includes(url));
  send({...open,epoch:2});assert.equal((await until('history')).tokens,requests.length*125);
  assert.deepEqual((await until('user')).images,images);await until('ready');
  send({type:'context',epoch:2,id:'usage'});
  const usage=await until('context');assert.equal(usage.id,'usage');assert.equal(usage.used,125);assert(usage.max>0);
  for(const part of ['system','tools','user','assistant','results']) assert(usage.sizes[part]>0,part);
  fs.unlinkSync(path.join(home,'result.txt'));
  send({type:'prompt',epoch:2,message:'Try again'});
  const denied=await until('approval');
  // Deny and send: the reason goes first, while the command still blocks the turn.
  send({type:'steer',epoch:2,message:'write a note instead'});
  send({type:'decision',epoch:2,request:denied.id,value:'Deny'});
  assert((await until('result')).failed);await until('idle');
  assert.match(JSON.stringify(requests.at(-1).messages),/write a note instead/);
  assert(!fs.existsSync(path.join(home,'result.txt')));
});

test('Pi asks before edits in ask mode, and never in full access, which subagents inherit', {timeout:30000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  const file=path.join(home,'a.txt');
  await mockProvider(t,home,(_,n)=>n===1?{write:{path:'a.txt',content:'one'}}:
    n===3?{command:'echo two > a.txt'}:{content:'Done'});
  const session=randomUUID(),open={type:'open',session,cwd:home,approvals:'ask'};
  send(open);assert.equal((await until('state')).approvals,'ask');await until('ready');
  send({type:'prompt',message:'Go'});
  const asked=await until('approval');
  assert.equal(asked.title,'Edit a.txt');assert.equal(asked.body,'a.txt\n+ one');assert.equal(asked.grant,'edits');
  assert(!fs.existsSync(file));
  send({type:'decision',request:asked.id,value:'Allow once'});await until('idle');assert.equal(fs.readFileSync(file,'utf8'),'one');
  send({type:'set_approvals',mode:'auto'});assert.match((await next('error')).error,/does not support/);
  send({type:'set_approvals',mode:'full'});assert.equal((await until('state')).approvals,'full');
  send({type:'prompt',message:'Again'});
  for(;;) {const e=JSON.parse((await next()).value);assert.notEqual(e.kind,'approval');if(e.kind==='idle') break;}
  assert.equal(fs.readFileSync(file,'utf8'),'two\n');
  send({...open,epoch:2});assert.equal((await until('state')).approvals,'full');await until('ready');
  send({type:'subagent',epoch:2,message:'Help'});assert.equal((await until('subagent')).thread.approvals,'full');
});

test('a running command shows its output before it ends, also after the thread is reopened', {timeout:30000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  await mockProvider(t,home,(_,n)=>n===1?{command:'echo one; while [ ! -e go ]; do sleep 0.1; done; echo two'}:{content:'Done'});
  const open={type:'open',session:randomUUID(),cwd:home,approvals:'full'};
  send(open);await until('ready');send({type:'prompt',message:'Go'});
  const shown=await until('output');
  assert.equal(shown.id,'cmd1');assert.equal(shown.body.trim(),'one');
  send({...open,epoch:2});await until('ready');assert.equal((await until('output')).body.trim(),'one');
  fs.writeFileSync(path.join(home,'go'),'');
  assert.match((await until('result')).body,/one\ntwo/);await until('idle');
});

test('reopening a long stored chat restores every message across history pages', {timeout:30000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  const requests=await mockProvider(t,home,()=>({content:'Unexpected request'}));
  const session=randomUUID(),timestamp=new Date().toISOString();
  const dir=path.join(home,'.pi','pocket',createHash('sha256').update(home).digest('hex'));
  fs.mkdirSync(dir,{recursive:true});
  const records=[{type:'session',version:3,id:session,timestamp,cwd:home}];
  let parentId=null;
  for(let i=0;i<420;i++) {
    const id=randomUUID();
    records.push({type:'message',id,parentId,timestamp,message:{role:'user',content:'Stored message '+i,timestamp:Date.now()}});
    parentId=id;
  }
  fs.writeFileSync(path.join(dir,'history_'+session+'.jsonl'),records.map(r=>JSON.stringify(r)).join('\n')+'\n');
  for(const epoch of [1,2]) {
    send({type:'open',session,cwd:home,epoch});await until('state');
    assert.equal((await next('history')).partial,false);
    const rows=[];
    for(let i=0;i<40;i++) rows.push(await next('user'));
    assert(rows.every(row=>row.epoch===epoch));
    let {older,first,asked,busy}=await next('ready');
    assert.equal(busy,false);assert.equal(older,380);assert.equal(first,'Stored message 0');assert.equal(asked,undefined);
    while(older) {
      send({type:'older',id:'page',epoch});
      const page=await next('older');assert.equal(page.id,'page');
      rows.unshift(...page.events);older=page.older;
    }
    assert.deepEqual(rows.map(row=>row.body),Array.from({length:420},(_,i)=>'Stored message '+i));
    assert(rows.every(row=>row.history));
    send({type:'older',epoch});assert.deepEqual((await next('older')).events,[]);
  }
  assert.equal(requests.length,0,'history must never resubmit old prompts');
});

test('parallel threads keep approvals, steering, abort and background completion isolated', {timeout:30000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  const first=Promise.withResolvers(),finish=Promise.withResolvers();
  const requests=await mockProvider(t,home,async ({messages})=>{
    if(JSON.stringify(messages).includes('task beta')) return {command:'echo beta > beta.txt'};
    if(messages.some(m=>m.role==='tool')) {await finish.promise;return {content:'alpha complete'};}
    await first.promise;return {command:'echo alpha > alpha.txt'};
  });
  const a=randomUUID(),b=randomUUID();
  const open=(session,epoch)=>send({type:'open',cwd:home,session,epoch});
  open(a,1);await until('ready');
  send({type:'prompt',session:a,message:'task alpha'});
  open(b,2);assert.equal((await until('ready')).session,b);
  send({type:'prompt',session:b,epoch:2,message:'task beta'});
  const beta=await until('approval');assert.equal(beta.session,b);
  first.resolve();
  const alpha=await next('approval');assert.equal(alpha.session,a);assert.equal(alpha.epoch,1);
  assert.equal(requests.length,2);
  send({type:'decision',session:b,epoch:2,request:alpha.id,value:'Allow once'});
  assert.equal((await next('error')).command,'decision');
  send({type:'abort',session:a,epoch:2});assert.equal((await next('error')).command,'abort');
  open(a,3);assert((await until('ready')).busy);
  assert.equal((await next('approval')).id,alpha.id);
  send({type:'steer',session:a,epoch:3,message:'alpha direction'});await until('steered');
  send({type:'decision',session:a,epoch:3,request:alpha.id,value:'Allow for task'});
  open(b,4);assert((await until('ready')).busy);
  assert.equal((await next('approval')).id,beta.id);
  send({type:'abort',session:b,epoch:4});
  const stopped=await until('idle');assert.equal(stopped.session,b);assert(stopped.aborted);
  finish.resolve();
  const done=await next('idle');assert.equal(done.session,a);assert(!done.aborted && !done.failed);
  assert.equal(fs.readFileSync(path.join(home,'alpha.txt'),'utf8'),'alpha\n');
  assert(!fs.existsSync(path.join(home,'beta.txt')));
  assert.match(JSON.stringify(requests.at(-1).messages),/alpha direction/);
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages),/task beta/);
  open(a,5);await until('history');await until('answer');
  assert.equal((await until('answer')).body,'alpha complete');assert(!(await until('ready')).busy);
});

test('subagent tool creates a steerable child, resumes one approval and returns its final report', {timeout:32000},async t=>{
  let {home,next,until,send,kill}=await connect(t);await next('connected');
  const parent=randomUUID(),open={type:'open',cwd:home,session:parent};
  const requests=await mockProvider(t,home,({messages})=>{
    const isParent=JSON.stringify(messages).includes('parent private context');
    if(messages.some(m=>m.role==='tool')) return {content:isParent?'Parent summary':'Child report'};
    return isParent?{tasks:['Check the workspace']}:{command:'echo checked'};
  });
  send(open);await until('ready');send({type:'prompt',message:'parent private context'});
  const {thread,busy}=await until('subagent');assert(busy);assert.equal(thread.parent,parent);assert.equal(thread.cwd,home);
  const approval=await until('approval');assert.equal(approval.session,thread.session);
  assert.doesNotMatch(JSON.stringify(requests[1].messages),/parent private context/);
  await kill();({next,until,send}=await connect(t,true,home));await next('connected');
  send(open);const state=await next('state');assert.equal(state.lineage.children[0].session,thread.session);
  assert((await until('ready')).busy);
  assert.equal((await until('subagent')).thread.session,thread.session);
  assert.equal((await until('approval')).id,approval.id);assert.equal(requests.length,2);
  send({...open,session:thread.session,epoch:2});
  assert.equal((await next('state')).lineage.self.parent,parent);assert((await until('ready')).busy);
  assert.equal((await next('approval')).id,approval.id);
  send({type:'steer',epoch:2,message:'Only report the result'});await until('steered');
  send({type:'decision',epoch:2,request:approval.id,value:'Allow once'});
  assert.equal((await until('idle')).session,thread.session);
  assert.equal((await until('idle')).session,parent);
  assert.match(JSON.stringify(requests[2].messages),/Only report the result/);
  assert.match(JSON.stringify(requests[3].messages),/Child report/);
  send({...open,epoch:3});await until('history');await until('answer');
  assert.match((await until('result')).body,/Child report/);
  assert.equal((await until('answer')).body,'Parent summary');
});

test('an approval can be answered without opening its thread', {timeout:30000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  await mockProvider(t,home,({messages})=>messages.some(m=>m.role==='tool')?{content:'done'}:{command:'echo yes > answered.txt'});
  const a=randomUUID(),b=randomUUID(),open=(session,epoch)=>send({type:'open',cwd:home,session,epoch});
  open(a,1);await until('ready');send({type:'prompt',session:a,epoch:1,message:'go'});
  const {id}=await until('approval');
  open(b,2);await until('ready');
  send({type:'decision',session:a,epoch:2,request:'stale',value:'Allow once'});
  const error=await until('error');assert.equal(error.command,'decision');assert.equal(error.session,a);
  assert(!fs.existsSync(path.join(home,'answered.txt')));
  send({type:'decision',session:a,epoch:2,request:id,value:'Allow once'});
  assert.equal((await until('idle')).session,a);
  assert.equal(fs.readFileSync(path.join(home,'answered.txt'),'utf8'),'yes\n');
});

test('manual subagents inherit the selected model, have isolated gates and enforce the depth limit', {timeout:30000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  const requests=await mockProvider(t,home,()=>({command:'echo gated'}));
  const open={type:'open',cwd:home,session:randomUUID()};send(open);await until('ready');
  send({type:'subagent',message:'First'});
  const first=(await next('subagent')).thread;assert.equal(first.depth,1);
  const one=await until('approval');assert.equal(one.session,first.session);
  send({...open,session:first.session,epoch:2});await until('ready');await until('approval');
  send({type:'subagent',epoch:2,message:'Second'});
  const second=(await next('subagent')).thread;assert.equal(second.parent,first.session);
  const two=await until('approval');assert.equal(two.session,second.session);
  assert.equal(requests[1].model,requests[0].model);
  assert(!requests[1].tools.some(t=>t.function.name==='subagent'));
  send({...open,session:second.session,epoch:3});await until('ready');await until('approval');
  send({type:'subagent',epoch:3,message:'Third'});assert.match((await next('error')).error,/two levels/);
  send({type:'abort',epoch:3});assert((await until('idle')).aborted);
  send({...open,session:first.session,epoch:4});assert((await until('ready')).busy);
  assert.equal((await next('approval')).id,one.id);
  send({type:'abort',epoch:4});assert((await until('idle')).aborted);
});

test('one delegation fans out in parallel; stopping the parent leaves both children steerable', {timeout:24000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  const requests=await mockProvider(t,home,({messages})=>JSON.stringify(messages).includes('fan out')?
    {tasks:['Alpha','Beta']}:{command:'echo gated'});
  const open={type:'open',cwd:home,session:randomUUID()};send(open);await until('ready');
  send({type:'prompt',message:'fan out'});
  const children=new Map(),approvals=new Map();
  while(approvals.size!==2) {
    const e=JSON.parse((await next()).value);assert(!e.error && e.kind!=='idle',JSON.stringify(e));
    if(e.kind==='subagent') children.set(e.thread.session,e.thread);
    if(e.kind==='approval') approvals.set(e.session,e.id);
  }
  assert.equal(children.size,2);assert.equal(requests.length,3);
  send({type:'abort'});assert.equal((await until('idle')).session,open.session);
  let epoch=1;
  for(const [session,child] of children) {
    assert.equal(child.parent,open.session);
    send({...open,session,epoch:++epoch});assert((await until('ready')).busy);
    assert.equal((await next('approval')).id,approvals.get(session));
    send({type:'abort',epoch});assert((await until('idle')).aborted);
  }
});

test('refuses a listener without the return secret', {timeout:5000},async t=>{
  const {next} = await connect(t,false);
  assert((await next()).done);
});
test('Termux > bridge > Pi Durable > per-file Git, previews and agent-only commands', {timeout:45000},async t=>{
  const {home,next,send} = await connect(t);
  await next('connected');
  const cwd = path.join(home,'my project $()');fs.mkdirSync(cwd);
  send({type:'browse',path:'~'});
  assert((await next('folders')).names.includes(path.basename(cwd)));
  send({type:'open',cwd:'missing',session:randomUUID()});await next('error');
  // A project answers without an open thread.
  const loose=path.join(home,'loose');fs.mkdirSync(loose);execFileSync('git',['init','-q'],{cwd:loose});fs.writeFileSync(path.join(loose,'a.txt'),'hi\n');
  send({type:'changes',id:'loose',project:loose});assert.deepEqual((await next('changes')).files.map(file=>file.path),['a.txt']);
  send({type:'file',path:'a.txt',project:loose});assert.equal((await next('file')).body,'hi\n');
  // Lines are counted from the last commit, also through a rename.
  const inLoose=(...args)=>execFileSync('git',['-c','user.name=t','-c','user.email=t@t',...args],{cwd:loose});
  fs.writeFileSync(path.join(loose,'a.txt'),'1\n2\n3\n4\n5\n');fs.writeFileSync(path.join(loose,'b.txt'),'b\n');inLoose('add','.');inLoose('commit','-qm','x');
  inLoose('mv','a.txt','c.txt');fs.appendFileSync(path.join(loose,'c.txt'),'6\n');fs.unlinkSync(path.join(loose,'b.txt'));
  send({type:'changes',id:'loose',project:loose});
  assert.deepEqual((await next('changes')).files.map(({path,old,added,deleted})=>[path,old,added,deleted]).sort(),[['b.txt',undefined,0,1],['c.txt','a.txt',1,0]]);
  send({type:'file',path:'../secret',project:loose});await next('error');
  // A project's favicon: one its page links to, then the usual names, never from outside it or from another project in it.
  const put=(file,body)=>{fs.mkdirSync(path.dirname(path.join(loose,file)),{recursive:true});fs.writeFileSync(path.join(loose,file),body);};
  const favicon=async project=>{send({type:'project_icon',id:'icon',project});return Buffer.from((await next('project_icon')).icon.split(',')[1] || '','base64').toString();};
  fs.writeFileSync(path.join(home,'secret.svg'),'secret');
  assert.equal(await favicon(loose),'');
  put('other/.git/HEAD','');put('other/favicon.svg','other');put('node_modules/x/favicon.svg','dependency');assert.equal(await favicon(loose),'');
  put('site/index.html','<link rel="stylesheet" href="a.css"><link href="/mark.svg?v=4" rel="shortcut icon">');put('site/public/mark.svg','linked');
  assert.equal(await favicon(loose),'linked');
  put('public/favicon.svg','own');assert.equal(await favicon(loose),'own');
  put('index.html','<link rel=icon href="../secret.svg"><link rel="icon" href="https://example.com/favicon.svg">');assert.equal(await favicon(loose),'own');
  fs.symlinkSync(path.join(home,'secret.svg'),path.join(loose,'favicon.svg'));assert.equal(await favicon(loose),'own');
  put('public/favicon.svg','x'.repeat(60*1024));assert.equal(await favicon(loose),'linked');
  send({type:'changes'});assert.match((await next('error')).error,/Open a project first/);
  const open = {type:'open',cwd,session:randomUUID()};
  send(open);await next('state');await next('history');await next('ready');
  const git = (...args)=>execFileSync('git',args,{cwd});
  git('init','-q');fs.writeFileSync(path.join(cwd,'test.txt'),'before\n');git('add','.');
  fs.writeFileSync(path.join(cwd,'test.txt'),'after\n');
  const name='new [a]\nfile.md';fs.writeFileSync(path.join(cwd,name),'# Hi\n');
  send({type:'changes',id:'list'});const changes=await next('changes');
  assert.equal(changes.files.length,2);
  // Before the first commit, everything is new.
  send({type:'file',path:'test.txt'});let file=await next('file');
  assert.equal(file.body,'after\n');assert.equal(file.base,'');
  git('-c','user.name=t','-c','user.email=t@t','commit','-qm','one');
  send({type:'file',path:path.join(cwd,'test.txt')});file=await next('file');
  assert.equal(file.base,'before\n');assert.equal(file.path,'test.txt');assert.equal(file.locked,'');
  fs.chmodSync(path.join(cwd,'test.txt'),0o755);
  const save={type:'save_file',path:'test.txt',body:'mine\n',version:file.version};
  fs.writeFileSync(path.join(cwd,'test.txt'),'agent\n');
  send(save);assert((await next('save_file')).conflict);assert.equal(fs.readFileSync(path.join(cwd,'test.txt'),'utf8'),'agent\n');
  send({...save,force:true});const saved=await next('save_file');
  assert.equal(fs.readFileSync(path.join(cwd,'test.txt'),'utf8'),'mine\n');assert.equal(fs.statSync(path.join(cwd,'test.txt')).mode&0o777,0o755);
  send({...save,body:'again\n',version:saved.version});assert(!(await next('save_file')).conflict);
  fs.unlinkSync(path.join(cwd,'test.txt'));
  send(save);assert((await next('save_file')).conflict);
  send({...save,force:true});const recreated=await next('save_file');
  assert.equal(fs.readFileSync(path.join(cwd,'test.txt'),'utf8'),'mine\n');assert.equal(recreated.version,createHash('sha256').update('mine\n').digest('hex'));
  assert(!fs.readdirSync(cwd).some(file=>file.endsWith('.sonic')));
  fs.renameSync(path.join(cwd,'test.txt'),path.join(cwd,'moved.txt'));
  send({type:'file',path:'moved.txt',old:'test.txt'});assert.equal((await next('file')).base,'before\n');
  send({type:'file',path:'test.txt'});file=await next('file');assert(file.removed);assert.equal(file.body,'before\n');
  fs.renameSync(path.join(cwd,'moved.txt'),path.join(cwd,'test.txt'));
  fs.writeFileSync(path.join(cwd,'latin.txt'),Buffer.from([0xe9,10]));
  send({type:'file',path:'latin.txt'});assert.match((await next('file')).locked,/UTF-8/);
  fs.writeFileSync(path.join(cwd,'data.bin'),Buffer.from([0,1]));
  send({type:'file',path:'data.bin'});await next('error');
  fs.unlinkSync(path.join(cwd,'latin.txt'));fs.unlinkSync(path.join(cwd,'data.bin'));
  fs.writeFileSync(path.join(cwd,'.gitignore'),'skipped.txt\n');fs.writeFileSync(path.join(cwd,'skipped.txt'),'');
  fs.mkdirSync(path.join(cwd,'src'));fs.writeFileSync(path.join(cwd,'src','new.js'),'');
  send({type:'artifacts'});
  // Ignored files are listed; hidden ones are not.
  const listed=await next('artifacts');
  assert.deepEqual(listed.paths,[name,'skipped.txt','src/new.js','test.txt'].sort());
  assert.equal(listed.bytes[listed.paths.indexOf('test.txt')],5);assert(listed.times.every(time=>Math.abs(Date.now()-time)<6e5));
  const edited=listed.files.find(file=>file.path==='test.txt');assert.equal(edited.added,1);assert.equal(edited.deleted,1);
  assert.equal(listed.files.find(file=>file.path==='src/new.js').work,'?');assert.deepEqual(listed.ignored,[]);
  fs.rmSync(path.join(cwd,'src'),{recursive:true});fs.unlinkSync(path.join(cwd,'.gitignore'));fs.unlinkSync(path.join(cwd,'skipped.txt'));
  send({type:'artifact',path:name});assert.equal((await next('artifact')).body,'# Hi\n');
  fs.writeFileSync(path.join(cwd,'app.js'),'const ok = true;\n');
  send({type:'file',path:'app.js'});assert.match((await next('file')).body,/const ok/);
  fs.writeFileSync(path.join(home,'outside.md'),'private');fs.symlinkSync('../outside.md',path.join(cwd,'link.md'));
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  fs.writeFileSync(path.join(home,'outside.png'),png);
  for(const file of ['../outside.md','link.md','test.txt']) {
    send({type:'artifact',path:file});await next('error');
    if(file==='test.txt') continue;
    send({type:'file',path:file});await next('error');
    send({type:'save_file',path:file,body:'x',force:true});await next('error');
  }
  send({type:'artifact',path:'../outside.png'});assert.equal((await next('artifact')).format,'image/png');
  send({type:'artifact',path:path.join(home,'outside.png')});assert.equal((await next('artifact')).format,'image/png');
  assert.equal(fs.readFileSync(path.join(home,'outside.md'),'utf8'),'private');
  send({type:'bash',command:'pwd'});await next('error');
  send({type:'steer',message:'idle'});await next('error');
  send({...open,resume:true,epoch:2});await next('state');await next('history');await next('ready');
});

test('embedded: keyless Projects browsing, safe creation, Git and file previews', {timeout:30000},async t=>{
  const {home,next,send}=await connect(t,true,null,{login:{}});
  const root=path.join(home,'Projects');
  const connected=await next('connected');
  assert.equal(connected.kind,'connected');assert.equal(connected.home,root);
  assert(fs.statSync(root).isDirectory());
  const outside=path.join(home,'Projects-other');fs.mkdirSync(outside);
  fs.symlinkSync(outside,path.join(root,'escape'));
  fs.symlinkSync('missing',path.join(root,'dangling'));
  send({type:'browse',path:'~'});
  const folders=await next('folders');
  assert.deepEqual(folders.names,[]);
  for(const field of ['home','cwd','parent']) assert.equal(folders[field],root);
  for(const cwd of ['..','~/../Projects-other',home,'escape']) {
    send({type:'browse',path:cwd});assert.equal((await next('error')).command,'browse');
    send({type:'open',cwd,session:randomUUID()});assert.equal((await next('error')).command,'open');
  }
  const create={type:'createProject',id:'request',name:'My project-1'};
  for(const name of ['','.', '..','../escape','a/b','a\\b','-flags','.hidden','a\n','a'.repeat(256),'escape','dangling',null]) {
    send({...create,name});assert.equal((await next('error')).command,'createProject');
  }
  for(const url of ['git@github.com:user/repo','file:///tmp/repo','--upload-pack=bad','http://github.com/a/b',
    'https://github.com.evil/a/b','https://user:password@github.com/a/b','https://github.com/a/..',
    'https://github.com/a/b?token=x','https://github.com/a/b#ref','https://github.com/a/b/extra','https://github.com/a/b%2F..',123]) {
    send({...create,url});const err=await next('error');assert.equal(err.id,create.id);assert.match(err.error,/GitHub/);
  }
  send(create);
  const cwd=path.join(root,create.name);
  assert.deepEqual(await next('createProject'),{kind:create.type,id:create.id,cwd});
  assert(fs.statSync(path.join(cwd,'.git','HEAD')).isFile());
  fs.writeFileSync(path.join(cwd,'hello.md'),'hello');
  send(create);assert.match((await next('error')).error,/already exists/);
  send({type:'browse',path:'~/'+create.name});assert.equal((await next('folders')).parent,root);
  send({type:'open',cwd,session:randomUUID()});assert.equal((await next('state')).model,undefined);
  await next('history');await next('ready');
  send({type:'changes',id:'list'});assert.equal((await next('changes')).files[0].path,'hello.md');
  send({type:'artifact',path:'hello.md'});assert.equal((await next('artifact')).body,'hello');
  send({type:'get_available_models'});assert.deepEqual((await next('models')).models,[]);
  send({type:'prompt',message:'hello'});assert.match((await next('error')).error,/API key/);
});

test('embedded: public GitHub clone is shallow, noninteractive and ignores user config', {timeout:10000},async t=>{
  const prefix=fs.mkdtempSync(path.join(process.env.TMPDIR,'test-prefix-'));
  t.after(()=>fs.rmSync(prefix,{recursive:true,force:true}));
  fs.mkdirSync(path.join(prefix,'bin'));
  fs.writeFileSync(path.join(prefix,'bin/git'),`#!${process.execPath}
    require('node:fs').writeFileSync('invocation',JSON.stringify({args:process.argv.slice(2),env:process.env}));
  `,{mode:0o700});
  const {next,send}=await connect(t,true,null,{login:{},env:{PREFIX:prefix,GIT_ASKPASS:'unsafe',GIT_CONFIG_COUNT:'1',GITHUB_TOKEN:'unsafe'}});
  await next('connected');
  const url='https://github.com/Example-Owner/Some_Repo.git';
  send({type:'createProject',name:'Clone',url,id:1});
  const {cwd}=await next('createProject');
  const {args,env}=JSON.parse(fs.readFileSync(path.join(cwd,'invocation')));
  assert(args.includes('clone') && args.includes('--depth=1') && args.includes('http.followRedirects=false'));
  assert.deepEqual(args.slice(-3),['--',url,'.']);
  assert.equal(env.GIT_ALLOW_PROTOCOL,'https');assert.equal(env.GIT_TERMINAL_PROMPT,'0');
  assert.equal(env.GIT_CONFIG_GLOBAL,'/dev/null');assert.equal(env.GIT_CONFIG_NOSYSTEM,'1');
  assert(!env.GIT_ASKPASS && !env.GIT_CONFIG_COUNT && !env.GITHUB_TOKEN);
});

// Inject only a test transport. Use the real bundled provider, model catalog,
// credentials, Durable SQLite layer, write tool and approval-gated Bash tool.
function mockDeepSeek(expectedHash) {
  let count=0;
  globalThis.fetch=async(url,options)=>{
    const key=new Headers(options.headers).get('authorization')?.replace(/^Bearer /,'');
    if(new URL(url).hostname!=='api.deepseek.com' || !key || createHash('sha256').update(key).digest('hex')!==expectedHash ||
      JSON.stringify([process.env,process.argv,process.execArgv]).includes(key)) throw Error('Wrong endpoint or credential handling');
    const body=JSON.parse(options.body);
    if(!body.model.startsWith('deepseek') || /Termux/.test(options.body)) throw Error('Unexpected model or instructions');
    if(++count===4) return Response.json({error:{message:'Rejected '+key}},{status:401});
    const call=count===1?{name:'write',arguments:JSON.stringify({path:'note.md',content:'from Pi'})}:
      count===2?{name:'bash',arguments:JSON.stringify({command:'cat note.md; env > shell-env.txt'})}:null;
    const delta=call?{role:'assistant',tool_calls:[{index:0,type:'function',id:'cmd'+count,function:call}]}:{role:'assistant',content:'Done'};
    const chunks=[{index:0,delta,finish_reason:null},{index:0,delta:{},finish_reason:call?'tool_calls':'stop'}];
    return new Response(chunks.map(choice=>'data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',model:body.model,created:1,choices:[choice]})+'\n\n').join('')+'data: [DONE]\n\n',
      {headers:{'Content-Type':'text/event-stream'}});
  };
}

test('embedded: in-memory login, provider change on reopen and real Pi file/shell tools', {timeout:35000},async t=>{
  const key=randomBytes(24).toString('hex');
  let {home,next,until,send,kill}=await connect(t,true,null,{login:{provider:'openai',key}});
  const {home:root}=await next('connected');
  const agent=path.join(home,'.pi','agent');fs.mkdirSync(agent,{recursive:true});
  fs.writeFileSync(path.join(agent,'settings.json'),'invalid user settings');
  fs.writeFileSync(path.join(agent,'models.json'),JSON.stringify({providers:{deepseek:{baseUrl:'https://invalid.test'}}}));
  const open={type:'open',cwd:root,session:randomUUID()};send(open);
  const previous=(await next('state')).model;assert.equal(previous.provider,'openai');await until('ready');
  await kill();
  const hash=createHash('sha256').update(key).digest('hex');
  ({next,until,send,kill}=await connect(t,true,home,{login:{provider:'deepseek',key},prelude:`(${mockDeepSeek})('${hash}');`}));
  await next('connected');send(open);
  const selected=(await next('state')).model;assert.equal(selected.provider,'deepseek');await until('ready');
  send({type:'get_available_models'});const {models}=await next('models');
  assert(models.some(m=>m.id===selected.id) && models.every(m=>m.provider==='deepseek'));
  send({type:'set_model',provider:previous.provider,modelId:previous.id});await next('error');
  // A GitHub token saved in Sonic is not handed to agents.
  fs.mkdirSync(path.join(home,'.sonic'),{recursive:true});
  fs.writeFileSync(path.join(home,'.sonic/github.json'),JSON.stringify({token:'github-token-0123456789'}));
  send({type:'prompt',message:'Write a note, then read it from Bash.'});
  const approval=await until('approval');
  assert.equal(fs.readFileSync(path.join(root,'note.md'),'utf8'),'from Pi');
  assert(!fs.existsSync(path.join(root,'shell-env.txt')));
  send({type:'decision',request:approval.id,value:'Allow once'});
  assert.match((await until('result')).body,/from Pi/);await until('idle');
  assert(fs.existsSync(path.join(root,'shell-env.txt')));
  assert.doesNotMatch(fs.readFileSync(path.join(root,'shell-env.txt'),'utf8'),/GH_TOKEN|github-token/);
  send({type:'prompt',message:'Test a rejected key'});
  assert.match((await until('answer')).error,/\[redacted\]/);await until('idle');
  await kill();
  assert(!fs.existsSync(path.join(agent,'auth.json')));
  for(const file of fs.readdirSync(home,{recursive:true})) {
    const target=path.join(home,file);
    if(fs.statSync(target).isFile()) assert(!fs.readFileSync(target).includes(key),'Key persisted in '+file);
  }
});

test('embedded: Pi catalog, native-only API login, cancel, persistence, switching and logout', {timeout:35000},async t=>{
  const key=randomUUID();
  const {next,send,control,event,store,home}=await connect(t,true,null,{login:{provider:'openai',key}});
  await next('connected');
  send({type:'login',provider:'openai'});assert.equal((await next('error')).command,'login');
  control({action:'catalog',flow:'catalog'});
  const catalog=await event('catalog');
  assert.equal(catalog.active,'openai');assert(!JSON.stringify(catalog).includes(key));
  for(const id of ['openai','openai-codex','github-copilot','anthropic','kimi-coding','meta','xai','radius','openrouter'])
    assert(catalog.providers.find(p=>p.id===id)?.oauth,id);
  assert(!catalog.providers.some(p=>p.id==='google-ai-ultra'));
  assert(catalog.providers.filter(p=>p.apiKey).length>20);
  const login={action:'login',method:'api_key',provider:'deepseek'};
  control({...login,flow:'a'});const a=await event('prompt');assert.equal(a.prompt.type,'secret');
  control({action:'cancel',flow:'a'});
  control({...login,flow:'b'});const b=await event('prompt');
  control({action:'answer',flow:'b',id:a.id,value:'stale'});
  control({action:'answer',flow:'b',id:b.id,value:'not-stored'});
  await store(false);assert.equal((await event('error')).reason,'storage');
  control({...login,flow:'c'});const c=await event('prompt');
  control({action:'answer',flow:'c',id:c.id,value:'new-key'});
  const valid=await store();await event('done');
  assert.equal(valid.provider,'deepseek');assert.equal(valid.credentials.openai.key,key);
  assert.deepEqual(valid.credentials.deepseek,{type:'api_key',key:'new-key'});
  control({action:'use',provider:'openai',flow:'d'});assert.equal((await store()).provider,'openai');await event('done');
  control({action:'logout',provider:'openai',flow:'e'});const removed=await store();await event('done');
  assert.equal(removed.provider,'deepseek');assert(!removed.credentials.openai);
  control({action:'logout',provider:'deepseek',flow:'f'});assert.deepEqual(await store(),{});await event('done');
  send({type:'browse',path:'~'});await next('folders'); // no credentials or prompts on the task socket
  assert(!fs.existsSync(path.join(home,'.pi','agent','auth.json')));
});

// Use Pi's real callback server and OAuth adapters. Only token/provider HTTP
// traffic is simulated. No account, API credits or external service is needed.
function mockOAuth() {
  globalThis.fetch=async(url,{body})=>{
    if(String(url).endsWith('deviceauth/usercode')) return Response.json({device_auth_id:'private',user_code:'TEST-CODE',interval:1});
    if(String(url).endsWith('deviceauth/token')) return Response.json({authorization_code:'test',code_verifier:'test'});
    if(String(url)==='https://auth.openai.com/oauth/token') {
      const claims={'https://api.openai.com/auth':{chatgpt_account_id:'test-account'}};
      return Response.json({access_token:'test.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.test',refresh_token:'fake-refresh',expires_in:3600});
    }
    if(String(url)!=='https://auth.openai.com/api/accounts/oauth/token') return Response.json({error:{message:'offline'}},{status:401});
    const refresh=body.get('grant_type')==='refresh_token';
    if(body.get('client_id')!=='sonic-test' || (refresh?body.get('refresh_token')!=='first-refresh':body.get('code')!=='test-code'))
      throw Error('Unexpected token exchange');
    return Response.json({access_token:refresh?'next-access':'first-access',refresh_token:refresh?'next-refresh':'first-refresh',
      expires_in:3600,id_token:'placeholder',scope:'chatgpt.tokens.use.direct'});
  };
}

test('embedded: Pi Codex device login offers methods and stores only after the provider approves', {timeout:25000},async t=>{
  const {control,event,store,next}=await connect(t,true,null,{login:{},prelude:`(${mockOAuth})();`});
  await next('connected');
  control({action:'login',provider:'openai-codex',method:'oauth',flow:'device'});
  const methods=await event('prompt');assert.equal(methods.prompt.type,'select');
  assert(methods.prompt.options.some(o=>o.id==='browser'));
  control({action:'answer',flow:'device',id:methods.id,value:'device_code'});
  const {event:device}=await event('notify');assert.equal(device.type,'device_code');assert.equal(device.userCode,'TEST-CODE');
  assert(!JSON.stringify(device).includes('private'));
  const saved=await store();assert.equal(saved.provider,'openai-codex');
  assert.equal(saved.credentials['openai-codex'].accountId,'test-account');await event('done');
});

test('embedded: ChatGPT distinguishes exchange, permission, TLS and post-save sync failures without leaking responses', {timeout:35000},async t=>{
  const prelude=`(${mockOAuth})();
    const success=globalThis.fetch;
    globalThis.fetch=async(url,options)=>{
      switch(options.body.get('code')) {
        case 'refused':return new Response('private-token-response',{status:403});
        case 'scope':return Response.json({access_token:'private',refresh_token:'private',expires_in:3600,id_token:'private',scope:'openid'});
        case 'tls':throw new TypeError('fetch failed',{cause:{code:'CERT_HAS_EXPIRED'}});
        default:return success(url,options);
      }
    };
    const engine=loadEngine;
    loadEngine=async()=>{
      const deps=await engine();
      deps.runtime.ModelRuntime.prototype.synchronizeCredentialState=async function(id,op,c){
        throw new deps.runtime.CredentialSynchronizationError(id,op,c);
      };
      return deps;
    };`;
  const {control,event,store,next}=await connect(t,true,null,{login:{},prelude});await next('connected');
  for(const [code,detail] of [['refused',{reason:'exchange',status:403}],['scope',{reason:'scope'}],['tls',{reason:'tls'}],['test-code',null]]) {
    control({action:'login',provider:'openai',method:'oauth',deviceId:randomUUID(),flow:code});
    const auth=new URL((await event('notify')).event.url);await event('prompt');
    const target=new URL(auth.searchParams.get('redirect_uri'));
    target.search=new URLSearchParams({code,client_id:'sonic-test',state:auth.searchParams.get('state')});
    const page=await fetch(target);assert.equal(page.status,200);
    if(process.env.SONIC_EMBEDDED==='1') assert.match(await page.text(),/Return to Sonic/);
    assert.equal((await event('notify')).event.type,'progress');
    if(detail) assert.deepEqual(await event('error'),{action:'error',flow:code,...detail});
    else {assert.equal((await store()).provider,'openai');await event('done');}
  }
});

test('embedded: ChatGPT browser callback, login restore and Pi token rotation', {timeout:35000},async t=>{
  const prelude=`(${mockOAuth})();`,deviceId=randomUUID();
  const first=await connect(t,true,null,{login:{},prelude});await first.next('connected');
  first.control({action:'login',provider:'openai',method:'oauth',deviceId,flow:'browser'});
  const {event:browser}=await first.event('notify');assert.equal(browser.type,'auth_url');
  const auth=new URL(browser.url);assert.equal(auth.hostname,'auth.openai.com');
  assert.equal(auth.searchParams.get('ext_agent_host_id'),'urn:uuid:'+deviceId);
  assert.equal((await first.event('prompt')).prompt.type,'manual_code');
  const callback=new URL(auth.searchParams.get('redirect_uri'));assert.equal(callback.hostname,'127.0.0.1');
  callback.searchParams.set('code','test-code');callback.searchParams.set('client_id','sonic-test');
  callback.searchParams.set('state','wrong');assert.equal((await fetch(callback)).status,400);
  callback.searchParams.set('state',auth.searchParams.get('state'));assert.equal((await fetch(callback)).status,200);
  assert.equal((await first.event('notify')).event.type,'progress');
  const login=await first.store();await first.event('done');await first.kill();
  assert.equal(login.credentials.openai.refresh,'first-refresh');login.credentials.openai.expires=1;
  const second=await connect(t,true,first.home,{login,prelude});
  const {home:cwd}=await second.next('connected');
  second.send({type:'open',cwd,session:randomUUID()});
  assert.equal((await second.next('state')).model.provider,'openai');await second.until('ready');
  second.send({type:'prompt',message:'Test refresh'});
  const refreshed=await second.store();assert.equal(refreshed.credentials.openai.refresh,'next-refresh');
  assert.equal(refreshed.credentials.openai.access,'next-access');
  await second.kill();
});

// Stand-ins for the three runtimes: only the bridge's own routing is under test.
const fakeHarnesses=`
const fake=harness=>async(dir,{session},emit)=>{
  let busy=false,model='default';
  const log=event=>fs.appendFileSync(path.join(home,'log'),harness+' '+event+'\\n');
  log('open');
  return {close:async()=>log('close'),isBusy:()=>busy,
    replay:async()=>{emit({kind:'state',harness,model:{id:model}});emit({kind:'ready',busy});},
    command:async req=>{
      if(req.type==='set_model') {if(req.modelId==='missing') throw Error('Unknown model');model=req.modelId;}
      if(req.type==='prompt') {busy=true;emit({kind:'user',body:req.message});}
    }};
};
ensureCursorSdkInstalled=ensureOpencodeInstalled=ensureClaudeInstalled=async()=>{};
openDurable=fake('pi');openCursor=fake('cursor');openOpencode=fake('opencode');openClaude=fake('claude');
let listed=0;
listPiModels=async()=>{listed++;await new Promise(r=>setTimeout(r,50));return [{id:'listed'+listed}];};
`;

test('switching harness replaces the open runtime, applies the picked model and waits for a busy thread', {timeout:10000},async t=>{
  const {home,next,until,send}=await connect(t,true,undefined,{prelude:fakeHarnesses});await next('connected');
  const open={type:'open',session:randomUUID(),cwd:home};
  send({...open,harness:'pi',model:{provider:'p',id:'one'}});
  let state=await until('state');assert.equal(state.harness,'pi');assert.equal(state.model.id,'one');await until('ready');
  send({...open,epoch:2,harness:'cursor',model:{provider:'cursor',id:'two'}});
  state=await until('state');assert.equal(state.harness,'cursor');assert.equal(state.model.id,'two');await until('ready');
  assert.equal(fs.readFileSync(path.join(home,'log'),'utf8'),'pi open\npi close\ncursor open\n');
  // Reopening without naming one, as older stored threads do, keeps it.
  send({...open,epoch:3});assert.equal((await until('state')).harness,'cursor');await until('ready');
  send({type:'prompt',epoch:3,message:'Go'});await until('user');
  send({...open,epoch:4,harness:'opencode'});
  const error=await next('error');assert.equal(error.command,'open');assert.match(error.error,/finish/);
});

test('reply chunks are joined, and sent before any other event', {timeout:10000},async t=>{
  const prelude=fakeHarnesses+`;openHarness=async(dir,thread,emit)=>({
    replay:async()=>{emit({kind:'ready'});},close:async()=>{},isBusy:()=>false,
    command:async()=>{
      for(const body of ['a','b','c']) emit({kind:'delta',body});
      emit({kind:'tool',id:'1'});
      emit({kind:'delta',body:'d'});emit({kind:'delta',body:'e'});
    }});`;
  const {home,next,until,send}=await connect(t,true,undefined,{prelude});await next('connected');
  send({type:'open',session:randomUUID(),cwd:home,epoch:1,harness:'pi'});await until('ready');
  send({type:'prompt',epoch:1,message:'Go'});
  const first=await next('delta');assert.equal(first.body,'abc');assert.equal(first.epoch,1);
  await next('tool');
  assert.equal((await next('delta')).body,'de'); // By the timer: nothing follows it.
});

test('harness models list without opening a thread and share one request', {timeout:10000},async t=>{
  const {home,next,send}=await connect(t,true,undefined,{prelude:fakeHarnesses});await next('connected');
  send({type:'harness_models',id:'1',harness:'pi'});send({type:'harness_models',id:'2',harness:'pi'});
  for(const id of ['1','2']) {
    const list=await next('harness_models');
    assert.equal(list.id,id);assert.equal(list.harness,'pi');assert.deepEqual(list.models,[{id:'listed1'}]);
  }
  send({type:'harness_models',id:'3',harness:'other'});
  const error=await next('error');assert.equal(error.harness,'other');assert.match(error.error,/Unknown harness/);
  assert(!fs.existsSync(path.join(home,'log')));
});

// Stand-ins for the Claude and OpenCode SDKs. A prompt with "delegate:<json>" calls the
// `subagent` tool with that JSON over the same transport the real client uses.
const fakeClaude=`
export async function getSessionMessages() {return [];}
export function query({prompt,options}) {
  const out=[];let wake=()=>{},closed=false;
  const push=m=>{out.push(m);wake();};
  async function call(args) {
    const {instance}=options.mcpServers.sonic,waiting=new Map(),transport={start:async()=>{},send:async m=>waiting.get(m.id)?.(m.result)};
    await instance.connect(transport);
    const ask=(id,method,params)=>new Promise(r=>{waiting.set(id,r);transport.onmessage({jsonrpc:'2.0',id,method,params});});
    const {tools}=await ask(1,'tools/list');
    if(tools[0].name!=='subagent' || !options.allowedTools.includes('mcp__sonic__subagent')) throw Error('tool missing');
    return (await ask(2,'tools/call',{name:'subagent',arguments:args})).content[0].text;
  }
  (async()=>{for await(const m of prompt) {
    const text=m.message.content.at(-1).text,json=text.match(/delegate:(.*)/)?.[1];
    if(text.includes('hang')) continue;
    const body=json?await call(JSON.parse(json)):'Claude '+(options.model || 'default')+' did: '+text+(options.allowedTools?.includes('mcp__sonic__subagent')?'':' (no tools)');
    push({type:'assistant',message:{content:[{type:'text',text:body}]}});
    push({type:'result',subtype:'success',is_error:false});
  }})();
  return {close(){closed=true;wake();},interrupt:async()=>{push({type:'result',subtype:'success',is_error:false});},
    initializationResult:async()=>({models:[{value:'default',displayName:'Default'},{value:'haiku',displayName:'Haiku'}]}),
    async *[Symbol.asyncIterator]() {while(!closed) {while(out.length) yield out.shift();if(!closed) await new Promise(r=>{wake=r;});}}};
}`;
const fakeOpencode=`
const sessions={},servers={},streams=new Set();
const publish=event=>{for(const push of streams) push(event);};
export const isUnauthorizedError=()=>false;
export const OpenCode={make:({headers})=>{
  if(headers.Authorization!=='Basic '+Buffer.from('opencode:secret').toString('base64')) throw Error('password');
  const model=(id,name)=>({providerID:'mock',id,name,enabled:true,capabilities:{input:['text']},limit:{context:1}});
  async function run(s,text) {
    const emit=(type,data={})=>publish({type:'session.'+type,data:{sessionID:s.id,...data}});
    await new Promise(r=>setTimeout(r));emit('execution.started');
    if(text.includes('fail')) return emit('execution.failed',{error:{message:'Quota exceeded'}});
    const json=text.match(/delegate:(.*)/)?.[1];
    let body='OpenCode '+s.model.id+' did: '+text+(/You are a subagent/.test(s.system)?' as a subagent':'');
    if(json) {
      const rule=t=>s.permissions.findLast(r=>new RegExp('^'+r.action.replaceAll('*','.*')+'$').test(t))?.effect;
      const name=Object.keys(servers).find(n=>rule(n+'_subagent')==='allow'),config=servers[name];
      const post=(headers,message)=>fetch(config.url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:7,...message})});
      if((await post({},{method:'tools/list'})).status!==401) throw Error('endpoint is open');
      if((await post(config.headers,{id:undefined,method:'notifications/initialized'})).status!==202) throw Error('notification');
      if(rule('sonic_00000000_subagent')!=='deny' || rule('shell')!=='ask' || rule('subagent')!=='deny') throw Error('permissions');
      const reply=await (await post(config.headers,{method:'tools/call',params:{name:'subagent',arguments:JSON.parse(json)}})).text();
      body=JSON.parse(reply.match(/^data: (.*)$/m)[1]).result.content[0].text;
    }
    emit('text.ended',{text:body});emit('execution.succeeded');
  }
  return {
    server:{info:async()=>({version:'2.6.7'})},
    event:{async *subscribe(_,{signal}) {
      const out=[{type:'server.connected',data:{}}];let wake=()=>{};
      const push=e=>{out.push(e);wake();};streams.add(push);signal.addEventListener('abort',()=>wake());
      while(!signal.aborted) {while(out.length) yield out.shift();await new Promise(r=>{wake=r;});}
    }},
    model:{list:async()=>({data:[model('m','M'),model('n','N')]})},
    message:{list:async()=>({data:[],cursor:{}})},
    experimental:{mcp:{add:async({server,config})=>{servers[server]=config;},remove:async({server})=>{delete servers[server];}},
      session:{instructions:{entry:{put:async({sessionID,value})=>{sessions[sessionID].system=value;}}}}},
    session:{active:async()=>({}),interrupt:async()=>{},
      create:async o=>{const s={...o,id:'ses_'+Object.keys(sessions).length};sessions[s.id]=s;return s;},
      get:async({sessionID})=>{if(!sessions[sessionID]) throw Object.assign(Error('gone'),{_tag:'SessionNotFoundError'});return sessions[sessionID];},
      update:async()=>{},switchModel:async o=>{sessions[o.sessionID].model=o.model;},
      prompt:async({sessionID,text})=>{void run(sessions[sessionID],text).catch(err=>publish({type:'session.execution.failed',data:{sessionID,error:{message:err.message}}}));}}
  };
}};`;
function installHarnesses(home) {
  const write=(name,body)=>{const file=path.join(home,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body,{mode:0o755});};
  const version=require('../android/runtime/source.cjs').read('claude-sdk.ts').match(/VERSION = '([^']+)/)[1];
  const claude='.sonic/claude/node_modules/@anthropic-ai/claude-agent-sdk/',opencode='.sonic/opencode/node_modules/@opencode/client/';
  write(claude+'package.json',JSON.stringify({version,type:'module'}));write(claude+'sdk.mjs',fakeClaude);
  const pinned=require('../android/runtime/source.cjs').read('opencode-sdk.ts').match(/VERSION = '([^']+)/)[1];
  write(opencode+'package.json',JSON.stringify({version:pinned,type:'module'}));write(opencode+'dist/promise/index.js',fakeOpencode);
  write('fake/claude','ELF');
  return {PATH:path.join(home,'fake')+path.delimiter+process.env.PATH,OPENCODE_SERVER_URL:'http://127.0.0.1:9',OPENCODE_PASSWORD:'secret'};
}
async function mixed(t) {
  const home=fs.mkdtempSync(path.join(process.env.TMPDIR,'pocket-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const env=installHarnesses(home),start=()=>connect(t,true,home,{env});
  return {home,start,...await start()};
}
// Runs one parent to completion. Returns its children by harness and its answer.
async function runParent({next},session) {
  const children={};let answer;
  for(;;) {
    const e=JSON.parse((await next()).value);
    if(e.kind==='subagent') children[e.thread.harness]=e.thread;
    if(e.kind==='error') assert.fail(JSON.stringify(e));
    if(e.session!==session) continue;
    if(e.kind==='answer' && e.body) answer=e.body;
    if(e.kind==='idle') return {children,answer,failed:e.failed};
  }
}

for(const harness of ['pi','claude','opencode']) {
  test(`a ${harness} thread runs subagents on every other harness and gets their reports`,{timeout:30000},async t=>{
    const bridge=await mixed(t),{home,until,send}=bridge;await until('connected');
    const tasks=[{task:'Pi part',harness:'pi'},{task:'Claude part',harness:'claude',model:'haiku'},{task:'OpenCode part',harness:'opencode',model:'mock:n'}];
    const requests=await mockProvider(t,home,({messages})=>{
      const text=JSON.stringify(messages);
      if(messages.some(m=>m.role==='tool')) return {content:'Summary: '+text};
      return text.includes('delegate:')?{tasks}:{content:'Pi report'};
    });
    const session=randomUUID();send({type:'open',cwd:home,session,harness});await until('ready');
    send({type:'prompt',session,message:'delegate:'+JSON.stringify({tasks})});
    const {children,answer}=await runParent(bridge,session);
    assert.match(answer,/Subagent 1 \(pi\): Pi report/);
    assert.match(answer,/Subagent 2 \(claude\): Claude haiku did: Claude part/);
    assert.match(answer,/Subagent 3 \(opencode\): OpenCode n did: OpenCode part as a subagent/);
    assert(requests.length>0);
    for(const id of ['pi','claude','opencode']) {assert.equal(children[id].parent,session);assert.equal(children[id].depth,1);}
    assert.equal(children.claude.model.name,'Haiku');
    // Both sides of the link survive reopening, whichever harness stores them.
    send({type:'open',cwd:home,session,harness,epoch:2});
    assert.deepEqual((await until('state')).lineage.children.map(c=>c.harness),['pi','claude','opencode']);await until('ready');
    send({type:'open',cwd:home,session:children.claude.session,epoch:3});
    const state=await until('state');assert.equal(state.harness,'claude');assert.equal(state.model.id,'haiku');assert.equal(state.lineage.self.parent,session);
  });
}

test('subagent failures, unknown models and the depth limit reach the parent',{timeout:30000},async t=>{
  const bridge=await mixed(t),{home,next,until,send}=bridge;await until('connected');
  let epoch=0;
  const ask=async tasks=>{
    const session=randomUUID();send({type:'open',cwd:home,session,harness:'claude',epoch:++epoch});await until('ready');
    send({type:'prompt',session,epoch,message:'delegate:'+JSON.stringify({tasks})});
    return (await runParent(bridge,session)).answer;
  };
  assert.match(await ask([{task:'fail',harness:'opencode'}]),/Failed: Quota exceeded/);
  assert.match(await ask([{task:'x',model:'gpt'}]),/claude has no model “gpt”/);
  assert.match(await ask([{task:'x',harness:'cursor'}]),/Sign in to Cursor|cursor is not set up/);
  assert.match(await ask([{task:'x',harness:'vim'}]),/Unknown harness/);
  assert.match(await ask([null]),/destructure/); // Malformed arguments are a tool error, not a dead connection.
  assert.match(await ask([{task:'delegate:'+JSON.stringify({tasks:[{task:'leaf'}]})}]),/did: leaf \(no tools\)/);
  // The same limit applies to subagents the user starts.
  const root=randomUUID();send({type:'open',cwd:home,session:root,harness:'claude',epoch:++epoch});await until('ready');
  send({type:'subagent',epoch,message:'hang',harness:'claude',model:{provider:'claude',id:'haiku'}});
  const child=(await until('subagent')).thread;assert.equal(child.model.id,'haiku');
  send({type:'open',cwd:home,session:child.session,epoch:++epoch});assert((await until('ready')).busy);
  send({type:'subagent',epoch,message:'hang'});const leaf=(await until('subagent')).thread;assert.equal(leaf.depth,2);
  send({type:'open',cwd:home,session:leaf.session,epoch:++epoch});await until('ready');
  send({type:'subagent',epoch,message:'hang'});
  let e;do e=JSON.parse((await next()).value);while(e.kind!=='error');assert.match(e.error,/two levels/);
});

test('a restarted Pi parent reuses a finished Claude report and continues an unfinished one',{timeout:30000},async t=>{
  let bridge=await mixed(t);const {home,start}=bridge;await bridge.until('connected');
  const requests=await mockProvider(t,home,({messages})=>messages.some(m=>m.role==='tool')?{content:'Summary'}:
    {tasks:[{task:'quick',harness:'claude'},{task:'hang',harness:'claude'}]});
  const session=randomUUID();bridge.send({type:'open',cwd:home,session});await bridge.until('ready');
  bridge.send({type:'prompt',message:'Go'});
  const seen=new Set();let finished=false;
  while(seen.size<2 || !finished) {
    const e=JSON.parse((await bridge.next()).value);
    if(e.kind==='subagent') seen.add(e.thread.session);
    if(e.kind==='idle') {assert(seen.has(e.session));finished=true;}
  }
  await bridge.kill();
  // The second run answers instead of hanging.
  const sdk=path.join(home,'.sonic/claude/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs');
  fs.writeFileSync(sdk,fakeClaude.replace("if(text.includes('hang')) continue;",'').replace("'Claude '","'Second run '"));
  bridge=await start();await bridge.until('connected');bridge.send({type:'open',cwd:home,session});
  await runParent(bridge,session);
  const reports=requests.at(-1).messages.at(-1).content,text=typeof reports==='string'?reports:JSON.stringify(reports);
  assert.match(text,/Subagent 1 \(claude\): Claude default did: quick/);
  assert.match(text,/Subagent 2 \(claude\): Second run[^]*Continue the task[^]*hang/);
});

test('composer: files, skills given to the model but not shown, and compaction', {timeout:30000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  const requests=await mockProvider(t,home,()=>({content:'word '.repeat(9000)}));
  const cwd=path.join(home,'work'),write=(file,body)=>{fs.mkdirSync(path.dirname(path.join(home,file)),{recursive:true});fs.writeFileSync(path.join(home,file),body);};
  write('work/src/app.js','');write('work/node_modules/app.js','');write('work/.git-no/app.js','');
  write('work/.agents/skills/tidy/SKILL.md','---\nname: tidy\ndescription: >\n  Clean\n  things\n---\nSweep the floor.');
  write('.pi/agent/skills/more/plan/SKILL.md','---\ndescription: "Plan: it"\n---\nThink.');
  const open={type:'open',session:randomUUID(),cwd};send(open);await until('ready');
  send({type:'files',id:'f',query:'apjs'});assert.deepEqual((await until('files')).files,['src/app.js']);
  send({type:'commands',id:'c'});
  assert.deepEqual((await until('commands')).skills,[{name:'tidy',description:'Clean things'},{name:'plan',description:'Plan: it'}]);
  send({type:'prompt',message:'use $gone',skills:['gone']});
  const refused=await next('error');assert.equal(refused.command,'prompt');assert.match(refused.error,/no longer available/);
  send({type:'prompt',message:'use $tidy',skills:['tidy']});
  assert.equal((await until('user')).body,'use $tidy');await until('idle');
  assert.match(JSON.stringify(requests[0].messages.at(-1)),/use \$tidy.*Sweep the floor/);
  for(let i=0;i<2;i++) {send({type:'prompt',message:'more'});await until('idle');}
  send({type:'prompt',message:'/compact keep names',compact:true});
  assert.equal((await until('user')).body,'/compact keep names');
  assert.match((await until('notice')).body,/Context compacted/);await until('idle');
  assert.match(JSON.stringify(requests.at(-1).messages),/Additional focus: keep names/);
  send({...open,epoch:2});assert.equal((await until('user')).body,'use $tidy');
  assert.equal((await until('notice')).body,'Context compacted.');assert(!(await until('ready')).busy);
  send({type:'prompt',epoch:2,message:'/compact',compact:true});
  assert.match((await until('notice')).body,/Nothing to compact|compacted/);await until('idle');
});

test('a routine runs unopened in a new thread, denying or waiting on approvals as told',{timeout:30000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  const requests=await mockProvider(t,home,(_,n)=>n%2?{command:'echo ran > routine.txt'}:{content:'Reported'});
  const routine=unattended=>({type:'routine',session:randomUUID(),cwd:home,harness:'pi',approvals:'edits',unattended,message:'Check'});
  const file=path.join(home,'routine.txt');
  const deny=routine('deny');send(deny);
  // Nothing but the outcome reaches Android: no approval to answer.
  const idle=await next('idle');
  assert.equal(idle.session,deny.session);assert(!idle.failed);
  assert(!fs.existsSync(file));assert.match(JSON.stringify(requests.at(-1).messages),/not approved/);
  const pause=routine('pause');send(pause);
  const approval=await until('approval');assert.equal(approval.session,pause.session);
  send({type:'decision',session:pause.session,request:approval.id,value:'Allow once'});
  assert.equal((await until('idle')).session,pause.session);
  assert.equal(fs.readFileSync(file,'utf8'),'ran\n');
  send({type:'routine',session:randomUUID(),cwd:path.join(home,'gone'),harness:'pi',message:'Check'});
  assert.equal((await next('error')).command,'prompt');
});

test('GitHub answers over the bridge: no account, a bad token, and a folder without Git', {timeout:30000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  send({type:'github_account',action:'status',id:'a'});
  assert.deepEqual(await next('github_account'),{kind:'github_account',id:'a',epoch:1,action:'status',account:null});
  send({type:'github_account',action:'save',value:'nope',id:'b'});
  const failed=await next('error');assert.deepEqual([failed.command,failed.id,failed.action],['github_account','b','save']);
  send({type:'github',action:'overview',id:'c'});assert.match((await next('error')).error,/Open a project/);
  await mockProvider(t,home,()=>({content:'Done'}));
  send({type:'open',session:randomUUID(),cwd:home});await until('ready');
  send({type:'github',action:'overview',id:'d'});
  const answer=await until('github');assert.deepEqual([answer.id,answer.setup],['d','git']);
});

test('agent checks wait for the first thread to open, and code is cached without Pi',async t=>{
  const home=fs.mkdtempSync(path.join(process.env.TMPDIR,'pocket-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  fs.mkdirSync(path.join(home,'.sonic'));
  const prelude=`availableHarnesses=()=>['claude'];harnessStatus=async()=>'ready';
    openHarness=async(dir,thread,emit)=>{await new Promise(resolve=>setTimeout(resolve,500));
      return {replay:async()=>emit({kind:'ready'}),close:async()=>{},isBusy:()=>false,command:async()=>{}};};`;
  const {next,send}=await connect(t,true,home,{prelude,env:{SONIC_RUNTIME:''}});
  const hello=await next('connected');assert.equal(hello.cursor,undefined);
  send({type:'harness_status'});send({type:'open',session:randomUUID(),cwd:home});
  await next('ready');
  const kinds=[JSON.parse((await next()).value),JSON.parse((await next()).value)];
  assert.equal(kinds.find(e=>e.kind==='harness_status').state,'ready');
  assert.equal(kinds.find(e=>e.kind==='cursor_auth_status').cursor.sdkReady,false);
  assert(fs.existsSync(path.join(home,'.sonic','cache','code')));
});

test('an agent that is off is refused everywhere, also after a restart, and finishes a running task first',async t=>{
  const home=fs.mkdtempSync(path.join(process.env.TMPDIR,'pocket-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const prelude=`harnessStatus=async()=>'ready';openHarness=async(dir,thread,emit)=>{
    thread.harness=Effect.runSync(resolveHarness(dir,thread.session,thread.harness));let busy=false;
    return {replay:async()=>emit({kind:'ready'}),close:async()=>emit({kind:'notice'}),isBusy:()=>busy,command:async req=>{
      if(req.type==='prompt') {busy=true;emit({kind:'user',body:req.message});}
      if(req.type==='abort') {busy=false;emit({kind:'idle'});}
    }};};`;
  let {next,send,kill}=await connect(t,true,home,{prelude});await next('connected');
  const session=randomUUID();
  send({type:'open',session,cwd:home,harness:'cursor'});await next('ready');
  send({type:'prompt',message:'Go'});await next('user');
  send({type:'agents_off',off:['cursor','nonsense']});send({type:'abort'});await next('idle'); // Still answered.
  send({type:'prompt',message:'More'});assert.match((await next('error')).error,/Open a project/);
  send({type:'open',session,cwd:home,harness:'cursor'});assert.match((await next('error')).error,/Cursor is turned off/);
  send({type:'harness_models',harness:'cursor'});assert.match((await next('error')).error,/Cursor is turned off/);
  await kill();
  ({next,send}=await connect(t,true,home,{prelude}));await next('connected');
  send({type:'routine',session:randomUUID(),cwd:home,harness:'cursor',message:'Go'});
  assert.match((await next('error')).error,/Cursor is turned off/);
  send({type:'harness_status'});
  const seen=[];for(let i=0;i<5;i++) seen.push((await next('harness_status')).harness);
  assert.deepEqual(seen.sort(),['antigravity','claude','codex','opencode','pi']);
  send({type:'agents_off',off:[]});send({type:'open',session,cwd:home,harness:'cursor'});await next('ready');
});

test('subagent tools offer only the agents that are on when a thread opens',async t=>{
  const prelude=`openHarness=async(dir,thread,emit)=>({close:async()=>{},isBusy:()=>false,command:async()=>{},
    replay:async()=>emit({kind:'ready',offered:subagentTools().map(tool=>(tool.inputSchema.properties.harness || tool.inputSchema.properties.tasks.items.properties.harness).enum)})});`;
  const {home,next,send}=await connect(t,true,undefined,{prelude});await next('connected');
  const offered=async()=>{send({type:'open',session:randomUUID(),cwd:home});return (await next('ready')).offered;};
  assert((await offered()).every(ids=>ids.includes('cursor') && ids.length===6));
  send({type:'agents_off',off:['cursor']});
  const left=await offered();assert.equal(left.length,2);assert(left.every(ids=>!ids.includes('cursor') && ids.length===5));
});

test('Pi previews and publishes a visual, which history can show again',{timeout:30000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  const page={html:'<h1>Hi</h1>'};
  const requests=await mockProvider(t,home,(_,n)=>n===1?{call:['html_preview',page]}:n===2?{call:['html_render',{title:'Hello',...page}]}:{content:'Done'});
  const open={type:'open',session:randomUUID(),cwd:home};send(open);await until('ready');
  send({type:'prompt',message:'Show me'});
  const preview=await until('html_preview');assert.equal(preview.html,page.html);
  send({type:'html_previewed',id:preview.id,width:360,height:80,pageWidth:360,console:[],image:'iVBORw0KGgo='});
  assert.match((await until('result')).body,/360 CSS px wide, 80 px tall/);
  const shown=await until('tool');assert.equal(shown.name,'html_render');assert.equal(shown.label,'Hello');
  const id=/\[render:([0-9a-f]{64})\]/.exec((await until('result')).body)[1];
  await until('idle');assert.match(JSON.stringify(requests[1].messages),/image/);
  send({type:'render',id:'9',render:id});assert.equal((await until('render')).html,page.html);
  send({type:'render',id:'10',render:'../x'});assert.equal((await next('error')).id,'10');
  send({...open,epoch:2});
  let body='';while(!body.includes(id)) body=(await until('result')).body;
});

const gitIn = cwd => (...args)=>execFileSync('git',['-c','user.name=t','-c','user.email=t@t',...args],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']});
function repository(home,name='repo') {
  const cwd=path.join(home,name),git=gitIn(cwd),write=(file,body)=>{fs.mkdirSync(path.dirname(path.join(cwd,file)),{recursive:true});fs.writeFileSync(path.join(cwd,file),body);};
  fs.mkdirSync(cwd);git('init','-q','-b','main');
  write('kept.txt','kept\n');write('edited.txt','before\n');write('deleted.txt','deleted\n');write('.gitignore','ignored.txt\n');
  git('add','.');git('commit','-qm','one');
  return {cwd,git,write,read:file=>fs.readFileSync(path.join(cwd,file),'utf8'),has:file=>fs.existsSync(path.join(cwd,file))};
}

test('a turn’s file changes are undone and redone, without touching later work or the index', {timeout:30000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  const repo=repository(home),{cwd,git}=repo;
  const commands=['echo agent > edited.txt; rm deleted.txt; mkdir -p new/deep; echo made > new/deep/a.txt; echo also > other.txt; chmod +x kept.txt; echo x > ignored.txt'];
  const requests=await mockProvider(t,home,({messages})=>messages.at(-1).role!=='tool' && commands.length?{command:commands.shift()}:{content:'Done'});
  // Uncommitted work from before the turn, one part of it staged.
  repo.write('edited.txt','mine\n');repo.write('staged.txt','staged\n');git('add','staged.txt');
  const index=()=>git('status','--porcelain','staged.txt','edited.txt');
  const open={type:'open',cwd,session:randomUUID(),approvals:'full'};
  send(open);await until('ready');
  send({type:'prompt',message:'Change things'});await until('idle');
  const turn=await next('turn');
  assert.equal(turn.title,'Change things');assert(turn.latest);assert(!turn.committed);assert.equal(turn.count,5);
  assert.deepEqual(turn.files.map(file=>[file.path,file.status]),[['deleted.txt','D'],['edited.txt','M'],['kept.txt','M'],['new/deep/a.txt','A'],['other.txt','A']]);
  assert.deepEqual([turn.files[1].added,turn.files[1].deleted],[1,1]);
  assert(!git('status','--porcelain').includes('sonic-index'));assert.equal(git('branch','--list').trim(),'* main');
  // The user changes one of them afterwards.
  repo.write('other.txt','mine now\n');
  const staged=index();
  send({type:'undo_turn',id:'u',turn:turn.turn});
  const undone=await next('undo_turn');
  assert.equal(undone.restored,4);assert.deepEqual(undone.kept,['other.txt']);assert.equal(undone.next,null);
  assert.equal(repo.read('edited.txt'),'mine\n');assert.equal(repo.read('deleted.txt'),'deleted\n');assert(!repo.has('new'));
  assert.equal(repo.read('other.txt'),'mine now\n');assert.equal(repo.read('ignored.txt'),'x\n');
  assert.equal(fs.statSync(path.join(cwd,'kept.txt')).mode&0o111,0);assert.equal(index(),staged);
  send({type:'undo_turn',turn:turn.turn});assert.match((await next('error')).error,/can no longer/);
  send({type:'undo_turn',turn:turn.turn,redo:true});assert.equal((await next('undo_turn')).restored,4);
  assert.equal(repo.read('edited.txt'),'agent\n');assert.equal(repo.read('new/deep/a.txt'),'made\n');assert(!repo.has('deleted.txt'));
  // The agent hears of it with the next message, and the transcript doesn't show that.
  send({type:'undo_turn',turn:turn.turn});await next('undo_turn');
  send({type:'prompt',message:'Next'});
  assert.equal((await until('user')).body,'Next');await until('idle');
  const heard=JSON.stringify(requests.at(-1).messages);
  assert.match(heard,/The user has undone the file changes you made for “Change things”: deleted\.txt, edited\.txt/);
  send({...open,epoch:2});assert.equal((await until('user')).epoch,2);assert.equal((await until('ready')).epoch,2);
  send({type:'prompt',epoch:2,message:'Again'});await until('idle');
  assert.equal(JSON.stringify(requests.at(-1).messages).match(/The user has undone/g).length,1);
});

test('files are committed from the app: chosen ones, on a new branch, and a merge only whole', {timeout:30000},async t=>{
  const {home,next,send}=await connect(t,true,undefined,{env:{GIT_CONFIG_NOSYSTEM:'1'}});await next('connected');
  const repo=repository(home),{cwd,git}=repo;
  const commit=async props=>{send({type:'commit',id:'c',project:cwd,...props});return JSON.parse((await next()).value);};
  repo.write('edited.txt','after\n');repo.write('new [a].txt','new\n');git('mv','kept.txt','moved.txt');git('rm','-q','deleted.txt');
  assert.match((await commit({message:' ',paths:['edited.txt']})).error,/Write a message/);
  assert.match((await commit({message:'x',paths:['gone.txt']})).error,/files have changed/);
  assert.equal((await commit({message:'x',paths:['edited.txt']})).identity,true);
  assert.equal(git('log','--oneline').trim().split('\n').length,1);
  const named={name:'Ada',email:'ada@example.com'};
  assert.match((await commit({message:'x',paths:['edited.txt'],branch:'no good',...named})).error,/valid branch name/);
  const first=await commit({message:'Two files\n\nAnd why.',paths:['edited.txt','new [a].txt'],branch:'work'});
  assert.equal(first.kind,'commit');assert.equal(first.branch,'work');assert.equal(first.commit,git('rev-parse','--short','HEAD').trim());
  assert.equal(git('log','-1','--format=%an %ae %B').trim(),'Ada ada@example.com Two files\n\nAnd why.');
  assert.deepEqual(git('show','--format=','--name-only','HEAD').trim().split('\n'),['edited.txt','new [a].txt']);
  // What was staged and not chosen still is.
  assert.equal(git('status','--porcelain'),'D  deleted.txt\nR  kept.txt -> moved.txt\n');
  assert.equal((await commit({message:'Move and delete',paths:['deleted.txt','moved.txt']})).kind,'commit');
  assert.equal(git('status','--porcelain'),'');
  // Both sides of a conflict, then its resolution.
  git('switch','-q','main');repo.write('edited.txt','main\n');git('commit','-qam','main');
  assert.throws(()=>git('merge','work'));
  assert.match((await commit({message:'x',paths:['edited.txt']})).error,/Resolve the conflicts/);
  repo.write('edited.txt','both\n');git('add','edited.txt');
  assert.match((await commit({message:'x',paths:['edited.txt']})).error,/A merge is in progress/);
  send({type:'changes',project:cwd});
  const all=(await next('changes')).files.map(file=>file.path);
  assert.equal((await commit({message:'Merge work',paths:all})).kind,'commit');
  assert.equal(git('log','-1','--format=%P').trim().split(' ').length,2);assert.equal(git('status','--porcelain'),'');
});

test('a separate copy is made, merged back and removed, and never at the cost of work', {timeout:30000},async t=>{
  const {home,next,send}=await connect(t);await next('connected');
  const repo=repository(home),{cwd,git}=repo;git('config','user.name','t');git('config','user.email','t@t');
  const copy=async (action,project)=>{send({type:'copy',id:'w',action,project});return JSON.parse((await next()).value);};
  repo.write('edited.txt','not committed\n');
  const made=await copy('create',cwd);
  assert.equal(made.project,cwd);assert.equal(made.left,1);assert.match(made.branch,/^sonic\/[0-9a-f]{8}$/);
  const inside=gitIn(made.cwd);
  assert.equal(fs.readFileSync(path.join(made.cwd,'edited.txt'),'utf8'),'before\n');assert.equal(git('branch','--show-current').trim(),'main');
  assert.match((await copy('merge',cwd)).error,/not a separate copy/);assert.match((await copy('remove',cwd)).error,/not a separate copy/);
  assert.match((await copy('merge',made.cwd)).error,/nothing to merge/);
  fs.writeFileSync(path.join(made.cwd,'from-copy.txt'),'copy\n');
  const state=await copy('state',made.cwd);
  assert.deepEqual([state.project,state.branch,state.into,state.changed,state.ahead],[cwd,made.branch,'main',1,0]);
  assert.match((await copy('merge',made.cwd)).error,/Commit the changes/);assert.match((await copy('remove',made.cwd)).error,/uncommitted changes/);
  inside('add','.');inside('commit','-qm','in the copy');
  assert.equal((await copy('merge',made.cwd)).into,'main');
  assert.equal(repo.read('from-copy.txt'),'copy\n');assert.equal(repo.read('edited.txt'),'not committed\n');
  assert.equal((await copy('remove',made.cwd)).branch,'');
  assert(!fs.existsSync(made.cwd));assert.equal(git('branch','--list').trim(),'* main');
  // A merge that conflicts leaves the project as it was. An unmerged branch outlives its copy.
  git('commit','-qam','ours');
  const second=await copy('create',cwd),there=gitIn(second.cwd);
  fs.writeFileSync(path.join(second.cwd,'edited.txt'),'theirs\n');there('commit','-qam','theirs');
  repo.write('edited.txt','ours again\n');git('commit','-qam','ours again');
  assert.match((await copy('merge',second.cwd)).error,/same lines/);
  assert.equal(git('status','--porcelain'),'');assert.equal(repo.read('edited.txt'),'ours again\n');
  assert.equal((await copy('remove',second.cwd)).branch,second.branch);
  assert.match(git('branch','--list'),new RegExp(second.branch));
});

test('an approval can be answered without an epoch, as its notification does', {timeout:30000},async t=>{
  const {home,next,until,send}=await connect(t);await next('connected');
  await mockProvider(t,home,(_,n)=>n===1?{command:'echo yes > out.txt'}:{content:'Done'});
  const session=randomUUID();
  send({type:'open',cwd:home,session,epoch:3});await until('ready');
  send({type:'prompt',session,epoch:3,message:'Go'});
  const {id}=await until('approval');
  send({type:'decision',session,epoch:undefined,request:'stale',value:'Allow once'});assert.equal((await next('error')).command,'decision');
  send({type:'decision',session,epoch:undefined,request:id,value:'Allow once'});await until('idle');
  assert.equal(fs.readFileSync(path.join(home,'out.txt'),'utf8'),'yes\n');
});

test('the latest release is read from GitHub, and anything unexpected is refused', {timeout:30000},async t=>{
  const release={tag_name:'v1.2.3',html_url:'https://github.com/harsh-m-patil/sonic/releases/tag/v1.2.3',body:'Notes',
    assets:[{name:'SHA256SUMS'},{name:'Sonic.apk',size:5,digest:'sha256:'+'a'.repeat(64),browser_download_url:'https://github.com/harsh-m-patil/sonic/releases/download/v1.2.3/Sonic.apk'}]};
  const elsewhere={...release,assets:[{...release.assets[1],browser_download_url:'https://example.com/Sonic.apk'}]};
  const prelude=`const answers=${JSON.stringify([release,elsewhere,{...release,html_url:'https://example.com/x'},{...release,tag_name:'nightly'},null])};
    globalThis.fetch=async url=>{if(url!=='https://api.github.com/repos/harsh-m-patil/sonic/releases/latest') throw Error(url);
      const answer=answers.shift();return answer?new Response(JSON.stringify(answer)):new Response('',{status:403});};`;
  const {next,send}=await connect(t,true,undefined,{prelude});await next('connected');
  send({type:'update'});const found=await next('update');
  assert.equal(found.version,'1.2.3');assert.equal(found.url,release.html_url);assert.equal(found.body,'Notes');
  assert.deepEqual(found.apk,{url:release.assets[1].browser_download_url,sha:'a'.repeat(64),bytes:5});
  send({type:'update'});assert.equal((await next('update')).apk,undefined);
  send({type:'update'});assert.match((await next('error')).error,/could not be read/);
  send({type:'update'});assert.match((await next('error')).error,/could not be read/);
  send({type:'update'});assert.match((await next('error')).error,/403/);
});

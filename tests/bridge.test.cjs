const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const {randomUUID,randomBytes} = require('node:crypto');
const {spawn,execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const source = ['bridge.cjs','durable.cjs'].map(file=>fs.readFileSync(path.join(__dirname,'../android/assets',file),'utf8')).join('\n');

async function connect(t, valid=true, existingHome) {
  const home = existingHome || fs.mkdtempSync(path.join(process.env.TMPDIR,'pocket-')); 
  const server = net.createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const connected = new Promise(resolve=>server.once('connection',resolve));
  const child = spawn(process.execPath,['-e',source,String(server.address().port)],{
    env:{PATH:process.env.PATH, PREFIX:process.env.PREFIX, TMPDIR:process.env.TMPDIR, HOME:home, PI_OFFLINE:'1',
      SONIC_RUNTIME:process.env.SONIC_RUNTIME || path.join(__dirname,'../build/durable')},
    stdio:['pipe','inherit','inherit']});
  const exited = new Promise(r=>child.on('exit',r));
  const keys = [0,1].map(()=>randomBytes(32).toString('hex'));
  child.stdin.end(keys.join(' ')+'\n');
  const socket = await connected;
  server.close();
  t.after(async()=>{socket.destroy(); await exited; if(!existingHome) fs.rmSync(home,{recursive:true,force:true})});
  const reader = (async function*(){
    socket.setEncoding('utf8');let rest='';
    for await (const chunk of socket) {
      const lines = (rest+chunk).split('\n');rest=lines.pop();yield* lines;
    }
  })();
  assert.equal((await reader.next()).value,keys[0]);
  socket.write((valid?keys[1]:'incorrect')+'\n');
  async function next(kind) {
    const raw = await reader.next();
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
  return {home,next,until,kill:async()=>{child.kill('SIGKILL');await exited;},send:req=>socket.write(JSON.stringify({epoch:1,...req})+'\n')};
}

test('local provider: image prompts and steering, approval, reattachment and history', {timeout:30000},async t=>{
  let {home,next,until,send,kill}=await connect(t);await next('connected');
  const requests=[];
  const server=require('node:http').createServer(async(req,res)=>{
    let body='';for await(const chunk of req) body+=chunk;
    requests.push(JSON.parse(body));
    const first=requests.length===1 || requests.length===3;
    const delta=first?{role:'assistant',tool_calls:[{index:0,type:'function',id:'cmd1',function:{name:'bash',arguments:JSON.stringify({command:'echo approved > result.txt'})}}]}:{role:'assistant',content:'Done'};
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for(const choice of [{index:0,delta,finish_reason:null},{index:0,delta:{},finish_reason:first?'tool_calls':'stop'}]) {
      res.write('data: '+JSON.stringify({id:'chatcmpl-test',object:'chat.completion.chunk',model:'local',created:1,choices:[choice]})+'\n\n');
    }
    res.write('data: '+JSON.stringify({id:'chatcmpl-test',object:'chat.completion.chunk',model:'local',created:1,choices:[],usage:{prompt_tokens:120,completion_tokens:5,total_tokens:125}})+'\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
  const dir=path.join(home,'.pi','agent');fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'models.json'),JSON.stringify({providers:{mock:{baseUrl:`http://127.0.0.1:${server.address().port}/v1`,apiKey:'mock',api:'openai-completions',models:[{id:'local',name:'local',input:['text','image']}]}}}));
  fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({defaultProvider:'mock',defaultModel:'local'}));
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
  fs.unlinkSync(path.join(home,'result.txt'));
  send({type:'prompt',epoch:2,message:'Try again'});
  const denied=await until('approval');
  send({type:'decision',epoch:2,request:denied.id,value:'Deny'});
  assert((await until('result')).failed);await until('idle');
  assert(!fs.existsSync(path.join(home,'result.txt')));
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
  const open = {type:'open',cwd,session:randomUUID()};
  send(open);await next('state');await next('history');await next('ready');
  const git = (...args)=>execFileSync('git',args,{cwd});
  git('init','-q');fs.writeFileSync(path.join(cwd,'test.txt'),'before\n');git('add','.');
  fs.writeFileSync(path.join(cwd,'test.txt'),'after\n');
  const name='new [a]\nfile.md';fs.writeFileSync(path.join(cwd,name),'# Hi\n');
  send({type:'changes',id:'list'});const changes=await next('changes');
  assert.equal(changes.files.length,2);
  for(const [index,file] of changes.files.entries()) {
    send({type:'diff',list:'list',index});const patch=await next('diff');
    if(file.index==='?') {assert.equal(file.path,name);assert.match(patch.work,/\+# Hi/);}
    else {assert.match(patch.work,/\+after/);assert.match(patch.index,/\+before/);}
  }
  send({type:'artifacts'});assert.equal((await next('artifacts')).entries[0].name,name);
  send({type:'artifact',path:name});assert.equal((await next('artifact')).body,'# Hi\n');
  fs.writeFileSync(path.join(home,'outside.md'),'private');fs.symlinkSync('../outside.md',path.join(cwd,'link.md'));
  for(const file of ['../outside.md','link.md','test.txt']) {
    send({type:'artifact',path:file});await next('error');
  }
  send({type:'bash',command:'pwd'});await next('error');
  send({type:'steer',message:'idle'});await next('error');
  send({...open,resume:true,epoch:2});await next('state');await next('history');await next('ready');
});

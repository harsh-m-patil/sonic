const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const assets = path.join(__dirname, '../android/assets');
const {read} = require('../android/runtime/source.cjs');
const bridge = read('bridge.ts').replace(/\nmain\(\)[\s\S]*$/, '');
const source = [...['runtime-prelude.ts', 'effect.js', 'sonic-path.ts', 'cursor-sdk.ts', 'opencode-sdk.ts', 'opencode-runtime.ts', 'claude-sdk.ts', 'antigravity-runtime.ts', 'codex-runtime.ts', 'harness.ts', 'agents.ts', 'usage.ts', 'subagent.ts', 'renders.ts', 'routines.ts', 'pictures.ts', 'codex.ts', 'format.ts', 'services.ts', 'threads.ts'].map(read), bridge].join('\n');
const session = '00000000-0000-4000-8000-000000000001';

// Stands in for `codex app-server`, with the messages 0.180.0 sends, and logs what Sonic sends.
const FAKE = `
const fs=require('fs');
const log=line=>fs.appendFileSync(process.env.HOME+'/seen.jsonl',JSON.stringify(line)+'\\n');
const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
const note=(method,params)=>send({method,params:{threadId:'cx-1',turnId:'turn-1',...params}});
const done=status=>note('turn/completed',{turn:{id:'turn-1',status,error:null}});
const run={type:'commandExecution',id:'c1',command:"/bin/sh -lc 'false'",status:'inProgress'};
const edit={type:'fileChange',id:'f1',status:'inProgress',changes:[{path:fs.existsSync(process.env.HOME+'/outside')?'/etc/a.txt':process.env.HOME+'/a.txt',kind:{type:'add'},diff:'hello\\n'}]};
const model=name=>({model:name,displayName:name,hidden:false,defaultReasoningEffort:'medium',
  supportedReasoningEfforts:[{reasoningEffort:'medium'},{reasoningEffort:'high'}],isDefault:name==='small'});
let rest='';
process.stdin.on('data',chunk=>{
  const lines=(rest+chunk).split('\\n');rest=lines.pop();
  for(const line of lines) {
    const m=JSON.parse(line),p=m.params||{};log(m);
    const reply=result=>send({id:m.id,result});
    if(m.method==='account/read') reply({account:fs.existsSync(process.env.HOME+'/out')?null:{type:'chatgpt',planType:'plus'},requiresOpenaiAuth:true});
    else if(m.method==='model/list') reply({data:[model('small'),model('large')],nextCursor:null});
    else if(m.method==='thread/start'||m.method==='thread/resume') reply({thread:{id:'cx-1'},model:p.model||'small',reasoningEffort:null,instructionSources:['/p/AGENTS.md']});
    else if(m.method==='turn/start') {
      reply({turn:{id:'turn-1'}});note('turn/started',{turn:{id:'turn-1'}});
      if(p.input[0].text==='wait') continue;
      note('item/started',{item:run});
      for(const delta of ['no','pe']) note('item/commandExecution/outputDelta',{itemId:'c1',delta});
      send({id:0,method:'item/commandExecution/requestApproval',params:{threadId:'cx-1',turnId:'turn-1',itemId:'c1',command:run.command}});
    } else if(m.method==='account/login/start') {
      reply({loginId:'login-1',authUrl:'https://auth.example/'});
      if(!fs.existsSync(process.env.HOME+'/never')) setTimeout(()=>send({method:'account/login/completed',params:{loginId:'login-1',success:true}}),50);
    } else if(m.method==='turn/interrupt') {reply({});done('interrupted');}
    else if(m.method==='turn/steer') reply({turnId:'turn-1'});
    else if(m.method==='thread/sample') reply({sourceTurnId:p.expectedTurnId,responseId:'r1',text:'"Add tests"',inputTokens:9,cachedInputTokens:8,outputTokens:2});
    else if(m.id===0&&!m.method) {
      note('item/completed',{item:{...run,status:'failed',exitCode:1,aggregatedOutput:'nope'}});
      note('item/started',{item:edit});
      send({id:1,method:'item/fileChange/requestApproval',params:{threadId:'cx-1',turnId:'turn-1',itemId:'f1'}});
    } else if(m.id===1&&!m.method) {
      note('item/completed',{item:{...edit,status:m.result.decision==='accept'?'completed':'declined'}});
      note('item/completed',{item:{type:'mcpToolCall',id:'m1',server:'sonic',tool:'html_preview',arguments:{},status:'completed',
        result:{content:[{type:'image',mimeType:'image/png',data:'aGk='}]}}});
      note('item/agentMessage/delta',{itemId:'a1',delta:'Done.'});
      note('item/completed',{item:{type:'agentMessage',id:'a1',text:'Done.'}});
      const last={totalTokens:7,inputTokens:5,cachedInputTokens:2,outputTokens:2};
      for(let i=0;i<2;i++) note('thread/tokenUsage/updated',{tokenUsage:{total:last,last,modelContextWindow:100}});
      done('completed');
    } else if(m.id!==undefined&&m.method) reply({});
  }
});
`;

async function setup(t, approvals) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-codex-'));
  const write = (name, body) => {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, body, {mode: 0o755});
    return file;
  };
  fs.mkdirSync(path.join(home, 'usr/bin'), {recursive: true});
  fs.symlinkSync(execFileSync('sh', ['-c', 'command -v bash']).toString().trim(), path.join(home, 'usr/bin/bash'));
  const fake = write('fake.cjs', FAKE);
  write('.local/bin/codex', `#!/usr/bin/env bash\nexec "${process.execPath}" "${fake}" "$@"\n`);
  write('pocket/x', '');
  const process_ = {...process, env: {HOME: home, PREFIX: path.join(home, 'usr'), PATH: ''}, platform: 'linux'};
  const api = new Function('require', 'process', source+
    ';return {openHarness,openCodex,listCodexModels,createCodexAuth,format:{message,text,tool,result,tokens,model}};')(require, process_);
  const events = [], opened = [];
  const open = async () => {
    const runtime = await api.openHarness(path.join(home, 'pocket'), {cwd: home, session, approvals}, e => events.push(e), null, undefined, 'codex', api);
    opened.push(runtime);
    return runtime;
  };
  t.after(async () => {
    await Promise.all(opened.map(runtime => runtime.close().catch(() => {})));
    fs.rmSync(home, {recursive: true, force: true});
  });
  const seen = () => {
    try {return fs.readFileSync(path.join(home, 'seen.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);}
    catch {return [];}
  };
  const until = async (check, list = () => events) => {
    for (let i = 0; i < 500; i++) {
      const found = list().find(check);
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('Timed out: '+JSON.stringify(list()));
  };
  return {api, events, open, seen, until, write};
}

test('a turn asks before commands, lets project edits through and is restored from Sonic’s transcript', async t => {
  const {events, open, seen, until} = await setup(t);
  const thread = await open();
  await thread.command({type: 'prompt', message: 'go'});
  const approval = await until(e => e.kind === 'approval');
  assert.equal(approval.body, 'false');
  await thread.command({type: 'decision', request: approval.id, value: 'Deny'});
  assert.deepEqual(await until(e => e.kind === 'idle'), {kind: 'idle', aborted: false, failed: false});
  assert.equal(events.filter(e => e.kind === 'approval').length, 1); // The edit did not ask.
  assert.deepEqual(events.filter(e => e.kind === 'output').map(e => [e.id, e.body, e.append]), [['c1', 'no', true], ['c1', 'pe', true]]);
  assert.deepEqual(seen().find(m => m.id === 0 && !m.method).result, {decision: 'decline'});
  assert.deepEqual(seen().find(m => m.id === 1 && !m.method).result, {decision: 'accept'});
  assert.equal(events.find(e => e.kind === 'result').failed, true);
  assert.deepEqual(await thread.context(), {used: 7, max: 100, rows: []});
  const about = await thread.about();
  assert.deepEqual(about.files, [{path: '/p/AGENTS.md'}]);assert.equal(about.tools, undefined);
  assert.equal(about.told, seen().find(m => m.method === 'thread/start').params.developerInstructions);
  const start = seen().find(m => m.method === 'thread/start').params;
  assert.equal(start.approvalPolicy, 'untrusted');
  assert.equal(start.config['features.multi_agent'], false);
  assert(start.config['mcp_servers.sonic'].url);
  await thread.close();

  events.length = 0;
  const again = await open();
  await again.replay();
  assert.deepEqual(events.filter(e => e.history && e.kind !== 'history').map(e => e.kind),
    ['user', 'tool', 'result', 'tool', 'result', 'tool', 'result', 'answer', 'answer']);
  // The transcript keeps the names of what a tool saw.
  assert.match(events.filter(e => e.kind === 'result').at(-1).pictures[0], /^[0-9a-f]{64}\.png$/);
  assert.equal(events.find(e => e.kind === 'history').tokens, 7); // Repeated usage counts once.
  await again.command({type: 'set_model', modelId: 'large'});
  await again.command({type: 'set_thinking_level', level: 'high'});
  await again.command({type: 'prompt', message: 'wait'});
  await until(m => m.method === 'turn/start' && m.params.effort === 'high', seen);
  const resume = seen().find(m => m.method === 'thread/resume').params;
  assert.equal(resume.threadId, 'cx-1');assert.equal(resume.model, 'large');
});

test('a finished turn samples the next message, which a new turn drops', async t => {
  const {events, open, seen, until} = await setup(t, 'full');
  const thread = await open();
  await thread.command({type: 'prompt', message: 'go'});
  const approval = await until(e => e.kind === 'approval').catch(() => null);
  if (approval) await thread.command({type: 'decision', request: approval.id, value: 'Allow once'});
  assert.equal((await until(e => e.kind === 'suggestion')).body, 'Add tests');
  const sample = seen().find(m => m.method === 'thread/sample').params;
  assert.equal(sample.expectedTurnId, 'turn-1');assert.equal(sample.threadId, 'cx-1');
  assert.equal(seen().find(m => m.method === 'initialize').params.capabilities.experimentalApi, true);
  events.length = 0;await thread.replay();
  assert(events.some(e => e.kind === 'suggestion'));
  await thread.command({type: 'prompt', message: 'wait'});
  events.length = 0;await thread.replay();
  assert(!events.some(e => e.kind === 'suggestion'));
});

test('ask mode asks before an edit, and full access asks for nothing', async t => {
  const careful = await setup(t, 'ask'), first = await careful.open();
  await first.command({type: 'prompt', message: 'go'});
  const command = await careful.until(e => e.kind === 'approval');
  await first.command({type: 'decision', request: command.id, value: 'Allow once'});
  const edit = await careful.until(e => e.kind === 'approval' && e.id !== command.id);
  assert.equal(edit.grant, 'edits');assert.match(edit.body, /a\.txt\n\+ hello/);
  await first.command({type: 'decision', request: edit.id, value: 'Allow once'});
  await careful.until(e => e.kind === 'idle');

  const full = await setup(t, 'full'), second = await full.open();
  await second.command({type: 'prompt', message: 'go'});await full.until(e => e.kind === 'idle');
  assert(!full.events.some(e => e.kind === 'approval'));
  assert.equal(full.seen().find(m => m.method === 'turn/start').params.approvalPolicy, 'never');
});

test('accept edits still asks before an edit outside the project', async t => {
  const {open, until, write} = await setup(t, 'edits');
  write('outside', '');
  const thread = await open();
  await thread.command({type: 'prompt', message: 'go'});
  const command = await until(e => e.kind === 'approval');
  await thread.command({type: 'decision', request: command.id, value: 'Allow once'});
  const edit = await until(e => e.kind === 'approval' && e.id !== command.id);
  assert.equal(edit.grant, 'commands');
  await thread.command({type: 'decision', request: edit.id, value: 'Deny'});
  await until(e => e.kind === 'idle');
});

test('a running turn takes directions and stops', async t => {
  const {events, open, seen, until} = await setup(t);
  const thread = await open();
  await thread.command({type: 'prompt', message: 'wait'});
  await until(m => m.method === 'turn/start', seen);
  for (let i = 0; i < 500; i++) {
    try {await thread.command({type: 'steer', message: 'also', id: 1});break;}
    catch {await new Promise(r => setTimeout(r, 10));}
  }
  assert.equal(seen().find(m => m.method === 'turn/steer').params.expectedTurnId, 'turn-1');
  assert(events.some(e => e.kind === 'steered'));
  await thread.command({type: 'abort'});
  assert.deepEqual(await until(e => e.kind === 'idle'), {kind: 'idle', aborted: true, failed: false});
});

test('a signed out Codex says so instead of listing models', async t => {
  const {api, write} = await setup(t);
  assert.deepEqual((await api.listCodexModels()).map(m => m.id), ['small', 'large']);
  write('out', '');
  await assert.rejects(api.listCodexModels(), /not signed in/);
});

test('sign-in reports its outcome once, and cancelling it reports nothing', async t => {
  const {api, until, write} = await setup(t);
  const sent = [], auth = api.createCodexAuth(outcome => sent.push(outcome));
  assert.deepEqual(await auth({action: 'start'}), {url: 'https://auth.example/'});
  await until(o => o.signedIn, () => sent);
  write('never', '');
  await auth({action: 'start'});
  const starting = auth({action: 'start'}); // Replaces the one that is waiting.
  await auth({action: 'cancel'});
  await assert.rejects(starting, /Codex stopped/);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(sent, [{signedIn: true, error: undefined}]);
});

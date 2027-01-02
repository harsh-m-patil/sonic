const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const assets = path.join(__dirname, '../android/assets');
const {read} = require('../android/runtime/source.cjs');
const bridge = read('bridge.ts').replace(/\nmain\(\)[\s\S]*$/, '');
const source = [...['runtime-prelude.ts', 'effect.js', 'sonic-path.ts', 'cursor-sdk.ts', 'opencode-sdk.ts', 'opencode-runtime.ts', 'claude-sdk.ts', 'antigravity-runtime.ts', 'codex-runtime.ts', 'harness.ts', 'agents.ts', 'usage.ts', 'subagent.ts', 'renders.ts', 'routines.ts', 'pictures.ts', 'antigravity.ts', 'format.ts', 'services.ts', 'threads.ts'].map(read), bridge].join('\n');
const session = '00000000-0000-4000-8000-000000000001';

// Stands in for `agy`: answers ACP on stdio and logs what Sonic sends.
const FAKE = `
const fs=require('fs');
const args=process.argv.slice(2), log=line=>fs.appendFileSync(process.env.HOME+'/seen.jsonl',JSON.stringify(line)+'\\n');
if(args.includes('--version')) {console.log('1.6.4');process.exit(0);}
let turn, rest='';
const send=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\\n');
const update=update=>send({method:'session/update',params:{sessionId:'agy-1',update}});
const options=[{id:'model',currentValue:'flash',options:[{value:'flash',name:'Flash'},{value:'pro',name:'Pro'}]},
  {id:'thinking',category:'thought_level',currentValue:'medium',options:[{value:'medium'},{value:'high'}]}];
process.stdin.on('data',chunk=>{
  const lines=(rest+chunk).split('\\n');rest=lines.pop();
  for(const line of lines) {
    const m=JSON.parse(line);log(m);
    if(m.method==='session/new'||m.method==='session/resume') send({id:m.id,result:{sessionId:'agy-1',configOptions:options}});
    else if(m.method==='session/set_config_option') {options.find(o=>o.id===m.params.configId).currentValue=m.params.value;send({id:m.id,result:{configOptions:options}});}
    else if(m.method==='session/prompt') {
      turn=m.id;
      if(m.params.prompt[0].text==='wait') continue;
      update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Running.'}});
      const call={toolCallId:'t1',title:'Run command',kind:'execute',rawInput:{CommandLine:'false'}};
      update({sessionUpdate:'tool_call',status:'pending',...call});
      send({id:'p1',method:'session/request_permission',params:{sessionId:'agy-1',toolCall:call,
        options:[{optionId:'yes',kind:'allow_once'},{optionId:'no',kind:'reject_once'}]}});
    } else if(m.method==='session/cancel' && turn) {send({id:turn,result:{stopReason:'cancelled'}});turn=null;}
    else if(m.id==='p1') {
      update({sessionUpdate:'tool_call_update',toolCallId:'t1',status:'in_progress',rawOutput:{combinedOutput:'no'}});
      update({sessionUpdate:'tool_call_update',toolCallId:'t1',status:'completed',rawOutput:{exitCode:1,combinedOutput:'nope'},
        content:[{type:'content',content:{type:'image',mimeType:'image/png',data:'aGk='}}]});
      update({sessionUpdate:'usage_update',used:10,size:100});
      send({id:turn,result:{stopReason:'end_turn',usage:{totalTokens:7}}});turn=null;
    } else if(m.method) send({id:m.id,result:{}});
  }
});
`;

async function setup(t, approvals) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-agy-'));
  const write = (name, body) => {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, body, {mode: 0o755});
    return file;
  };
  fs.mkdirSync(path.join(home, 'usr/bin'), {recursive: true});
  fs.symlinkSync(execFileSync('sh', ['-c', 'command -v bash']).toString().trim(), path.join(home, 'usr/bin/bash'));
  const fake = write('fake.cjs', FAKE);
  write('.local/bin/agy', `#!/usr/bin/env bash\nexec "${process.execPath}" "${fake}" "$@"\n`);
  write('pocket/x', '');
  const process_ = {...process, env: {HOME: home, PREFIX: path.join(home, 'usr'), PATH: ''}, platform: 'linux'};
  const api = new Function('require', 'process', source+
    ';return {openHarness,openAntigravity,format:{message,text,tool,result,tokens,model}};')(require, process_);
  const events = [], opened = [];
  const open = async () => {
    const runtime = await api.openHarness(path.join(home, 'pocket'), {cwd: home, session, approvals}, e => events.push(e), null, undefined, 'antigravity', api);
    opened.push(runtime);
    return runtime;
  };
  t.after(async () => {
    await Promise.all(opened.map(runtime => runtime.close().catch(() => {})));
    fs.rmSync(home, {recursive: true, force: true});
  });
  const seen = () => fs.readFileSync(path.join(home, 'seen.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const until = async check => {
    for (let i = 0; i < 500; i++) {
      const found = events.find(check);
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('Timed out: '+JSON.stringify(events));
  };
  return {events, open, seen, until};
}

test('a turn asks before commands, reports failures and is restored from Sonic’s transcript', async t => {
  const {events, open, seen, until} = await setup(t);
  const thread = await open();
  await thread.command({type: 'prompt', message: 'go'});
  const approval = await until(e => e.kind === 'approval');
  assert.equal(approval.body, 'false');assert.equal(approval.grant, 'actions');assert(!approval.action);
  await thread.command({type: 'decision', request: approval.id, value: 'Allow once'});
  assert.deepEqual(await until(e => e.kind === 'idle'), {kind: 'idle', aborted: false, failed: false});
  assert.equal(events.find(e => e.kind === 'result').failed, true);
  assert.deepEqual(events.filter(e => e.kind === 'output').map(e => [e.id, e.body]), [['t1', 'no']]);
  assert.deepEqual(seen().find(m => m.id === 'p1').result, {outcome: {outcome: 'selected', optionId: 'yes'}});
  assert.deepEqual(await thread.context(), {used: 10, max: 100, rows: []});
  await thread.close();

  events.length = 0;
  const again = await open();
  await again.replay();
  assert.deepEqual(events.filter(e => e.history && e.kind !== 'history').map(e => e.kind), ['user', 'answer', 'tool', 'result', 'answer']);
  // The transcript keeps the names of what a tool saw.
  assert.match(events.find(e => e.kind === 'result').pictures[0], /^[0-9a-f]{64}\.png$/);
  assert.equal(events.find(e => e.kind === 'history').tokens, 7);
  await again.command({type: 'set_thinking_level', level: 'high'});
  assert(seen().some(m => m.method === 'session/resume' && m.params.sessionId === 'agy-1'));
  assert(seen().some(m => m.method === 'session/set_config_option' && m.params.value === 'high'));
});

test('full access answers Antigravity without asking', async t => {
  const {events, open, seen, until} = await setup(t, 'full'), thread = await open();
  await thread.command({type: 'prompt', message: 'go'});await until(e => e.kind === 'idle');
  assert(!events.some(e => e.kind === 'approval'));
  assert.equal(seen().find(m => m.id === 'p1').result.outcome.optionId, 'yes');
});

test('stopping cancels the prompt and reports the turn as aborted', async t => {
  const {open, seen, until} = await setup(t);
  const thread = await open();
  await thread.command({type: 'prompt', message: 'wait'});
  await until(e => e.kind === 'activity');
  for (let i = 0; i < 500; i++) {
    try {if (seen().some(m => m.method === 'session/prompt')) break;} catch {}
    await new Promise(r => setTimeout(r, 10));
  }
  await thread.command({type: 'abort'});
  assert.deepEqual(await until(e => e.kind === 'idle'), {kind: 'idle', aborted: true, failed: false});
  assert(seen().some(m => m.method === 'session/cancel'));
});

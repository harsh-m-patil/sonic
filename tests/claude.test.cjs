const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const assets = path.join(__dirname, '../android/assets');
const {read} = require('../android/runtime/source.cjs');
const bridge = read('bridge.ts').replace(/\nmain\(\)[\s\S]*$/, '');
const source = [...['runtime-prelude.ts', 'effect.js', 'sonic-path.ts', 'cursor-sdk.ts', 'opencode-sdk.ts', 'opencode-runtime.ts', 'claude-sdk.ts', 'antigravity-runtime.ts', 'codex-runtime.ts', 'harness.ts', 'agents.ts', 'subagent.ts', 'renders.ts', 'routines.ts', 'pictures.ts', 'claude.ts', 'antigravity.ts', 'format.ts', 'services.ts', 'threads.ts'].map(read), bridge].join('\n');

const session = '00000000-0000-4000-8000-000000000001';
const models = [{value: 'default', displayName: 'Default', supportsEffort: true, supportedEffortLevels: ['low', 'high'], supportsAutoMode: true},
  {value: 'haiku', displayName: 'Haiku'}];
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

// Stands in for ~/.sonic/claude: each query() is recorded and driven by the test.
const fakeSdk = `
export const queries=[];export const history=[];
export function query({prompt,options}) {
  const q={options,sent:[],closed:false,out:[],wake:()=>{},interrupts:0,receipt:undefined,
    push(m){q.out.push(m);q.wake();},close(){q.closed=true;q.wake();},
    initializationResult:async()=>({models:${JSON.stringify(models)}}),
    interrupt:async()=>{q.interrupts++;return q.receipt;},
    getContextUsage:async()=>({memoryFiles:[{path:'/p/CLAUDE.md',type:'Project',tokens:12}],totalTokens:30,maxTokens:100,categories:[{id:'messages',name:'Messages',tokens:30,kind:'used'},
      {name:'Deferred',tokens:9,kind:'deferred'},{name:'Buffer',tokens:20,kind:'buffer'},{name:'Free',tokens:50,kind:'free'}]}),
    supportedCommands:async()=>[{name:'tidy',description:'Tidy up'},{name:'init',description:'',builtin:true},{name:'clear',description:'',builtin:true}],
    setModel:async m=>{q.model=m;},setPermissionMode:async m=>{q.mode=m;},applyFlagSettings:async s=>{q.flags=s;},
    async *[Symbol.asyncIterator]() {
      while(!q.closed) {while(q.out.length) yield q.out.shift();if(!q.closed) await new Promise(r=>{q.wake=r;});}
    }};
  (async()=>{for await(const m of prompt) q.sent.push(m);})();
  queries.push(q);return q;
}
export async function getSessionMessages(id,{limit}={}) {return limit?history.slice(0,limit):history;}
`;

async function setup(t, {env = {}, install = true, platform = 'linux', fetch, approvals} = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-claude-'));
  const write = (name, body) => {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, body, {mode: 0o755});
    return file;
  };
  const sdkDir = '.sonic/claude/node_modules/@anthropic-ai/claude-agent-sdk/';
  write(sdkDir+'package.json', JSON.stringify({version: read('claude-sdk.ts').match(/VERSION = '([^']+)/)[1], type: 'module'}));
  const entry = write(sdkDir+'sdk.mjs', fakeSdk);
  if (install) write('usr/bin/claude', 'ELF');
  write('pocket/x', '');
  const process_ = {...process, env: {HOME: home, PREFIX: path.join(home, 'usr'), PATH: '', ...env}, platform, arch: 'arm64', argv: process.argv};
  const api = new Function('require', 'process', 'fetch', source+
    ';return {openHarness,changeMode:(...args)=>Effect.runPromise(changeMode(...args)),openClaude,listClaudeModels,claudeLaunch,moveSonicHome,resumeDownload,ensureOpencodeCliInstalled,claudeSetup,claudeCommand,claudeHistory,format:{message,text,tool,result,tokens,model}};')(require, process_, fetch);
  const sdk = await import(require('node:url').pathToFileURL(entry).href);
  const events = [];
  const dir = path.join(home, 'pocket'), opened = [];
  const thread = {cwd: home, session, dir, approvals};
  const mode = async value => {await api.changeMode(dir, thread, value);};
  const open = async () => {
    const runtime = await api.openHarness(dir, thread, e => events.push(e), null, undefined, 'claude', api);
    opened.push(runtime);
    return Object.assign(thread, runtime);
  };
  t.after(async () => {
    await Promise.all(opened.map(runtime => runtime.close().catch(() => {})));
    fs.rmSync(home, {recursive: true, force: true});
  });
  return {home, write, api, sdk, events, open, thread, mode, kinds: () => events.map(e => e.kind)};
}
const init = id => ({type: 'system', subtype: 'init', session_id: id});
const done = (extra = {}) => ({type: 'result', subtype: 'success', is_error: false, usage: {input_tokens: 3, output_tokens: 2}, ...extra});

test('every runtime source is part of the bundle', () => {
  const src = path.join(__dirname, '../android/runtime/src');
  const sources = fs.readdirSync(src).filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts') && name !== 'main.ts');
  const listed = [...fs.readFileSync(path.join(src, 'main.ts'), 'utf8').matchAll(/^import '\.\/(.+)';$/gm)].map(m => m[1]);
  assert.deepEqual(listed.sort(), sources.sort());
});

test('Claude is refused in the bundled runtime and explained when missing from Termux', async t => {
  const bundled = await setup(t, {env: {SONIC_EMBEDDED: '1', SONIC_RUNTIME: '/runtime'}});
  await assert.rejects(bundled.open(), /needs the Termux runtime/);
  const missing = await setup(t, {install: false});
  await assert.rejects(missing.open(), /not installed in Termux/);
});

test('wrapper scripts run through the Termux interpreter; binaries run directly', async t => {
  const {home, write, api} = await setup(t);
  const bash = write('usr/bin/bash', '');
  const script = write('wrap', '#!/usr/bin/env bash\nexec true');
  assert.deepEqual(api.claudeLaunch(script), {pathToClaudeCodeExecutable: bash, executableArgs: [script]});
  const elf = path.join(home, 'usr/bin/claude');
  assert.deepEqual(api.claudeLaunch(elf), {pathToClaudeCodeExecutable: elf});
});

test('a turn streams, resumes its session later and reports tokens once', async t => {
  const ctx = await setup(t), {sdk, events} = ctx;
  const first = await ctx.open();
  await first.command({type: 'set_model', modelId: 'default'});
  await first.command({type: 'set_thinking_level', level: 'high'});
  await assert.rejects(first.command({type: 'set_thinking_level', level: 'max'}), /Unsupported/);
  assert.equal(sdk.queries.at(-1).options.persistSession, false, 'only the model probe has started');
  await first.command({type: 'prompt', message: 'Hi', images: [{mimeType: 'image/png', data: 'AA=='}]});
  await tick();
  const q = sdk.queries.at(-1);
  assert.equal(q.options.model, undefined);assert.equal(q.options.effort, 'high');assert.equal(q.options.resume, undefined);
  assert.deepEqual(q.sent[0].message.content.map(b => b.type), ['image', 'text']);
  q.push(init('claude-1'));
  q.push({type: 'stream_event', event: {type: 'content_block_delta', delta: {type: 'text_delta', text: 'Hey'}}});
  q.push({type: 'assistant', parent_tool_use_id: 'sub', message: {content: [{type: 'text', text: 'hidden'}]}});
  q.push({type: 'assistant', message: {content: [{type: 'text', text: 'Hey'}]}});
  q.push(done());await tick();
  assert(!first.isBusy());
  assert(!events.some(e => e.body === 'hidden'));
  assert.deepEqual(events.filter(e => e.kind === 'answer').map(e => [e.body, e.tokens]), [['Hey', undefined], ['', 5]]);
  assert.deepEqual(events.at(-1), {kind: 'idle', aborted: false, failed: false});
  await first.close();assert(q.closed);

  sdk.history.push({type: 'user', message: {role: 'user', content: 'Hi'}});
  const second = await ctx.open();events.length = 0;
  await second.replay();
  assert.deepEqual(ctx.kinds(), ['state', 'history', 'user', 'ready']);
  assert.equal(events[0].model.id, 'default');assert.equal(events[0].level, 'high');
  await second.command({type: 'prompt', message: 'More'});await tick();
  assert.equal(sdk.queries.at(-1).options.resume, 'claude-1');
});

test('a running command shows what it has printed so far', async t => {
  const {home, sdk, events, open} = await setup(t), thread = await open();
  await thread.command({type: 'prompt', message: 'Hi'});await tick();
  const q = sdk.queries.at(-1), command = "printf 'one\\n'; sleep 20";
  q.push(init('claude-1'));
  // Claude Code starts a command like this, with its output in a file of its own.
  const file = path.join(home, 'claude-1/tasks/x.output');
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const out = fs.openSync(file, 'w');
  const child = require('node:child_process').spawn('bash', ['-c', `eval '${command.replaceAll("'", `'"'"'`)}'; true`], {stdio: ['ignore', out, out], detached: true});
  t.after(() => {try {process.kill(-child.pid);} catch {}fs.closeSync(out);});
  q.push({type: 'assistant', message: {content: [{type: 'tool_use', id: 'b1', name: 'Bash', input: {command}}]}});
  const shown = () => events.filter(e => e.kind === 'output');
  for (let i = 0; i < 100 && !shown().length; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(shown(), [{kind: 'output', id: 'b1', body: 'one\n'}]);
  q.push({type: 'user', message: {content: [{type: 'tool_result', tool_use_id: 'b1', content: 'one'}]}});await tick();
  fs.appendFileSync(file, 'late');await new Promise(resolve => setTimeout(resolve, 700));
  assert.equal(shown().length, 1, 'nothing follows the result');
  q.push(done());await tick();
});

test('a cache that expired or belongs to another model is reported before and after it is missed', async t => {
  const {sdk, events, open} = await setup(t), thread = await open();
  const hour = 60*60*1000, usage = (read, wrote, ttl = '1h') => ({input_tokens: 0, output_tokens: 9, cache_read_input_tokens: read,
    cache_creation_input_tokens: wrote, cache_creation: {[`ephemeral_${ttl}_input_tokens`]: wrote}});
  const caches = () => events.filter(e => e.kind === 'cache'), notices = () => events.filter(e => e.kind === 'notice').map(e => e.body);
  const began = Date.now()-2*hour;
  sdk.history.splice(0, Infinity, {type: 'assistant', timestamp: new Date(began).toISOString(), message: {id: 'a', content: 'Hi', usage: usage(80000, 20000)}});
  t.after(() => sdk.history.splice(0));
  await thread.command({type: 'prompt', message: 'Hi'});await tick();
  const q = sdk.queries.at(-1);
  q.push(init('claude-1'));await tick();
  q.push(done());await tick();
  await thread.replay();
  assert.deepEqual(caches().at(-1), {kind: 'cache', used: 100000, expires: began+hour});
  const request = async (...args) => {q.push({type: 'stream_event', event: {type: 'message_start', message: {usage: usage(...args)}}});await tick();};
  await request(10000, 95000);
  assert.deepEqual(notices(), ['Cache missed. Claude read 95k tokens again because the thread was idle for over an hour.']);
  assert(caches().at(-1).expires > Date.now());
  await request(105000, 60000);
  assert.equal(notices().length, 1, 'new content is not a miss');
  await request(0, 0);
  assert.equal(caches().at(-1).used, 165000, 'a message without usage changes nothing');
  assert.equal(notices().length, 1);
  await thread.command({type: 'set_model', modelId: 'haiku'});
  assert.deepEqual(caches().at(-1), {kind: 'cache', used: 165000, expires: 0});
  await request(0, 165000);
  assert.match(notices().at(-1), /165k tokens again because the model changed/);
  q.push({type: 'system', subtype: 'compact_boundary'});await tick();
  assert.equal(caches().at(-1).used, 0);
  await request(0, 60000, '5m');
  assert.equal(notices().length, 3, 'compacting is not a miss');
  assert(caches().at(-1).expires <= Date.now()+5*60*1000);
});

test('Claude’s suggested next message follows the turn and a new one drops it', async t => {
  const {sdk, events, open} = await setup(t), thread = await open();
  const shown = () => events.filter(e => e.kind === 'suggestion').map(e => e.body);
  await thread.command({type: 'prompt', message: 'Hi'});await tick();
  const q = sdk.queries.at(-1);
  assert.equal(q.options.promptSuggestions, true);
  q.push(done());q.push({type: 'prompt_suggestion', suggestion: 'Add tests'});await tick();
  assert.deepEqual(shown(), ['Add tests']);
  events.length = 0;await thread.replay();
  assert.deepEqual(shown(), ['Add tests'], 'a reattached view sees it again');
  await thread.command({type: 'prompt', message: 'More'});await tick();
  events.length = 0;q.push({type: 'prompt_suggestion', suggestion: 'Too late'});await tick();
  await thread.replay();
  assert.deepEqual(shown(), []);
});

test('the info page gets Claude’s own files, and its tools once a turn has named them', async t => {
  const {sdk, open, home} = await setup(t), thread = await open();
  const first = await thread.about();
  assert.deepEqual(first.files, [{path: '/p/CLAUDE.md', type: 'Project', tokens: 12}]);
  assert.equal(first.tools, undefined);
  assert.equal(first.told, sdk.queries.at(-1).options.systemPrompt.append);
  sdk.queries.at(-1).push({...init('s'), tools: ['Read', 'Bash', 'Edit', 'WebFetch', 'mcp__claude_ai_Claude_Docs__read', 'mcp__sonic__subagent']});
  await tick();
  assert.deepEqual((await thread.about()).tools, [{name: 'Read', source: 'claude'}, {name: 'Bash', source: 'claude', kind: 'commands'},
    {name: 'Edit', source: 'claude', kind: 'edits'}, {name: 'WebFetch', source: 'claude', kind: 'actions'}, {name: 'read', source: 'Claude Docs', kind: 'actions'}]);
  assert.match(fs.readFileSync(path.join(home, 'pocket', session+'.meta.json'), 'utf8'), /WebFetch/); // Known when the thread reopens.
});

test('context usage starts Claude once, even with a prompt at the same time, and sends nothing itself', async t => {
  const {sdk, open} = await setup(t), thread = await open(), before = sdk.queries.length;
  assert.deepEqual(await thread.context(true), {used: 0, rows: []});assert.equal(sdk.queries.length, before);
  const usage = thread.context();
  await thread.command({type: 'prompt', message: 'Hi'});
  const {used, max, reserve, rows} = await usage;await tick();
  assert.deepEqual([used, max, reserve, rows.map(r => r.name)], [30, 100, 20, ['Messages']]);
  assert.equal(sdk.queries.length, before+1);assert.equal(sdk.queries.at(-1).sent.length, 1);
});

test('every shell command is reviewed, parallel approvals queue, and a task grant ends with the turn', async t => {
  const ctx = await setup(t), {sdk, events} = ctx, thread = await ctx.open();
  await thread.command({type: 'prompt', message: 'Go'});await tick();
  const q = sdk.queries.at(-1), {canUseTool, hooks} = q.options;
  const review = async () => (await hooks.PreToolUse[0].hooks[0]({tool_name: 'Bash'})).hookSpecificOutput.permissionDecision;
  const ask = (command, id) => canUseTool('Bash', {command}, {toolUseID: id});
  const shown = () => events.filter(e => e.kind === 'approval').map(e => e.body);
  assert.equal(await review(), 'ask');
  const one = ask('one', '1'), two = ask('two', '2');
  assert.deepEqual(shown(), ['one']);
  await assert.rejects(thread.command({type: 'decision', request: session+':2', value: 'Allow once'}), /no longer pending/);
  await thread.command({type: 'decision', request: session+':1', value: 'Deny'});
  assert.equal((await one).behavior, 'deny');assert.deepEqual(shown(), ['one', 'two']);
  events.length = 0;await thread.replay();
  assert.deepEqual(ctx.kinds().slice(-2), ['ready', 'approval'], 'a reattached view sees the question again');
  await thread.command({type: 'decision', request: session+':2', value: 'Allow for task'});
  assert.equal((await two).behavior, 'allow');
  assert.equal((await ask('three', '3')).behavior, 'allow');assert.equal(await review(), 'allow');
  q.push(done());await tick();
  assert.equal(await review(), 'ask');
});

test('approvals say what a command is for and what a task grant covers', async t => {
  const {sdk, events, open} = await setup(t), thread = await open();
  await thread.command({type: 'prompt', message: 'Go'});await tick();
  const {canUseTool} = sdk.queries.at(-1).options;
  const last = () => events.findLast(e => e.kind === 'approval');
  const run = canUseTool('Bash', {command: 'npm test', description: 'Run the tests'}, {toolUseID: '1'});
  assert.deepEqual(last(), {kind: 'approval', id: session+':1', body: 'npm test', title: 'Run the tests'});
  await thread.command({type: 'decision', request: session+':1', value: 'Allow once'});await run;
  void canUseTool('WebFetch', {url: 'https://example.com'}, {toolUseID: '2'});
  assert.deepEqual(last(), {kind: 'approval', id: session+':2', body: 'WebFetch: https://example.com', action: true, grant: 'WebFetch calls'});
});

test('each approval mode asks Claude for the right thing, live, and is remembered', async t => {
  const ctx = await setup(t, {approvals: 'ask'}), {sdk, events, mode} = ctx, thread = await ctx.open();
  await thread.command({type: 'prompt', message: 'Go'});await tick();
  const q = sdk.queries.at(-1), {canUseTool, hooks, permissionMode} = q.options;
  const review = async tool => (await hooks.PreToolUse[0].hooks[0]({tool_name: tool})).hookSpecificOutput?.permissionDecision;
  const decisions = async () => [await review('Edit'), await review('Bash')];
  assert.match('NotebookEdit', new RegExp('^('+hooks.PreToolUse[0].matcher+')$'));
  assert.equal(permissionMode, 'default');assert.deepEqual(await decisions(), ['ask', 'ask']);
  const edit = canUseTool('Edit', {file_path: path.join(ctx.home, 'src/a.js'), old_string: 'one', new_string: 'two\n'}, {toolUseID: '1'});
  assert.deepEqual(events.at(-1), {kind: 'approval', id: session+':1', title: 'Edit a.js', body: 'src/a.js\n- one\n+ two', action: true, grant: 'edits'});
  await thread.command({type: 'decision', request: session+':1', value: 'Allow for task'});
  assert.equal((await edit).behavior, 'allow');assert.deepEqual(await decisions(), ['allow', 'ask'], 'edits do not cover commands');
  assert.equal((await canUseTool('Write', {file_path: 'b', content: ''}, {toolUseID: '2'})).behavior, 'allow');
  q.push(done());await tick();
  await mode('edits');assert.equal(q.mode, 'acceptEdits');assert.deepEqual(await decisions(), [undefined, 'ask']);
  await mode('auto');assert.equal(q.mode, 'auto');assert.deepEqual(await decisions(), [undefined, undefined]);
  await mode('full');assert.equal(q.mode, 'bypassPermissions');assert.deepEqual(await decisions(), [undefined, undefined]);
  await assert.rejects(mode('yolo'), /does not support/);
  await thread.close();thread.approvals = 'ask';await ctx.open();
  assert.equal(thread.mode, 'full', 'the saved mode wins over the default for new threads');
});

test('auto mode falls back to asking when the model or Claude cannot use it', async t => {
  const ctx = await setup(t, {approvals: 'auto'}), {sdk, events, mode} = ctx, thread = await ctx.open();
  await thread.command({type: 'prompt', message: 'Go'});await tick();
  const q = sdk.queries.at(-1);assert.equal(q.options.permissionMode, 'auto');
  q.push({...init('claude-1'), permissionMode: 'auto'});await tick();assert.equal(thread.mode, 'auto');
  q.push({...init('claude-1'), permissionMode: 'default'});await tick();
  assert.equal(thread.mode, 'ask');assert(events.some(e => e.kind === 'notice' && /Auto mode/.test(e.body)));
  await mode('auto');
  await thread.command({type: 'set_model', modelId: 'haiku'});
  assert.equal(thread.mode, 'edits');assert.equal(q.mode, 'acceptEdits');
  await assert.rejects(mode('auto'), /Haiku does not support auto/);
});

test('stopping denies the open question and drops messages that would still run', async t => {
  const ctx = await setup(t), {sdk, events} = ctx, thread = await ctx.open();
  await thread.command({type: 'prompt', message: 'Go'});await tick();
  const q = sdk.queries.at(-1), question = q.options.canUseTool('Bash', {command: 'x'}, {toolUseID: '1'});
  await thread.command({type: 'steer', id: 's', message: 'Also'});
  assert.equal(events.at(-1).kind, 'steered');
  q.receipt = {still_queued: ['u']};
  await thread.command({type: 'abort'});
  assert.equal((await question).behavior, 'deny');assert(q.closed);
  assert.deepEqual(events.at(-1), {kind: 'idle', aborted: true, failed: false});
  await thread.command({type: 'prompt', message: 'Again'});await tick();
  assert.notEqual(sdk.queries.at(-1), q);assert(thread.isBusy());
});

test('a queued message keeps the turn open, and a turn Claude starts itself is shown as running', async t => {
  const ctx = await setup(t), {sdk, events} = ctx, thread = await ctx.open();
  await thread.command({type: 'prompt', message: 'Go'});await tick();
  const q = sdk.queries.at(-1);
  q.push(done({queued_turn_count: 1}));await tick();assert(thread.isBusy());
  q.push(done());await tick();assert(!thread.isBusy());
  events.length = 0;
  q.push({type: 'assistant', message: {content: [{type: 'text', text: 'Build finished'}]}});await tick();
  assert.deepEqual(ctx.kinds(), ['ready', 'answer']);assert(events[0].busy);
});

test('failures are reported once and the next message starts Claude again', async t => {
  const ctx = await setup(t), {sdk, events} = ctx, thread = await ctx.open();
  await thread.command({type: 'prompt', message: 'Go'});await tick();
  sdk.queries.at(-1).push({type: 'assistant', error: 'authentication_failed', message: {content: [{type: 'text', text: 'Please run /login'}]}});
  sdk.queries.at(-1).push(done({is_error: true, result: 'Please run /login'}));await tick();
  assert.match(events.filter(e => e.error).map(e => e.error).join('|'), /^Claude is not signed in[^|]+$/);
  assert(events.at(-1).failed);
  await thread.command({type: 'prompt', message: 'Go'});await tick();
  const q = sdk.queries.at(-1);q.close();await tick();
  assert(events.at(-1).failed && !thread.isBusy());
  await thread.command({type: 'prompt', message: 'Go'});await tick();
  assert.notEqual(sdk.queries.at(-1), q);
});

test('the subagent tool is recognized under each harness’s name for it', async t => {
  const {tool} = (await setup(t)).api.format, args = {tasks: [{task: 'Check  tests', harness: 'pi'}]};
  for (const row of [tool('1', 'subagent', args), tool('1', 'mcp__sonic__subagent', args), tool('1', 'sonic_0a1b2c3d_subagent', args),
    tool('1', 'mcp', {providerIdentifier: 'custom-user-tools', toolName: 'subagent', args})]) {
    assert.equal(row.name, 'subagent');assert.equal(row.label, 'Check tests');
    assert.deepEqual(row.tasks, [{title: 'Check tests', harness: 'pi'}]);
  }
});

test('commands carry their description as a title', async t => {
  const {api} = await setup(t), {tool} = api.format;
  const {rows} = api.claudeHistory([{type: 'assistant', message: {content: [
    {type: 'tool_use', id: '1', name: 'Bash', input: {command: 'npm test', description: 'Run the tests'}}]}}], api.format);
  const row = rows.find(r => r.kind === 'tool');
  assert.equal(row.title, 'Run the tests');assert.equal(row.label, 'npm test');
  assert(!('title' in tool('2', 'bash', {command: 'ls'})));
  assert(!('title' in tool('3', 'task', {path: 'x', description: 'Not a command'})));
});

test('saved transcripts keep tools and count each reply once', async t => {
  const {api} = await setup(t);
  const usage = {input_tokens: 10, output_tokens: 1};
  const {rows, tokens} = api.claudeHistory([
    {type: 'user', message: {content: 'Look'}},
    {type: 'assistant', message: {id: 'm', usage, content: [{type: 'text', text: 'Sure'}]}},
    {type: 'assistant', message: {id: 'm', usage, content: [{type: 'tool_use', id: 't', name: 'Glob', input: {pattern: '*.js'}}]}},
    {type: 'user', message: {content: [{type: 'tool_result', tool_use_id: 't', content: 'a.js'}]}},
    {type: 'user', message: {content: [{type: 'text', text: '[Request interrupted by user]'}]}},
  ], api.format);
  assert.deepEqual(rows.map(r => [r.kind, r.name || r.body]), [['user', 'Look'], ['answer', 'Sure'], ['tool', 'find'], ['result', 'a.js']]);
  assert.equal(tokens, 11);
});

test('commands come from Claude itself, and the ones it ran stay in the transcript', async t => {
  const ctx = await setup(t), thread = await ctx.open();
  const {skills, commands} = await thread.offers();
  assert.deepEqual([skills, commands].map(list => list.map(c => c.name)), [['tidy'], ['init']]);
  await thread.command({type: 'prompt', message: '/compact', compact: true});await tick();
  const q = ctx.sdk.queries.at(-1);assert.equal(q.sent[0].message.content[0].text, '/compact');
  q.push({type: 'system', subtype: 'compact_boundary'});q.push(done());await tick();
  assert(ctx.events.some(e => e.kind === 'notice') && !thread.isBusy());
  const {rows} = ctx.api.claudeHistory([
    {type: 'user', message: {content: '<command-message>tidy</command-message>\n<command-name>/tidy</command-name>\n<command-args>the desk</command-args>'}},
    {type: 'user', message: {content: 'This session is being continued from a previous conversation that ran out of context.'}},
    {type: 'user', message: {content: '<local-command-stdout>x</local-command-stdout>'}},
  ], ctx.api.format);
  assert.deepEqual(rows.map(r => [r.kind, r.body]), [['user', '/tidy the desk'], ['notice', 'Context compacted.']]);
});

// A stand-in for Anthropic's release: a script that answers like the real binary.
function release(t, {body, checksum, works = true} = {}) {
  const sh = fs.existsSync('/bin/sh') ? '/bin/sh' : path.join(process.env.PREFIX, 'bin', 'sh');
  body ??= `#!${sh}\ncase "$1" in\n--version) echo "${works ? '2.1.9 (Claude Code)' : 'segfault'}";;\nauth) echo '{"loggedIn":false}'; exit 1;;\nesac\n`;
  const requests = [], bytes = Buffer.from(body);
  const hash = checksum || require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  const fetch = async (url, {headers = {}} = {}) => {
    requests.push([url.split('claude-code-releases/')[1], headers.Range]);
    if (url.endsWith('/stable')) return new Response('2.1.9\n');
    if (url.endsWith('manifest.json')) return Response.json({platforms: {'linux-arm64': {checksum: hash, size: bytes.length}}});
    const from = Number(headers.Range?.match(/\d+/)[0] || 0);
    return new Response(bytes.subarray(from), {status: from ? 206 : 200});
  };
  const prepare = ({home, write}) => {
    write('usr/glibc/lib/ld-linux-aarch64.so.1', '');write('usr/glibc/etc/ld.so.cache', '');
    write('usr/glibc/bin/patchelf', `#!${sh}\necho "$@" > "${home}/patched"\n`);
    write('usr/bin/.keep', '');
    const bash = [path.join(process.env.PREFIX || '/usr', 'bin', 'bash'), '/bin/bash'].find(file => fs.existsSync(file));
    fs.symlinkSync(bash, path.join(home, 'usr/bin/bash'));
  };
  return {fetch, requests, prepare, bytes};
}

test('Sonic installs Claude: verified, only its interpreter changed, resumable and updatable', async t => {
  const source = release(t), ui = await setup(t, {install: false, fetch: source.fetch}), {home, api} = ui;
  source.prepare(ui);
  assert.deepEqual(await api.claudeSetup({action: 'status'}), {installed: false});
  ui.write('.sonic/claude/cli/2.1.9.part', source.bytes.subarray(0, 10));
  ui.write('.sonic/claude/cli/2.1.1.part', 'old');
  const stages = [];
  const status = await api.claudeSetup({action: 'install'}, stage => stages.push(stage));
  assert.deepEqual(status, {installed: true, managed: true, version: '2.1.9', signedIn: false});
  assert.deepEqual([...new Set(stages)], ['tools', 'download', 'check', 'fit', 'test']);
  assert.deepEqual(source.requests.at(-1), ['2.1.9/linux-arm64/claude', 'bytes=10-']);
  assert.match(fs.readFileSync(path.join(home, 'patched'), 'utf8'), /^--set-interpreter \S+ld-linux-aarch64\.so\.1 \S+claude\.new\n$/);
  assert.deepEqual(fs.readdirSync(path.join(home, '.sonic/claude/cli')).sort(), ['claude', 'version']);
  assert.match(fs.readFileSync(path.join(home, 'usr/bin/claude'), 'utf8'), /unset LD_PRELOAD\n/);
  const before = source.requests.length;
  await api.claudeSetup({action: 'install'}, () => {}); // Already current: only the version is read.
  assert.deepEqual(source.requests.slice(before).map(r => r[0]), ['stable']);
});

test('a damaged or unusable Claude download is removed and nothing is installed', async t => {
  for (const [options, error] of [[{checksum: '0'.repeat(64)}, /damaged/], [{works: false}, /did not start/]]) {
    const source = release(t, options), ui = await setup(t, {install: false, fetch: source.fetch});
    source.prepare(ui);
    await assert.rejects(ui.api.claudeSetup({action: 'install'}, () => {}), error);
    assert.deepEqual(fs.readdirSync(path.join(ui.home, '.sonic/claude/cli')), []);
    assert(!fs.existsSync(path.join(ui.home, 'usr/bin/claude')));
  }
});

test('Sonic leaves a Claude it did not install alone, and explains npm placeholders', async t => {
  const refuse = () => assert.fail('unexpected download');
  const own = await setup(t, {fetch: refuse});
  const status = await own.api.claudeSetup({action: 'install'}, () => {});
  assert.equal(status.installed, true);assert.equal(status.managed, false);
  assert.equal(fs.readFileSync(path.join(own.home, 'usr/bin/claude'), 'utf8'), 'ELF');
  const npm = await setup(t, {install: false, platform: 'android', fetch: refuse});
  const stub = npm.write('usr/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe', 'stub');
  npm.write('usr/bin/.keep', '');fs.symlinkSync(stub, path.join(npm.home, 'usr/bin/claude'));
  assert.equal(npm.api.claudeCommand(), undefined);
  await assert.rejects(npm.api.claudeSetup({action: 'install'}, () => {}), /npm uninstall -g/);
  assert(fs.existsSync(path.join(npm.home, 'usr/bin/claude')));
});

test('a dropped download continues where it stopped and reports its size', async t => {
  const ranges = [], body = Buffer.from('0123456789');
  const fetch = async (url, {headers}) => {
    ranges.push(headers.Range);
    if (ranges.length > 1) return new Response(body.subarray(4), {status: 206, headers: {'content-length': '6'}});
    let sent = false;
    return new Response(new ReadableStream({async pull(c) { if (sent) {await new Promise(r => setTimeout(r, 100));c.error(Error('reset'));}else {sent = true;c.enqueue(body.subarray(0, 4));} }}, {highWaterMark: 0}), {headers: {'content-length': '10'}});
  };
  const {home, api} = await setup(t, {fetch}), seen = [];
  await api.resumeDownload('https://example.test/x', path.join(home, 'x'), 'Test', (percent, detail) => seen.push([percent, detail]));
  assert.equal(fs.readFileSync(path.join(home, 'x'), 'utf8'), '0123456789');
  assert.deepEqual(ranges, [undefined, 'bytes=4-']);
  assert.deepEqual(seen.at(-1)[0], 40);assert.match(seen[0][1], / of 0\.0 MB/);
});

test('OpenCode on Android is installed from Termux, upgrading packages only if it does not start', async t => {
  for (const needs of ['install', 'full-upgrade']) {
    const {home, write, api} = await setup(t, {platform: 'android'});
    const sh = fs.existsSync('/bin/sh') ? '/bin/sh' : path.join(process.env.PREFIX, 'bin', 'sh');
    write('usr/bin/opencode', `#!${sh}\n[ -f "${home}/ok" ] && echo 'opencode v2.6.7'\n`);
    write('usr/bin/apt-get', `#!${sh}\necho "$@" >> "${home}/apt"\ncase "$*" in *${needs}*) : > "${home}/ok";; esac\n`);
    await api.ensureOpencodeCliInstalled();
    const calls = fs.readFileSync(path.join(home, 'apt'), 'utf8');
    assert.match(calls, /install opencode/);assert.equal(/full-upgrade/.test(calls), needs === 'full-upgrade');
  }
});

test('an older ~/sonic moves to ~/.sonic, but a project of that name stays', async t => {
  const own = await setup(t, {install: false});
  own.write('sonic/antigravity/profile/antigravity-acp/settings.json', '{}');own.write('sonic/node_modules/x', '');
  own.write('sonic/claude/cli/claude', 'ELF');own.write('usr/bin/claude', '# Installed by Sonic.\nexec old');
  fs.rmSync(path.join(own.home, '.sonic'), {recursive: true});
  own.api.moveSonicHome();
  assert(!fs.existsSync(path.join(own.home, 'sonic')));
  assert(fs.existsSync(path.join(own.home, '.sonic/antigravity/profile/antigravity-acp/settings.json')));
  assert(fs.readFileSync(path.join(own.home, 'usr/bin/claude'), 'utf8').includes(path.join(own.home, '.sonic/claude/cli/claude')));
  const repo = await setup(t, {install: false});
  repo.write('sonic/README.md', 'mine');repo.write('sonic/claude/package.json', '{}');repo.write('sonic/antigravity/profile/antigravity-acp/settings.json', '{}');
  repo.api.moveSonicHome();
  assert(fs.existsSync(path.join(repo.home, 'sonic/README.md')) && fs.existsSync(path.join(repo.home, 'sonic/claude/package.json')));
  assert(fs.existsSync(path.join(repo.home, '.sonic/antigravity/profile')) && !fs.existsSync(path.join(repo.home, 'sonic/antigravity')));
});

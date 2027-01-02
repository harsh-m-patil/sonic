const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {read} = require('../android/runtime/source.cjs');
const {parseModelRef, formatModelRef, opencodeContext, opencodeHistory, listOpencodeModels} =
  new Function(read('effect.js')+read('sonic-path.ts')+read('opencode.ts')+'\n;return {parseModelRef,formatModelRef,opencodeContext,opencodeHistory,listOpencodeModels};')();
const tokens = {input: 100, output: 20, reasoning: 0, cache: {read: 80, write: 0}};
const tool = (id, state) => ({type: 'tool', id, name: 'shell', state: {input: {command: 'ls'}, ...state}});

test('parseModelRef round-trips provider and model ids', () => {
  assert.deepEqual(parseModelRef('anthropic:claude-sonnet-4'), {providerID: 'anthropic', id: 'claude-sonnet-4'});
  assert.equal(formatModelRef('openai', 'gpt-4.1'), 'openai:gpt-4.1');
  assert.equal(parseModelRef('no-colon'), null);
});

test('context usage estimates visible parts and starts again at a compaction', () => {
  const user = {type: 'user', text: 'x'.repeat(40)};
  const reply = {type: 'assistant', tokens, content: [{type: 'text', text: 'x'.repeat(8)}, tool('1', {content: [{type: 'text', text: 'x'.repeat(24)}]})]};
  const {used, max, sizes} = opencodeContext([user, reply], 1000);
  assert.deepEqual({used, max, sizes}, {used: 200, max: 1000, sizes: {user: 10, assistant: 2, results: 10}});
  const after = opencodeContext([{type: 'compaction', summary: 'x'.repeat(80)}, user], 1000);
  assert.equal(after.used, 0);assert.equal(after.sizes.summary, 20);
});

test('saved messages keep tools, failures and images', () => {
  const format = {tool: (id, name, {command}) => ({kind: 'tool', id, name, label: command}), result: (id, r, failed) => ({kind: 'result', id, failed, body: r.content[0].text})};
  const rows = opencodeHistory([{type: 'user', text: 'Look', files: [{}], time: {}}, {type: 'system', text: 'hidden'},
    {type: 'assistant', time: {}, error: {message: 'Quota'}, content: [{type: 'reasoning', text: 'hidden'}, {type: 'text', text: 'Sure'},
      tool('a', {status: 'completed', content: [{type: 'text', text: 'ok'}]}), tool('b', {status: 'error', error: {message: 'denied'}}), tool('c', {status: 'streaming', input: '{"com'})]}], format);
  assert.deepEqual(rows.map(r => [r.kind, r.name || r.error || r.body]),
    [['user', 'Look'], ['answer', 'Sure'], ['tool', 'bash'], ['result', 'ok'], ['tool', 'bash'], ['result', 'denied'], ['answer', 'Quota']]);
  assert.equal(rows[0].imageCount, 1);assert(rows[5].failed);
});

test('ask mode reviews edits as well as commands; full access answers by itself', async () => {
  const full = read('opencode.ts'), events = [], replies = [], thread = {mode: 'ask'};
  const rules = full.slice(full.indexOf('  const rule = '), full.indexOf('  // The server may have restarted'));
  const gate = full.slice(full.indexOf('  const approvals = approvalQueue'), full.indexOf('  function settle('));
  const asking = full.slice(full.indexOf('  const ask ='), full.indexOf('  const receive ='));
  const {ask, tools, approvals, permissions} = new Function('fs', 'path', 'thread', 'emit', 'connect', read('effect.js')+read('sonic-path.ts')+read('harness.ts')+`
    const mcpName='sonic_1',session='s',cwd='/w',turn=turnState(),tools=new Map(),format={};
    const opencodeTool=()=>({title:undefined});
    ${rules}${gate}${asking}
    return {ask:request=>Effect.runSync(ask(request)),tools,approvals,permissions};`)(fs, path, thread, e => events.push(e),
    async () => ({permission: {reply: async r => replies.push(r)}}));
  const effect = (mode, action) => permissions(mode).findLast(r => r.action === action)?.effect;
  assert.deepEqual([effect('ask', 'edit'), effect('edits', 'edit'), effect('full', 'shell')], ['ask', undefined, 'ask']);
  tools.set('c', {input: {path: 'a.js', oldString: 'one', newString: 'two'}});
  ask({id: '1', sessionID: 'x', action: 'edit', resources: ['a.js'], source: {id: 'c'}});
  assert.deepEqual(events, [{kind: 'approval', id: 's:1', title: 'Edit a.js', body: 'a.js\n- one\n+ two', action: true, grant: 'edits'}]);
  approvals.drain();thread.mode = 'full';
  ask({id: '2', sessionID: 'x', action: 'shell', resources: ['ls']});await new Promise(setImmediate);
  assert.equal(events.length, 1);assert.deepEqual(replies, [{sessionID: 'x', requestID: '2', decision: 'once'}]);
});

test('a running command is followed through its shell until it ends', async () => {
  const full = read('opencode.ts'), events = [], asked = [], tools = new Map([['c', {name: 'shell'}]]);
  const pages = [{output: 'one', cursor: 3, size: 6}, {output: 'two', cursor: 6, size: 6}, {output: '', cursor: 6, size: 6}];
  const code = full.slice(full.indexOf('  function follow('), full.indexOf('  function subscribe('));
  const follow = new Function('tools', 'emit', 'client', read('effect.js')+read('sonic-path.ts')+`
    const closing=false,turn={busy:true},thread={},location={},connected=Effect.succeed(client);
    const quietly=effect=>Effect.runFork(effect);
    ${code}
    return follow;`)(tools, e => events.push(e), {shell: {output: async ({id, cursor}) => {asked.push([id, cursor]);return {data: pages.shift()};}}});
  follow('c', 'sh');follow('c', 'sh');
  for (let i = 0; i < 100 && pages.length; i++) await new Promise(resolve => setTimeout(resolve, 20));
  tools.delete('c');
  assert.deepEqual(events.map(e => [e.id, e.body, e.append]), [['c', 'one', true], ['c', 'two', true]]);
  assert.deepEqual(asked, [['sh', 0], ['sh', 3], ['sh', 6]]);
});

test('a folder that is still loading never settles for a partial model list', async () => {
  const model = id => ({id, providerID: 'p', name: id, enabled: true, capabilities: {input: ['text']}, limit: {context: 1}});
  const runtime = replies => {
    const loaded = new Set();
    return {loaded, server: {}, client: {model: {list: async () => {
      if (replies.length > 1) return {data: replies.shift()};
      loaded.add('/w');
      return {data: replies[0]};
    }}}};
  };
  const partial = [model('a')], full = [model('a'), model('b')];
  const ids = async (replies, wanted) => (await listOpencodeModels(runtime(replies), '/w', wanted)).map(m => m.id);
  assert.deepEqual(await ids([[], partial, partial, full]), ['p:a', 'p:b']);
  assert.deepEqual(await ids([partial, partial, full], 'p:b'), ['p:a', 'p:b'], 'a saved model is not replaced');
  assert.deepEqual(await ids([partial, full], 'p:a'), ['p:a'], 'no wait once the saved model is listed');
});

test('OpenCode 1 is skipped in favor of an OpenCode 2 CLI', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-opencode-'));
  t.after(() => fs.rmSync(home, {recursive: true, force: true}));
  const cli = (name, version) => {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, `#!${process.execPath}\nconsole.log('${version}')`, {mode: 0o755});
    return file;
  };
  const find = () => new Function('require', 'process', read('runtime-prelude.ts')+read('effect.js')+read('sonic-path.ts')+
    read('opencode-sdk.ts')+'\n;return findOpencodeCli();')(
    require, {...process, env: {HOME: home, PREFIX: path.join(home, 'usr')}, platform: process.platform, arch: process.arch});
  cli('.sonic/opencode/bin/opencode', '1.19.6');
  assert.equal(await find(), undefined);
  const current = cli('usr/bin/opencode', 'opencode v2.6.7');
  assert.equal(await find(), current);
});

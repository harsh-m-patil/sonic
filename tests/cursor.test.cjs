const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {read} = require('../android/runtime/source.cjs');
const effect = read('effect.js')+'\n'+read('sonic-path.ts').replace(/^'use strict';\n/, '')+'\n';
const prelude = read('runtime-prelude.ts')
  .replace(/^'use strict';\n/, '')+'\n'+effect;
const source = require('../android/runtime/source.cjs').read('cursor.ts')
  .replace(/^'use strict';\n/, '')
  .replace(/async function loadSqliteStore[\s\S]*?^}\n/m, '')
  .replace(/async function openCursor[\s\S]*$/m, '');

const sandbox = {exports: {}, Buffer, process, setTimeout, clearTimeout, setImmediate, AbortController, console, require, path, fs, pathToFileURL: require('node:url').pathToFileURL};
vm.runInNewContext(`${prelude}\n${source}\nexports.cursorTextDelta=cursorTextDelta;exports.cursorFinalAnswerText=cursorFinalAnswerText;exports.sdkUserContent=sdkUserContent;exports.mergeInterruptedPrompt=mergeInterruptedPrompt;exports.isActiveRunConflict=isActiveRunConflict;exports.isAbortError=isAbortError;exports.cursorContext=cursorContext;exports.cursorUsage=cursorUsage;`, sandbox);
const {cursorTextDelta, cursorFinalAnswerText, sdkUserContent, mergeInterruptedPrompt, isActiveRunConflict, isAbortError, cursorContext, cursorUsage} = sandbox.exports;
const sampleImage = {type: 'image', mimeType: 'image/png', data: 'aGVsbG8='};

function streamChunks(chunks) {
  let partial = '';
  const deltas = [];
  for (const chunk of chunks) {
    const next = cursorTextDelta(partial, chunk);
    partial = next.partial;
    if (next.delta) deltas.push(next.delta);
  }
  return {partial, deltas};
}

function legacySliceChunks(chunks) {
  let partial = '';
  const deltas = [];
  for (const chunk of chunks) {
    let delta = '';
    if (chunk.length > partial.length) {
      delta = chunk.slice(partial.length);
      partial = chunk;
    } else partial = chunk;
    if (delta) deltas.push(delta);
  }
  return {partial, deltas: deltas.join('')};
}

test('Cursor text-delta replay matches @cursor/sdk fixtures', () => {
  const chunks = ['fixture', ' simple ok'];
  const {partial, deltas} = streamChunks(chunks);
  assert.equal(partial, 'fixture simple ok');
  assert.equal(deltas.join(''), partial);
});

test('final answer keeps streamed partial after turn-ended usage updates', () => {
  assert.equal(
    cursorFinalAnswerText('**Flow:** site/', {status: 'finished', result: ''}),
    '**Flow:** site/',
  );
  assert.equal(
    cursorFinalAnswerText('', {status: 'finished', result: 'from run.wait'}),
    'from run.wait',
  );
});

test('mergeInterruptedPrompt prefixes a dropped turn like t3code', () => {
  const plain = v => JSON.parse(JSON.stringify(v));
  assert.equal(mergeInterruptedPrompt(null, 'next', undefined).message, 'next');
  assert.match(
    mergeInterruptedPrompt({message: 'fix tests'}, 'also docs', undefined).message,
    /interrupted[\s\S]*fix tests[\s\S]*also docs/,
  );
});

test('active-run conflicts and abort errors are recognized', () => {
  assert(isActiveRunConflict(new Error('Agent agent-1 already has active run run-abc.')));
  assert(isAbortError(Object.assign(new Error('aborted'), {name: 'AbortError'})));
});

test('sdkUserContent matches @cursor/sdk SDKUserMessage shape', () => {
  const plain = v => JSON.parse(JSON.stringify(v));
  assert.equal(sdkUserContent('hi', undefined), 'hi');
  assert.deepEqual(plain(sdkUserContent('', [sampleImage])), {
    text: '',
    images: [{data: sampleImage.data, mimeType: sampleImage.mimeType}],
  });
  assert.deepEqual(plain(sdkUserContent('describe', [sampleImage])), {
    text: 'describe',
    images: [{data: sampleImage.data, mimeType: sampleImage.mimeType}],
  });
});

test('incremental slices are not treated as cumulative snapshots', () => {
  const chunks = ['This ', 'project ', 'is ', 'Sonic ', 'on ', 'Android.'];
  const {partial} = streamChunks(chunks);
  assert.equal(partial, 'This project is Sonic on Android.');
  assert.notEqual(legacySliceChunks(chunks).deltas, partial);
});

test('context usage reads the checkpoint breakdown and falls back to the last model call', () => {
  const varint = n => { const out = []; do { out.push(n%128+(n > 127 ? 128 : 0)); n = Math.floor(n/128); } while (n); return out; };
  const number = (field, n) => [...varint(field*8), ...varint(n)];
  const nested = (field, bytes) => [...varint(field*8+2), ...varint(bytes.length), ...bytes];
  const category = (id, name, tokens) => nested(3, [...nested(1, Buffer.from(id)), ...nested(2, Buffer.from(name)), ...number(3, tokens)]);
  const details = [...number(1, 156400), ...number(2, 200000),
    ...nested(3, [...number(1, 156400), ...category('rules', 'Rules', 22000), ...category('chat', 'Conversation', 134400)])];
  const plain = value => JSON.parse(JSON.stringify(value));
  const bytes = Uint8Array.from([...nested(1, [1, 2, 3]), ...nested(5, details), ...nested(18, Buffer.from('a.js'))]);
  assert.deepEqual(plain(cursorContext(bytes, 7)), {used: 156400, max: 200000,
    rows: [{id: 'rules', name: 'Rules', tokens: 22000}, {id: 'chat', name: 'Conversation', tokens: 134400}]});
  assert.deepEqual(plain(cursorContext(undefined, 7)), {used: 7, rows: []});
  assert.deepEqual(plain(cursorContext(Uint8Array.from([255, 255, 3]), 7)), {used: 7, rows: []});
});

test('cached tokens are counted once: Cursor includes them in the prompt', () => {
  const plain = v => JSON.parse(JSON.stringify(v));
  assert.deepEqual(plain(cursorUsage({inputTokens: 1000, outputTokens: 50, cacheReadTokens: 800, cacheWriteTokens: 100})),
    {input: 100, output: 50, cacheRead: 800, cacheWrite: 100});
  assert.deepEqual(plain(cursorUsage({})), {input: 0, output: 0, cacheRead: 0, cacheWrite: 0});
});

test('parallel approvals queue, and a task grant covers one kind of work', async () => {
  const full = require('../android/runtime/source.cjs').read('cursor.ts');
  const harness = require('../android/runtime/source.cjs').read('harness.ts');
  const gate = full.slice(full.indexOf('  const approvals = approvalQueue'), full.indexOf('  const listModels ='));
  const events = [], thread = {mode: 'ask'};
  const {ask, approvals, granted, answerApproval} = vm.runInNewContext(`(() => {${effect}${harness}
    const turn=turnState(),{granted}=turn,closing=false;
    ${gate}
    return {ask:toolApproval(),approvals,granted,answerApproval};
  })()`, {fs, path, process, setTimeout, clearTimeout, setImmediate, AbortController, thread, session: 's', cwd: '/w', emit: e => events.push(JSON.parse(JSON.stringify(e)))});
  const shell = ask({kind: 'shell', toolCallId: '1', command: 'ls'});
  const write = ask({kind: 'write', toolCallId: '2', path: '/w/a.js', diff: '-a\n+b'});
  assert.deepEqual(events, [{kind: 'approval', id: 's:1', body: 'ls'}]);
  answerApproval(approvals.items[0], false);
  assert.match((await shell).reason, /Command not approved/);
  assert.deepEqual(events.at(-1), {kind: 'approval', id: 's:2', title: 'Edit a.js', body: 'a.js\n-a\n+b', action: true, grant: 'edits'});
  answerApproval(approvals.items[0], true);assert.equal((await write).kind, 'approved');
  granted.add('edits');assert.equal((await ask({kind: 'delete', path: '/w/a.js'})).kind, 'approved');
  void ask({kind: 'mcp', toolCallId: '3', serverName: 'x', toolName: 'y', args: {}});assert.match(events.at(-1).body, /^mcp: .*"toolName":"y"/);
  approvals.drain();thread.mode = 'edits';assert.equal((await ask({kind: 'mcp'})).kind, 'approved');
  thread.mode = 'full';assert.equal((await ask({kind: 'shell', command: 'ls'})).kind, 'approved');
});

// Run the real turn code with a stand-in run.
test('each turn reports only its own tokens, and a stopped reply keeps its text', async () => {
  const full = require('../android/runtime/source.cjs').read('cursor.ts');
  const turn = full.slice(full.indexOf('  function unsentTokens()'), full.indexOf('  const startSend ='));
  const events = [];
  const api = vm.runInNewContext(`(() => {${effect}
    let turnTokens=0,activeRun,partial='',lastOutboundPrompt=null;
    const turn=turnState(),rejectApprovals=()=>{},clearInterruptedPrompt=()=>Effect.void,cursorFinalAnswerText=(p,r)=>r.result;
    ${turn}
    return {use:n=>{turnTokens+=n;},runToIdle:run=>Effect.runPromise(runToIdle(run))};
  })()`, {process, setTimeout, clearTimeout, setImmediate, AbortController, emit: e => events.push(e)});
  const run = async (tokens, result) => {
    events.length = 0;
    await api.runToIdle({wait: async () => {api.use(tokens);return result;}});
    return events.filter(e => e.kind === 'answer').map(e => [e.body, e.tokens]);
  };
  assert.deepEqual(await run(10, {status: 'finished', result: 'one'}), [['one', 10]]);
  assert.deepEqual(await run(5, {status: 'finished', result: 'two'}), [['two', 5]]);
  assert.deepEqual(await run(3, {status: 'cancelled'}), []);
  assert.deepEqual(await run(4, {status: 'error', error: {message: 'No'}}), [['', 7]]);
});

test('a send that fails after Stop still ends the turn', async () => {
  const full = require('../android/runtime/source.cjs').read('cursor.ts');
  const code = full.slice(full.indexOf('  function unsentTokens()'), full.indexOf('  return yield* Effect.gen', full.indexOf('  function queueTurn')));
  const events = [];
  let refuse;
  const {queueTurn, turn} = vm.runInNewContext(`(() => {${effect}
    let turnTokens=0,activeRun,partial='',lastOutboundPrompt=null,interruptedPrompt=null;
    const turn=turnState(),agent={send},rejectApprovals=()=>{},sendOptions=()=>({}),persistInterruptedPrompt=()=>Effect.void,clearInterruptedPrompt=()=>Effect.void,
      sdkUserContent=message=>message,mergeInterruptedPrompt=(_,message)=>({message}),isActiveRunConflict=()=>false;
    ${code}
    return {queueTurn,turn};
  })()`, {process, setTimeout, clearTimeout, setImmediate, AbortController, console, emit: e => events.push(JSON.parse(JSON.stringify(e))),
    send: () => new Promise((_, reject) => {refuse = reject;})});
  queueTurn('hi', undefined, false);
  turn.stop();
  refuse(Error('Cancelled'));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(turn.busy, false);
  assert.deepEqual(events.filter(e => e.kind === 'idle' || e.kind === 'answer'), [{kind: 'idle', aborted: true, failed: false}]);
});

test('one turn at a time: a late Stop does not mark the next one, and grants end with it', () => {
  const turn = vm.runInNewContext(`(() => {${effect}return turnState();})()`, {process, setTimeout, clearTimeout, setImmediate, AbortController});
  turn.stop();
  const first = turn.start();
  assert.deepEqual([turn.busy, turn.stopping], [true, false]);
  turn.granted.add('edits');
  turn.stop();
  assert.equal(turn.end(), true);
  assert.equal(turn.granted.size, 0);
  assert.notEqual(turn.start(), first);
  assert.equal(turn.is(first), false);
  assert.equal(turn.end(), false);
});

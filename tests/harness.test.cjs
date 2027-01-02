const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sonic-harness-'));
const session = '00000000-0000-4000-8000-000000000001';
const pocket = path.join(dir, 'pocket');
fs.mkdirSync(pocket, {recursive: true});

const {read} = require('../android/runtime/source.cjs');
const harnessSource = [read('effect.js'), read('sonic-path.ts'), read('harness.ts')].join('\n')
  .replace(/^'use strict';\n/, '')
  .replace(/const fs = require\('node:fs'\);\n/, '')
  .replace(/const path = require\('node:path'\);\n/, '');
let embedded = false;
const process_ = {env: {HOME: dir, get SONIC_EMBEDDED() {return embedded ? '1' : '';}}};
const sandbox = {fs, path, process: process_, setTimeout, clearTimeout, exports: {}};
vm.runInNewContext(`${harnessSource}\nconst run=effect=>(...args)=>Effect.runSync(effect(...args));Object.assign(exports,{readMeta:run(readMeta),writeMeta:run(writeMeta),resolveHarness:run(resolveHarness),loadMode:run(loadMode),approvalMode,mustAsk,changeMode:(...args)=>Effect.runPromise(changeMode(...args)),editReview});`, sandbox);
const {readMeta, writeMeta, resolveHarness} = sandbox.exports;

test('stored threads without metadata fall back to Pi and keep an explicit harness', () => {
  assert.equal(resolveHarness(pocket, session), 'pi');
  writeMeta(pocket, session, {harness: 'cursor', agentId: 'agent-1'});
  assert.equal(readMeta(pocket, session).agentId, 'agent-1');
  assert.equal(resolveHarness(pocket, session, 'pi'), 'pi');
  assert.equal(readMeta(pocket, session).harness, 'pi');
  assert.equal(readMeta(pocket, session).agentId, undefined);
});

test('switching harness away from OpenCode clears opencodeSessionId', () => {
  writeMeta(pocket, session, {harness: 'opencode', opencodeSessionId: 'ses-1', modelId: 'anthropic:claude'});
  assert.equal(resolveHarness(pocket, session, 'pi'), 'pi');
  assert.equal(readMeta(pocket, session).opencodeSessionId, undefined);
});
test('approval modes: only Claude has auto, and a started thread keeps its own', async () => {
  const {approvalMode, mustAsk, loadMode, changeMode} = sandbox.exports, own = '00000000-0000-4000-8000-000000000002';
  assert.deepEqual(['ask', 'edits', 'auto', 'full'].map(m => mustAsk(m, 'websites')), [true, true, false, false]);
  assert.deepEqual(['ask', 'edits', 'auto', 'full'].map(m => ['commands', 'edits', 'actions'].filter(k => mustAsk(approvalMode(m, 'pi'), k)).join()),
    ['commands,edits,actions', 'commands', 'commands', '']);
  const thread = {session: own, harness: 'cursor'}, load = (harness, wanted) => {loadMode(pocket, thread, harness, wanted);return thread.mode;};
  assert.equal(load('cursor'), 'edits', 'threads from before the setting');
  assert.equal(load('cursor', 'auto'), 'edits');
  assert.equal(load('claude', 'full'), 'auto', 'moving to Claude gets the chosen mode back');
  await assert.rejects(changeMode(pocket, thread, 'auto'), /does not support/);
  thread.applyMode = async () => {throw Error('refused');};
  await assert.rejects(changeMode(pocket, thread, 'full'), /refused/);
  assert.equal(readMeta(pocket, own).approvals, 'auto', 'a refused change is not saved');
  assert.equal(sandbox.exports.editReview('/w', '/w/a/b.js', '@@ -1 +1 @@').body, 'a/b.js\n@@ -1 +1 @@');
});

test('bundled tools refuse other harnesses without rewriting the thread', () => {
  writeMeta(pocket, session, {harness: 'cursor', agentId: 'agent-1'});
  embedded = true;
  try {
    for (const requested of [undefined, 'opencode', 'claude']) {
      assert.throws(() => resolveHarness(pocket, session, requested), /Termux runtime/);
    }
    assert.equal(readMeta(pocket, session).agentId, 'agent-1');
  } finally {embedded = false;}
});

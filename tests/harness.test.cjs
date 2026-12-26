const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sonic-harness-'));
const session = '00000000-0000-4000-8000-000000000001';
const pocket = path.join(dir, 'pocket');
fs.mkdirSync(pocket, {recursive: true});

const harnessSource = fs.readFileSync(path.join(__dirname, '../android/assets/harness.cjs'), 'utf8')
  .replace(/^'use strict';\n/, '')
  .replace(/const fs = require\('node:fs'\);\n/, '')
  .replace(/const path = require\('node:path'\);\n/, '');
const sandbox = {fs, path, exports: {}};
vm.runInNewContext(`${harnessSource}\nexports.readMeta=readMeta;exports.writeMeta=writeMeta;exports.resolveHarness=resolveHarness;`, sandbox);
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
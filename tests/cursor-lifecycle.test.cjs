const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const prelude = fs.readFileSync(path.join(__dirname, '../android/assets/runtime-prelude.cjs'), 'utf8')
  .replace(/^'use strict';\n/, '');
const source = fs.readFileSync(path.join(__dirname, '../android/assets/cursor.cjs'), 'utf8')
  .replace(/^'use strict';\n/, '')
  .replace(/async function loadSqliteStore[\s\S]*?^}\n/m, '');

const sandbox = {exports: {}, console, require, path, fs, pathToFileURL: require('node:url').pathToFileURL};
vm.runInNewContext(`${prelude}\n${source}\nexports.parseActiveRunId=parseActiveRunId;exports.isActiveRunConflict=isActiveRunConflict;`, sandbox);
const {parseActiveRunId, isActiveRunConflict} = sandbox.exports;

test('parseActiveRunId extracts run id from SDK busy errors', () => {
  const msg = 'Agent agent-6af43e41-2f22-43b4-a91e-8c59102994ec already has active run run-682ff0dd-a4fa-4602-aff3-4f9d98162e4d.';
  assert.equal(parseActiveRunId(msg), 'run-682ff0dd-a4fa-4602-aff3-4f9d98162e4d');
  assert(isActiveRunConflict(new Error(msg)));
});
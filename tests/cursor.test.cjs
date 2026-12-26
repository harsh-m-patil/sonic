const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const prelude = fs.readFileSync(path.join(__dirname, '../android/assets/runtime-prelude.cjs'), 'utf8')
  .replace(/^'use strict';\n/, '');
const source = fs.readFileSync(path.join(__dirname, '../android/assets/cursor.cjs'), 'utf8')
  .replace(/^'use strict';\n/, '')
  .replace(/async function loadSqliteStore[\s\S]*?^}\n/m, '')
  .replace(/async function openCursor[\s\S]*$/m, '');

const sandbox = {exports: {}, console, require, path, fs, pathToFileURL: require('node:url').pathToFileURL};
vm.runInNewContext(`${prelude}\n${source}\nexports.cursorTextDelta=cursorTextDelta;exports.cursorFinalAnswerText=cursorFinalAnswerText;exports.sdkUserContent=sdkUserContent;exports.mergeInterruptedPrompt=mergeInterruptedPrompt;exports.isActiveRunConflict=isActiveRunConflict;exports.isAbortError=isAbortError;`, sandbox);
const {cursorTextDelta, cursorFinalAnswerText, sdkUserContent, mergeInterruptedPrompt, isActiveRunConflict, isAbortError} = sandbox.exports;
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
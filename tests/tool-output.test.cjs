const test = require('node:test');
const assert = require('node:assert/strict');
const {read} = require('../android/runtime/source.cjs');
const {tool, terminalText, liveOutputs} = new Function(read('effect.js')+read('sonic-path.ts')+read('format.ts')+'\n;return {tool,terminalText,liveOutputs};')();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('output that keeps coming is shown a few times a second, newest first to stay', async () => {
  const shown = [], live = liveOutputs(e => shown.push(e), 10);
  live.add({kind: 'output', id: 'a', body: 'one\n', append: true});
  live.add({kind: 'output', id: 'a', body: 'two', append: true});
  assert.equal(shown.length, 0);await wait(30);
  assert.deepEqual(shown, [{kind: 'output', id: 'a', body: 'one\ntwo'}]);
  live.add({kind: 'output', id: 'a', body: 'whole'});await wait(30);
  assert.equal(shown.at(-1).body, 'whole');
  live.add({kind: 'output', id: 'a', body: 'whole'});await wait(30);
  assert.equal(shown.length, 2, 'the same text is not sent again');
  live.again();await wait(30);assert.equal(shown.length, 3, 'unless the thread was opened again');
  live.add({kind: 'output', id: 'a', body: 'late'});live.end('a');await wait(30);
  assert.equal(shown.length, 3, 'nothing follows a result');
  live.add({kind: 'output', id: 'b', body: Array.from({length: 9000}, (_, i) => 'line '+i).join('\n')});await wait(30);
  const {body, cut} = shown.at(-1);
  assert(cut);assert(body.length <= 8000);assert.match(body, /^line \d+\n/);assert(body.endsWith('line 8999'));
});

test('terminal codes and progress bars leave only what would be on screen', () => {
  assert.equal(terminalText('\x1b[31mred\x1b[0m\x1b]8;;http://x\x07link'), 'redlink');
  assert.equal(terminalText('10%\r50%\r100%\ndone\r\n'), '100%\ndone\n');
});

test('an edit says what changed, wherever an agent puts it', () => {
  assert.match(tool('1', 'edit', {path: 'a', old_string: 'a\nb\nc', new_string: 'a\nB\nc'}).diff, /^ a\n-b\n\+B\n c$/);
  assert.match(tool('1', 'edit', {path: 'a', edits: [{old_string: 'x', new_string: 'y'}, {old_string: 'p', new_string: 'q'}]}).diff, /^-x\n\+y\n@@.*\n-p\n\+q$/);
  assert.equal(tool('1', 'bash', {command: 'ls'}).diff, undefined);
  assert.equal(tool('1', 'read', {path: 'a', offset: 40}).from, 40);
});

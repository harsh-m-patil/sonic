const test = require('node:test');
const assert = require('node:assert/strict');
const {read} = require('../android/runtime/source.cjs');
const {replayLog, rowBatches, pageStart} = new Function(read('replay.ts')+'\n;return {replayLog,rowBatches,pageStart};')();
const call = id => ({kind: 'tool', id}), result = (id, body = 'ok') => ({kind: 'result', id, body}), say = (kind, body) => ({kind, body});
const filled = rows => {const log = replayLog();log.begin();for (const row of rows) assert(log.hold(row));return log;};

test('pages start at a message and never part a call from its result', () => {
  const rows = [say('user', 'a'), call(1), call(2), say('answer', 'b'), result(2), result(1), say('answer', 'c'), call(3), result(3), say('answer', 'd')];
  assert.equal(pageStart(rows, 20, false), 0);
  assert.equal(pageStart(rows, 1, false), 9);
  assert.equal(pageStart(rows, 2, false), 6);
  assert.equal(pageStart(rows, 5, false), 0, 'parallel calls stay with both results');
  const running = [say('user', 'a'), say('answer', 'b'), call(1), ...Array.from({length: 50}, () => say('answer', 'x'))];
  assert.equal(pageStart(running, 5, true), 1, 'a running call can still get its result');
  assert.equal(pageStart(running, 5, false), 48);
  assert.equal(pageStart([say('user', 'a'), result('lost'), ...running], 5, false), 50, 'a result without a call holds nothing back');
});
test('the app gets the end of a history, then the rest in pages, in order', () => {
  const rows = [say('user', 'first'), ...Array.from({length: 50}, (_, i) => say('answer', 'a'+i)), say('user', 'last'), ...Array.from({length: 60}, (_, i) => say('answer', 'b'+i))];
  const log = filled(rows), {page, rest} = log.end(false);
  assert.equal(page.length, 40);assert.deepEqual(rest, {older: 72, first: 'first', asked: 'last'});
  const seen = [page];
  for (let left = rest.older; left;) {const next = log.earlier();seen.unshift(next.page);left = next.older;}
  assert.deepEqual(seen.flat(), rows);
  assert.equal(log.hold(say('answer', 'live')), false, 'what follows is sent as it comes');
  assert.deepEqual(filled(rows.slice(0, 5)).end(false).rest, {});
});
test('long output waits until it is asked for, except what the chat itself shows', () => {
  const long = 'x'.repeat(5000), log = filled([call(1), result(1, long), call(1), result(1, 'y'.repeat(3000)), {...result(2, long), pictures: ['p']}, result(3, long+'[render:abc]')]);
  const [, one, , two, pictured, drawn] = log.end(false).page;
  assert.equal(one.body, 'x'.repeat(2000)+'\n…');assert.equal(pictured.body, long);assert(!drawn.more);
  assert.deepEqual(log.outputs([two.more, one.more, 99]), ['y'.repeat(3000), long, null], 'calls may share an id');
  log.begin();assert.deepEqual(log.outputs([one.more]), [null]);assert.deepEqual(log.outputs('x'), []);
});
test('rows travel together, but pictures do not make one message huge', () => {
  const photo = {kind: 'user', body: '', images: [{data: 'x'.repeat(7e5)}]};
  assert.deepEqual(rowBatches([]), []);
  assert.deepEqual(rowBatches([say('user', 'a'), say('answer', 'b'), photo, photo, say('answer', 'c')]).map(batch => batch.length), [3, 2]);
});

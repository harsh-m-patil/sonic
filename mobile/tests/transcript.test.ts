import assert from 'node:assert/strict';
import test from 'node:test';
import type {TranscriptEvent} from '../src/bridge/protocol.ts';
import {activeCalls, describeCalls, reduceTranscript, settle, summarizeCalls, type Item, type ToolCall} from '../src/state/transcript.ts';

const run = (...events: TranscriptEvent[]) => events.reduce<Item[]>(reduceTranscript, []);

test('streamed text becomes one final answer', () => {
  const items = run({kind: 'user', body: 'Hi'}, {kind: 'delta', body: 'Hel'}, {kind: 'delta', body: 'lo'}, {kind: 'answer', body: 'Hello.'});
  assert.deepEqual(items.map(i => i.kind), ['user', 'answer']);
  assert.equal((items[1] as {body: string}).body, 'Hello.');
  assert.equal((items[1] as {streaming?: boolean}).streaming, false);
});

test('a failed turn keeps the partial reply and shows the error', () => {
  const items = run({kind: 'delta', body: 'Part'}, {kind: 'answer', body: '', error: 'Rate limited'});
  assert.deepEqual(items.map(i => 'body' in i && i.body), ['Part', 'Rate limited']);
});

test('consecutive tools group, and results match by id in any order', () => {
  const items = run(
    {kind: 'tool', id: 'a', name: 'grep', label: 'x'}, {kind: 'tool', id: 'b', name: 'bash', label: 'y'},
    {kind: 'result', id: 'b', failed: true, body: 'no'}, {kind: 'result', id: 'a', body: 'yes'},
  );
  assert.equal(items.length, 1);
  assert.deepEqual((items[0] as Extract<Item, {kind: 'tools'}>).calls.map(c => [c.id, c.status, c.output]), [['a', 'done', 'yes'], ['b', 'failed', 'no']]);
});

test('settling a stopped run leaves nothing in progress', () => {
  const items = settle(run({kind: 'tool', id: 'a', name: 'bash', label: 'sleep'}, {kind: 'delta', body: 'Wait'}));
  assert.equal((items[0] as Extract<Item, {kind: 'tools'}>).calls[0].status, 'failed');
  assert.equal((items[1] as {streaming?: boolean}).streaming, false);
});

test('keys stay unique and stable as items grow', () => {
  const before = run({kind: 'user', body: 'a'}, {kind: 'notice', body: 'b'});
  const after = reduceTranscript(before, {kind: 'delta', body: 'c'});
  assert.deepEqual(after.map(i => i.key), ['0', '1', '2']);
  assert.equal(after[0], before[0]);
});

test('tool groups are described like the current app', () => {
  const call = (id: string, name: string, status: ToolCall['status'] = 'done', label = 'x') => ({id, name, label, status});
  assert.equal(describeCalls([call('a', 'bash', 'done', 'npm test')]), 'Ran command npm test');
  assert.equal(describeCalls([call('a', 'read'), call('b', 'bash', 'running')]), '1 of 2 operations completed');
  assert.equal(summarizeCalls([call('a', 'read'), call('b', 'grep'), call('c', 'grep')]), 'Explored 1 file, 2 searches');
  assert.equal(activeCalls([{key: '0', kind: 'tools', calls: [call('a', 'read'), call('b', 'bash', 'running', 'ls'), call('c', 'edit', 'running')]}]), 'Running command ls + 1 more');
});

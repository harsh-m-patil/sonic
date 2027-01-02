const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {read} = require('../android/runtime/source.cjs');
const bridge = read('bridge.ts');
const source = [...['runtime-prelude.ts', 'effect.js', 'sonic-path.ts', 'harness.ts', 'usage.ts'].map(read),
  bridge.slice(bridge.indexOf('async function* lines'), bridge.indexOf('const folder ='))].join('\n');

const DAY = 86_400_000, starts = [0, 1, 2].map(i => Date.UTC(2026, 11, 26)+i*DAY);
const catalog = {
  reseller: {models: {a: {id: 'claude-opus-5-6', cost: {input: 99, output: 99}}}},
  anthropic: {models: {a: {id: 'claude-opus-5-6', cost: {input: 4, output: 20, cache_read: 0.2, cache_write: 5}}}},
  openai: {models: {a: {id: 'gpt-5.6', cost: {input: 5, output: 30, cache_read: 0.5,
    tiers: [{input: 10, output: 45, cache_read: 1, tier: {type: 'context', size: 1000}}]}}}},
};
function setup(t, fetch = async () => ({ok: true, json: async () => catalog}), home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'))) {
  t.after(() => fs.rmSync(home, {recursive: true, force: true}));
  const api = new Function('require', 'process', 'fetch', 'console', source+'\nreturn {usageReport:request=>Effect.runPromise(usageReport(request)),recordUsage:row=>Effect.runSync(recordUsage(row)),priceTable,modelPrice,usageCost};')(
    require, {...process, env: {HOME: home}}, fetch, {error() {}});
  const write = (file, rows) => {
    const target = path.join(home, file);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, rows.map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\n')+'\n');
  };
  return {home, api, write};
}
const claude = (id, output, extra = {}) => ({type: 'assistant', timestamp: new Date(starts[1]+5).toISOString(), sessionId: 's1',
  message: {id, model: 'claude-opus-5-6', usage: {input_tokens: 10, output_tokens: output, cache_read_input_tokens: 100, cache_creation_input_tokens: 0}}, ...extra});
const pi = (responseId, at, usage) => ({role: 'assistant', model: 'gpt-5.6', timestamp: at, responseId, usage: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...usage}});

test('counts each Claude reply once, at its final size, and skips broken lines', async t => {
  const {api, write} = setup(t);
  write('.claude/projects/a/s1.jsonl', [claude('m1', 1), claude('m1', 50), '{"usage" broken', claude('old', 9, {timestamp: '2020-01-01T00:00:00Z'})]);
  write('.claude/projects/a/s2.jsonl', [claude('m1', 50, {sessionId: 's2'})]); // A fork repeats it.
  write('.claude/projects/a/s1/subagents/x.jsonl', [claude('m2', 5)]);
  const {rows, sessions, each, hours} = await api.usageReport({starts});
  assert.deepEqual(rows.map(({cost, ...row}) => row), [{day: 1, harness: 'claude', model: 'claude-opus-5-6',
    input: 20, output: 55, cacheRead: 200, cacheWrite: 0, unpriced: 0}]);
  assert.deepEqual(sessions, {claude: {1: 1}});
  assert.deepEqual(each.map(({cost, ...one}) => one), [{day: 1, harness: 'claude', tokens: 275}]);
  assert.equal(hours.length, 1);assert.equal(hours[0].tokens[0], 275);assert(Math.abs(hours[0].cost[0]-rows[0].cost) < 1e-12);
  assert(Math.abs(rows[0].cost-(20*4+55*20+200*0.2)/1e6) < 1e-12);
});

test('merges Pi files and databases, OpenCode and Sonic’s own log', async t => {
  const {home, api, write} = setup(t);
  const same = pi('r1', starts[0]+1, {input: 7});
  write('.pi/pocket/p/2026_one.jsonl', [{type: 'message', message: same}]);
  const db = new DatabaseSync(path.join(home, '.pi/pocket/p/one.sqlite'));
  db.exec('CREATE TABLE entries (record TEXT)');
  for (const m of [same, pi('r2', starts[2]+1, {output: 3})]) db.prepare('INSERT INTO entries VALUES (?)').run(JSON.stringify({model: [m]}));
  db.close();
  fs.mkdirSync(path.join(home, '.local/share/opencode'), {recursive: true});
  const oc = new DatabaseSync(path.join(home, '.local/share/opencode/opencode.db'));
  oc.exec('CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT)');
  oc.prepare('INSERT INTO session_message VALUES (?,?,?,?,?)').run('m', 's', 'assistant', starts[1],
    JSON.stringify({model: {id: 'mystery'}, tokens: {input: 1, output: 2, reasoning: 3, cache: {read: 4, write: 5}}}));
  oc.close();
  api.recordUsage({harness: 'cursor', session: 'c', model: 'auto', input: 8, output: 1, cacheRead: 0, cacheWrite: 0, at: starts[2]+9});
  write('.pi/pocket/p/broken.sqlite', ['not a database']);
  const {rows, sessions, skipped} = await api.usageReport({starts});
  const totals = Object.fromEntries(rows.map(r => [r.harness+r.day, [r.input+r.output+r.cacheRead+r.cacheWrite, r.unpriced]]));
  assert.deepEqual(totals, {pi0: [7, 0], pi2: [3, 0], opencode1: [15, 15], cursor2: [9, 9]});
  assert.deepEqual(sessions, {pi: {2: 1}, opencode: {1: 1}, cursor: {2: 1}}); // Counted on its last day only.
  assert.equal(skipped, 1);
});

test('prices come from the model’s maker, with size tiers and one-hour cache writes', t => {
  const {api} = setup(t), table = api.priceTable(catalog);
  assert.equal(api.modelPrice(table, 'anthropic/claude-opus-5.6-thinking-high').input, 4);
  assert.equal(api.modelPrice(table, 'claude-opus-5-6-20261101').input, 4);
  assert.equal(api.modelPrice(table, 'constructor'), undefined);
  const row = {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, context: true};
  assert.equal(api.usageCost({...row, input: 1000}, table['gpt-5-6']), 0.005);
  assert.equal(api.usageCost({...row, input: 2000}, table['gpt-5-6']), 0.02);
  assert.equal(api.usageCost({...row, input: 2000, context: false}, table['gpt-5-6']), 0.01);
  assert.equal(api.usageCost({...row, cacheWrite: 3e6, cacheWrite1h: 1e6}, table['claude-opus-5-6']), 18);
});

test('tokens still show without prices, and saved prices are reused', async t => {
  let calls = 0, online = false;
  const {api, write} = setup(t, async () => {calls++;if (!online) throw Error('offline');return {ok: true, json: async () => catalog};});
  write('.claude/projects/a/s1.jsonl', [claude('m1', 50)]);
  const offline = await api.usageReport({starts});
  assert.equal(offline.priced, false);assert.equal(offline.rows[0].unpriced, 160);
  online = true;
  assert.equal((await api.usageReport({starts})).priced, true);
  await api.usageReport({starts});
  assert.equal(calls, 2);
  await assert.rejects(api.usageReport({starts: ['x']}), /Invalid range/);
});


test('a restart reads only what transcripts gained, and a rewritten one whole', async t => {
  const first = setup(t), {home, write} = first, file = path.join(home, '.claude/projects/a/s1.jsonl');
  const output = async api => (await api.usageReport({starts})).rows.reduce((sum, row) => sum+row.output, 0);
  write('.claude/projects/a/s1.jsonl', [claude('m1', 1), claude('m1', 50), claude('m2', 5)]);
  write('.claude/projects/a/s2.jsonl', [claude('other', 1000)]);
  assert.equal(await output(first.api), 1055);
  const cache = path.join(home, '.sonic/usage-cache.json'), saved = JSON.parse(fs.readFileSync(cache, 'utf8'));
  assert.equal(saved.files[file].rows.length, 2);assert.equal(fs.statSync(cache).mode & 0o777, 0o600);
  // Spoiling what was already read shows that it isn't read again.
  const spoil = () => {
    const bytes = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, bytes.replace('"output_tokens":5,', '"output_tokens":7,').replace('"output_tokens":50,', '"output_tokens":90,'));
  };
  write('.claude/projects/a/s1.jsonl', ['x'.repeat(300), claude('m1', 50), 'y'.repeat(300)]);
  assert.equal(await output(setup(t, undefined, home).api), 1050, 'rewritten: read whole');
  spoil();
  const half = JSON.stringify(claude('m3', 2));
  fs.appendFileSync(file, JSON.stringify(claude('m1', 60))+'\n'+half.slice(0, 40));
  assert.equal(await output(setup(t, undefined, home).api), 1060, 'the reply grew, and the unfinished line waits');
  fs.appendFileSync(file, half.slice(40)+'\n');
  assert.equal(await output(setup(t, undefined, home).api), 1062);
  write('.claude/projects/a/s1.jsonl', [claude('m9', 3)]);
  fs.rmSync(path.join(home, '.claude/projects/a/s2.jsonl'));
  assert.equal(await output(setup(t, undefined, home).api), 3, 'shorter: read whole, and a deleted one is gone');
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(cache, 'utf8')).files), [file]);
  fs.writeFileSync(cache, '{broken');
  assert.equal(await output(setup(t, undefined, home).api), 3, 'a damaged cache only costs time');
});

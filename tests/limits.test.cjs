const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {read} = require('../android/runtime/source.cjs');
// The real providers, cut down to what limits are asked of.
const agents = `const Providers=Context.Service()('p'),all=()=>new Map(Object.entries({
  claude:{limits:fresh=>limitSources.claude(fresh)},codex:{limits:fresh=>limitSources.codex(fresh)},opencode:{limits:fresh=>limitSources.opencode(fresh)},
  antigravity:{limits:fresh=>limitSources.antigravity(fresh),limitsReady:()=>fs.existsSync(agyProfile())}}));`;
const source = [read('effect.js'), agents, read('sonic-path.ts'), read('limits.ts')].join('\n');

function setup(deps) {
  const all = {projects: '/p', fs: {existsSync: () => true}, agyProfile: () => '/profile', availableHarnesses: () => ['pi', 'cursor', 'opencode', 'claude', 'antigravity'],
    harnessReady: () => true, claudeProbe: null, agyStart: null, acquireOpencodeRuntime: null, releaseOpencodeRuntime() {}, ...deps};
  return new Function(...Object.keys(all), source+'\nconst run=source=>()=>Effect.runPromise(source);'+
    'return {claudeLimits:run(claudeLimits),agyLimits:run(agyLimits),opencodeLimits:run(opencodeLimits),reportLimits:(...args)=>Effect.runPromise(reportLimits(...args).pipe(Effect.provideService(Providers,all())))};')(...Object.values(all));
}
const claude = usage => ({claudeProbe: async (cwd, ask) => ask({usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => usage})});

test('Claude limits keep reported windows only, and an API key has none', async () => {
  const at = '2026-12-28T20:20:00+00:00';
  assert.deepEqual(await setup(claude({subscription_type: 'pro', rate_limits: {five_hour: {utilization: 28, resets_at: at},
    seven_day: {utilization: 15, resets_at: null}, seven_day_opus: null, model_scoped: [{display_name: 'Fable', utilization: 3, resets_at: at}],
    extra_usage: {is_enabled: false, utilization: 9}}})).claudeLimits(),
  {plan: 'Pro', limits: [{name: '5 hours', used: 28, resets: Date.parse(at)}, {name: '7 days', used: 15, resets: null},
    {name: '7 days, Fable', used: 3, resets: Date.parse(at)}]});
  assert.deepEqual(await setup(claude({subscription_type: null, rate_limits: null})).claudeLimits(), {plan: null, limits: []});
});

function agy(version, quota) {
  const asked = [];
  let closed = 0;
  const agyStart = async (cwd, {update}) => ({info: {agentInfo: {version}}, close() {closed++;}, async request(method, params) {
    asked.push(params.prompt?.[0].text || method);
    if (method === 'session/new') return {sessionId: 's', _meta: {antigravity: {tier: {name: 'Google AI Pro'}}}};
    for (const text of ['### Session\n- Total tokens: 0\n\n### Quo', quota]) update({update: {sessionUpdate: 'agent_message_chunk', content: {text}}});
  }});
  return {asked, closed: () => closed, api: setup({agyStart})};
}
test('Claude limits that time out are retried with backoff, then reported as an error', async () => {
  const late = {subscription_type: 'pro', rate_limits_available: true, rate_limits: null};
  const answers = [late, {...late, rate_limits: {five_hour: {utilization: 2, resets_at: ''}}}];
  const waits = [];
  const source = {setTimeout: (done, wait) => {waits.push(wait);done();}, claudeProbe: async (cwd, ask) => ask({usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => answers.shift() || late})};
  assert.equal((await setup(source).claudeLimits()).limits[0].used, 2);
  waits.length = 0;
  await assert.rejects(setup(source).claudeLimits(), /couldn’t load your limits/);
  assert.deepEqual(waits, [1000, 2000, 4000]);
});
test('Antigravity limits turn what is left into what is used', async () => {
  const one = agy('1.6.4', 'ta\n- **Gemini Models**\n  - Weekly Limit Remaining: 0% (resets 2026-12-31 12:26 IST)\n  - Five Hour Limit Remaining: disabled');
  assert.deepEqual(await one.api.agyLimits(), {plan: 'Google AI Pro',
    limits: [{name: '7 days', used: 100, resets: new Date(2026, 11, 31, 12, 26).getTime()}]});
  assert.equal(one.closed(), 1);
  const two = agy('1.6.4', 'ta\n- **Gemini**\n  - Weekly Limit Remaining: 75%\n- **Others**\n  - Five Hour Limit Remaining: 40%');
  assert.deepEqual((await two.api.agyLimits()).limits, [{name: '7 days, Gemini', used: 25, resets: null}, {name: '5 hours, Others', used: 60, resets: null}]);
});
test('an older Antigravity is never sent /usage, because it would reach the model', async () => {
  const old = agy('1.5.30', '');
  await assert.rejects(old.api.agyLimits(), /1\.5\.31 or newer/);
  assert.deepEqual(old.asked, []);assert.equal(old.closed(), 1);
});

test('OpenCode limits cover Go and budgets, and release the server', async () => {
  let held = 0, info = {go: {rolling: {percent: 10, resetsAt: 1}, weekly: {percent: 99.7, limited: true, resetsAt: 2}, monthly: {percent: 5, resetsAt: 3}},
    budgets: [{coverage: 'all', vendors: [], models: [], spent: 5, limit: 20, resetsAt: 4}]};
  const api = setup({acquireOpencodeRuntime: async () => {held++;return {client: {experimental: {usage: {limits: async () => info}}}};}, releaseOpencodeRuntime() {held--;}});
  assert.deepEqual(await api.opencodeLimits(), {plan: 'Go', limits: [{name: '5 hours', used: 10, resets: 1}, {name: '7 days', used: 100, resets: 2},
    {name: 'Month', used: 5, resets: 3}, {name: 'Budget', used: 25, resets: 4, note: '$5.00 of $20.00'}]});
  info = null;
  assert.deepEqual((await api.opencodeLimits()).limits, []);assert.equal(held, 0);
});

test('only agents that are set up are asked, one failure stays with its agent, and answers are shared', async () => {
  let starts = 0;
  const probe = claude({subscription_type: 'max', rate_limits: {}}).claudeProbe;
  const api = setup({harnessReady: id => id !== 'opencode', claudeProbe: (...args) => {starts++;return probe(...args);}, agyStart: async () => {throw Error('Signed out');}});
  const read = async () => {const out = [];await api.reportLimits({cursor: {signedIn: false}}, data => out.push(data));return out;};
  const [first, ...rest] = await read();
  assert.deepEqual(first, {agents: ['claude', 'antigravity'], silent: ['pi']});
  assert.deepEqual(rest.find(r => r.harness === 'antigravity'), {harness: 'antigravity', error: 'Signed out'});
  assert.deepEqual(rest.find(r => r.harness === 'claude'), {harness: 'claude', plan: 'Max', limits: []});
  await read();assert.equal(starts, 1);
  await api.reportLimits({cursor: {signedIn: false}, fresh: true}, () => {});assert.equal(starts, 2); // Retry skips the recent answer.
});

test('an unexpected reply from one agent does not hide the others', async () => {
  const api = setup({availableHarnesses: () => ['codex', 'claude'], claudeProbe: claude({subscription_type: 'max', rate_limits: {}}).claudeProbe,
    codexStart: async () => ({request: async () => ({}), close() {}}), codexAccount: () => null});
  const out = [];
  await api.reportLimits({cursor: {signedIn: false}}, data => out.push(data));
  assert.equal(out.find(r => r.harness === 'claude').plan, 'Max');
});

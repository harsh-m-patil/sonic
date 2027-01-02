const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {read} = require('../android/runtime/source.cjs');

const api = new Function('require', 'process', ['runtime-prelude.ts', 'effect.js', 'sonic-path.ts', 'composer.ts', 'about.ts'].map(read).join('\n')+
  ';async function git(){return "main\\n"} return {threadInfo: thread => Effect.runPromise(threadInfo(thread))};')(require, process);
const offers = () => ({skills: [{name: 'tidy', description: 'Tidy up'}], commands: []});

async function info(t, files, about, tools = []) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sonic-about-'));
  t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(cwd, name), body);
  return {cwd, ...(await api.threadInfo({cwd, harness: 'pi', offers, tools, about: () => ({told: 'Hi', ...about(cwd)})})).about};
}

test('a project file the agent did not load is reported as found', async t => {
  const pi = await info(t, {'AGENTS.md': '# Rules'}, () => ({files: [], tools: [{name: 'bash', source: 'pi', kind: 'commands'}]}), [{name: 'html_preview'}]);
  assert.deepEqual(pi.found, [{path: path.join(pi.cwd, 'AGENTS.md'), text: '# Rules', cut: false}]);
  assert.equal(pi.reported, true);assert.equal(pi.branch, 'main');assert.deepEqual(pi.skills, [{name: 'tidy', description: 'Tidy up'}]);
  assert.deepEqual(pi.tools.map(tool => [tool.name, tool.kind]), [['bash', 'commands'], ['html_preview', 'websites']]);
});

test('once the agent has loaded its own project file, another agent’s is not mentioned', async t => {
  const claude = await info(t, {'AGENTS.md': 'a', 'CLAUDE.md': 'x'.repeat(40_000)}, cwd => ({files: [{path: path.join(cwd, 'CLAUDE.md'), tokens: 9}, {path: '/gone.md'}]}));
  assert.deepEqual(claude.found, []);
  assert.equal(claude.files[0].cut, true);assert.equal(claude.files[0].text.length, 32*1024);
  assert.deepEqual(claude.files[1], {path: '/gone.md'});
});

test('an agent that reports nothing is marked so', async t => {
  const agent = await info(t, {'GEMINI.md': 'g'}, () => ({}));
  assert.equal(agent.reported, false);assert.equal(agent.listed, false);assert.equal(agent.found.length, 1);
});

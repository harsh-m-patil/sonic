const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {parseHTML} = require('../build/test-deps/node_modules/linkedom');
const {read} = require('../android/runtime/source.cjs');
const {asset} = require('../android/web/source.cjs');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

// The render tools with the parts of the bridge they use.
function runtime(t) {
  const home = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'visuals-'));
  t.after(() => fs.rmSync(home, {recursive: true, force: true}));
  const bridge = read('bridge.ts'), part = (from, to) => bridge.slice(bridge.indexOf(from), bridge.indexOf(to));
  const subagent = read('subagent.ts');
  const code = `const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');`+
    read('effect.js')+read('sonic-path.ts').replace("'use strict';", '')+'\n'+
    part('const formats', '// Every file in the project')+read('format.ts').split('const maxImageChars')[0]+
    `const subagentTitle=String;`+subagent.slice(subagent.indexOf('function untilAborted'), subagent.indexOf('// Everything subagents add'))+
    read('renders.ts').replace("'use strict';", '')+read('routines.ts').replace("'use strict';", '')+';({routineTools,renderTools,loadRender:id=>Effect.runSync(loadRender(id)),previews,previewDone,tool,result})';
  const api = vm.runInNewContext(code, {require, process: {env: {HOME: home}}, Buffer, setTimeout, clearTimeout, console, Promise, AbortSignal, URL});
  const asks = [], consent = {allow: true};
  const allow = async url => {asks.push(url);return consent.allow;};
  const call = (name, args, signal) => api.renderTools(home, allow).find(x => x.name === name).call(args, signal);
  return {...api, home, call, asks, consent};
}

test('html_render snapshots a file, embeds its pictures and names the snapshot', async t => {
  const {home, call, loadRender} = runtime(t), file = path.join(home, 'chart.html');
  fs.writeFileSync(path.join(home, 'dot.png'), Buffer.from(PNG, 'base64'));
  fs.writeFileSync(file, '<h1>Chart</h1><img alt="" src="dot.png"><script src="https://cdn.example/x.js"></script>');
  const {isError, content: [{text}]} = await call('html_render', {title: 'Chart', path: 'chart.html'});
  assert.equal(isError, false, text);
  assert.match(text, /no network: https:\/\/cdn\.example\/x\.js/);
  const id = /\[render:([0-9a-f]{64})\]/.exec(text)[1];
  fs.rmSync(file);fs.rmSync(path.join(home, 'dot.png'));
  assert(loadRender(id).includes('src="data:image/png;base64,'+PNG+'"'));
  assert.throws(() => loadRender('../../../etc/passwd'), /Unknown visual/);
});

test('html_render rejects what it cannot show', async t => {
  const {home, call} = runtime(t);
  fs.writeFileSync(path.join(home, 'secret.txt'), 'x');
  for (const [args, reason] of [[{}, /either/], [{html: 'a', path: 'b.html'}, /either/], [{path: 'secret.txt'}, /\.html/],
    [{html: ' '}, /empty/], [{html: 'x'.repeat(600*1024)}, /512 KB/], [{html: '<img src="gone.png">'}, /Could not embed gone\.png/],
    [{html: '<img src="secret.txt">'}, /Not a picture/]]) {
    const {isError, content} = await call('html_render', {title: 'T', ...args});
    assert(isError);assert.match(content[0].text, reason);
  }
});

test('html_preview returns the screenshot, size and console from the app', async t => {
  const {call, previews, previewDone} = runtime(t), asked = [];
  assert.match((await call('html_preview', {html: '<p>x'})).content[0].text, /not connected/);
  previews.send = event => {
    asked.push(event);
    setImmediate(() => previewDone({id: event.id, width: 360, height: 900, pageWidth: 520, console: ['error: boom'], image: 'aGk='}));
  };
  const {isError, content} = await call('html_preview', {html: '<p>x', theme: 'light'});
  assert.equal(isError, false);assert.equal(asked[0].kind, 'html_preview');assert.equal(asked[0].theme, 'light');
  assert.match(content[0].text, /360 CSS px wide, 900 px tall.*520 px[^]*error: boom/);
  assert.equal(JSON.stringify(content[1]), '{"type":"image","data":"aGk=","mimeType":"image/jpeg"}');
  // A stopped agent doesn't leave the next preview waiting.
  previews.send = () => {};
  const stop = new AbortController(), stopped = call('html_preview', {html: 'x'}, stop.signal);
  setImmediate(() => stop.abort());
  assert((await stopped).isError);
  previews.send = event => setImmediate(() => previewDone({id: event.id, error: 'The page crashed the browser.'}));
  assert.match((await call('html_preview', {html: 'x'})).content[0].text, /crashed/);
});

test('html_preview loads a website, asking first unless it is on this phone', async t => {
  const {call, previews, previewDone, tool, asks, consent} = runtime(t), asked = [];
  previews.send = event => {
    asked.push(event);
    setImmediate(() => previewDone({id: event.id, width: 360, height: 5200, pageWidth: 360, console: [], image: 'aGk='}));
  };
  const {isError, content} = await call('html_preview', {url: 'https://example.com'});
  assert.equal(isError, false, content[0].text);assert.equal(asked[0].url, 'https://example.com/');assert(!('html' in asked[0]));
  assert.match(content[0].text, /5200 px tall.*only the top 2000 px/);assert.equal(content[1].data, 'aGk=');
  for (const url of ['http://example.com', 'file:///etc/hosts', 'javascript:1', 'example.com', 7])
    assert.match((await call('html_preview', {url})).content[0].text, /https/);
  assert.match((await call('html_preview', {url: 'https://example.com', html: 'x'})).content[0].text, /only one/);
  assert.equal(asked.length, 1);assert.deepEqual(asks, ['https://example.com/']);
  // A server on this phone needs no approval, and may use plain HTTP.
  for (const url of ['http://localhost:3000/a', 'http://127.0.0.1:8080/']) assert.equal((await call('html_preview', {url})).isError, false);
  assert.equal(asks.length, 1);assert.equal(asked.length, 3);
  consent.allow = false;
  assert.match((await call('html_preview', {url: 'https://example.com/?q=secret'})).content[0].text, /not approved/);
  assert.equal(asked.length, 3);
  assert.equal(tool('1', 'mcp__sonic__html_preview', {url: 'https://example.com'}).label, 'https://example.com');
});

test('every harness spelling of html_render becomes the same row', t => {
  const {tool} = runtime(t);
  for (const name of ['html_render', 'mcp__sonic__html_render', 'sonic_0123abcd_html_render']) {
    const row = tool('1', name, {title: 'Chart', path: 'a.html'});
    assert.equal(row.name, 'html_render');assert.equal(row.label, 'Chart');
  }
  assert.equal(tool('1', 'mcp', {toolName: 'html_render', args: {title: 'Chart'}}).label, 'Chart');
});

test('each harness’s pictures reach the app in one shape', t => {
  const {result} = runtime(t), image = {type: 'image', mimeType: 'image/png', data: PNG};
  for (const block of [image,
    {type: 'image', source: {type: 'base64', media_type: 'image/png', data: PNG}},
    {image: {mimeType: 'image/png', data: PNG}},
    {type: 'file', mime: 'image/png', uri: 'data:image/png;base64,'+PNG}]) {
    const row = result('1', {content: [{type: 'text', text: 'Read'}, block]});
    assert.equal(JSON.stringify(row.images), JSON.stringify([image]));assert.equal(row.body, 'Read');
  }
  assert.equal('images' in result('1', {content: [{type: 'image', mimeType: 'image/svg+xml', data: PNG}]}), false);
});

test('only the first claim of the Android interface gets its key', () => {
  let claims = 0;
  const calls = [], Native = {claim: () => claims++ ? '' : 'key', names: key => key === 'key' ? '["send","embedded"]' : '[]',
    call: (key, name, args) => {calls.push([key, name, args]);return name === 'embedded' ? '{"value":true}' : '{}';}};
  const page = {Native}, frame = {Native};
  vm.runInNewContext(asset('device.js'), page);vm.runInNewContext(asset('device.js'), frame);
  assert.equal(page.Device.embedded(), true);assert.equal(page.Device.send('x'), undefined);
  assert.deepEqual(calls[1], ['key', 'send', '["x"]']);
  assert.equal(frame.Device.send, undefined);
  // It has to run before anything else, and nothing may register the open interface again.
  assert.equal(/<script src="([^"]+)"/.exec(asset('index.html'))[1], 'device.js');
  const main = fs.readFileSync(path.join(__dirname, '../android/src/MainActivity.java'), 'utf8');
  assert.deepEqual(main.match(/addJavascriptInterface\([^)]*\)[^)]*\)/g), ['addJavascriptInterface(new Native(),"Native")']);
});

test('the frame is sandboxed, offline and leaves the page its own names', () => {
  const java = fs.readFileSync(path.join(__dirname, '../android/src/Render.java'), 'utf8');
  assert.match(java, /"sandbox allow-scripts; default-src 'none'/);
  assert.doesNotMatch(java, /allow-same-origin|connect-src|addJavascriptInterface\(/);
  const {document} = parseHTML(asset('frame.html')), written = [], posted = [], listeners = {};
  const parent = {postMessage: data => posted.push(data)};
  const window = {parent, document, addEventListener: (type, fn) => {listeners[type] = fn;}, ResizeObserver: class {observe() {}}};
  window.window = window;
  Object.assign(document, {open() {}, write: html => written.push(html), close() {}});
  document.documentElement.getBoundingClientRect = () => ({height: 321.4});
  const context = vm.createContext(window);
  vm.runInContext(document.querySelector('script').textContent, context);
  assert.equal(posted[0].ready, true);
  listeners.message({source: {}, data: {html: 'spoofed'}});assert.equal(written.length, 0);
  listeners.message({source: parent, data: {html: '<p>Hi', theme: 'light'}});
  assert.match(written[0], /data-theme="light"[^]*<p>Hi$/);assert.equal(posted[1].height, 322);
  vm.runInContext('const show=1,measure=2,STYLE=3,embedded=4', context);
});


test('widget_publish has the app draw a widget and keeps its source', async t => {
  const {home, call, previews, previewDone, tool} = runtime(t), asked = [];
  const answer = more => event => {asked.push(event);setImmediate(() => previewDone({id: event.id, width: 160, height: 172, pageWidth: 160, pageHeight: 172, taps: 1, state: 'asked', console: [], image: 'aGk=', ...more}));};
  const page = {name: 'system-stats', title: 'System stats', size: 'small', html: '<p>x</p>'};
  previews.send = answer();
  const {isError, content} = await call('widget_publish', page), file = path.join(home, '.pi/pocket/widgets/system-stats.html');
  assert.equal(isError, false);assert.match(content[0].text, /asking the user[^]*160 by 172[^]*1 working/);assert(content[0].text.includes(file));
  assert.equal(content[1].data, 'aGk=');assert.equal(fs.readFileSync(file, 'utf8'), '<p>x</p>');
  assert.equal(asked[0].kind, 'widget_publish');assert.equal(asked[0].size, 'small');assert.equal(asked[0].theme, 'dark');
  // A change needs only the name, and says when the content doesn't fit.
  previews.send = answer({state: 'placed', pageHeight: 300, console: ['error: boom']});
  const changed = (await call('widget_publish', {name: page.name, path: file})).content[0].text;
  assert.match(changed, /now shows this design[^]*cut off: it needs 160 by 300[^]*error: boom/);assert(!('size' in asked[1]));
  // One that doesn't draw leaves the last source alone.
  previews.send = answer({error: 'The page crashed the browser.'});
  assert((await call('widget_publish', {...page, html: 'bad'})).isError);assert.equal(fs.readFileSync(file, 'utf8'), '<p>x</p>');
  for (const name of ['../x', 'Has Space', '', 7]) assert.match((await call('widget_publish', {...page, name})).content[0].text, /Name the widget/);
  assert.equal(tool('1', 'mcp__sonic__widget_publish', page).label, 'System stats');
});

test('routine_save sends the app a proposal with this thread’s defaults', async t => {
  const {home, routineTools, previews, previewDone} = runtime(t), asked = [];
  previews.send = event => {asked.push(event);setImmediate(() => previewDone({id: event.id, text: 'Saved paused.'}));};
  const save = args => routineTools(home, 'codex').find(x => x.name === 'routine_save').call(args);
  const routine = {name: 'News', prompt: 'Summarize', type: 'cron', spec: '0 9 * * *'};
  assert.equal((await save(routine)).content[0].text, 'Saved paused.');
  assert.equal(asked[0].kind, 'routine_save');assert.equal(asked[0].defaults.harness, 'codex');
  assert.equal(asked[0].defaults.cwd, home);assert.equal(asked[0].defaults.approvals, 'edits');
  // A change needs only the id and what differs.
  await save({id: 'a', paused: true, cwd: '.'});assert.equal(asked[1].routine.cwd, home);
  for (const bad of [{name: 'x'}, {id: 'a', type: 'interval'}, {...routine, cwd: 'missing'}]) assert((await save(bad)).isError);
  assert.equal(asked.length, 2);
});

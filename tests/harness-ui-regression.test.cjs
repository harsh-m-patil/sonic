const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {parseHTML} = require('../build/test-deps/node_modules/linkedom');
const {asset} = require('../android/web/source.cjs');
const html = asset('index.html');
const home = '/data/data/com.termux/files/home';
const baseAssets = ['effect.js', 'vendor/words.js', 'syntax.js', 'markdown.js', 'tool-output.js', 'operations.js', 'visuals.js',
  'review.js', 'github.js', 'pull-files.js', 'attachments.js', 'inbox.js', 'projects.js', 'routines.js', 'login.js', 'fuzzy.js', 'suggest.js', 'settings.js', 'terminal.js', 'editor.js', 'changes.js', 'pickup.js', 'files.js', 'onboarding.js', 'toast.js', 'dictation.js', 'turns.js', 'commit.js', 'copies.js', 'updates.js', 'widget.js'];

function boot(files) {
  const source = files.map(asset).join('\n');
  const {window, document} = parseHTML(html);
  const sent = [];
  const $ = id => document.getElementById(id);
  $('problem').scrollIntoView = () => {};
  vm.runInNewContext(source, {
    window, document, WebAssembly, TextEncoder, TextDecoder, atob, crypto: {randomUUID: () => '11111111-1111-4111-8111-111111111111'},
    Device: {
      send: line => sent.push(JSON.parse(line)),
      embedded: () => true, runtime: () => 'bundled', provider: () => 'openai', manageProvider: () => {},
      connect: () => sent.push({type: 'connect'}),
    },
    localStorage: {getItem: () => null, setItem: () => {}, removeItem: () => {}},
    setTimeout: () => 1, clearTimeout: () => {},
    matchMedia: () => ({matches: false}), requestAnimationFrame: () => {},
    fetch: async () => ({ok: false}),
  }, {filename: 'app.js'});
  const emit = (kind, props = {}) => window.receive({kind, ...props});
  return {emit, $, sent, document};
}

function openLiveThread(ctx) {
  ctx.emit('connected', {
    home,
    live: {cwd: home, session: '11111111-1111-4111-8111-111111111111', epoch: 1},
  });
}

test('provider icons without harness.js still finish opening a thread', () => {
  const ctx = boot([...baseAssets, 'app.js', 'context.js', 'info.js']);
  openLiveThread(ctx);
  try { ctx.emit('state', {model: {id: 'x', name: 'X', provider: 'openai'}, level: 'low'}); } catch {}
  ctx.emit('ready');
  assert.equal(ctx.$('status').textContent, 'Ready', 'status label should update after ready');
  assert.notEqual(ctx.$('activityLabel').textContent, 'Opening workspace…');
  assert.notEqual(ctx.$('activityLabel').textContent, 'Opening workspace…');
});

test('provider icons with harness.js clear starting state', () => {
  const ctx = boot([...baseAssets, 'harness.js', 'effort.js', 'app.js', 'context.js', 'info.js']);
  openLiveThread(ctx);
  ctx.emit('state', {model: {id: 'x', name: 'X', provider: 'openai'}, level: 'low'});
  ctx.emit('ready');
  assert.equal(ctx.$('status').textContent, 'Ready');
});
test('the WebView serves every script and style the page loads', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '../android', file), 'utf8');
  const served = /shouldInterceptRequest[\s\S]*?new String\[\]\{([^}]*)\}/.exec(read('src/MainActivity.java'))[1];
  for (const [, asset] of read('assets/index.html').matchAll(/<(?:script src|link rel="stylesheet" href)="([^"]+)"/g)) {
    assert.ok(served.includes(`"${asset}"`), asset);
  }
});

test('provider logos are embedded in the page', () => {
  const {document} = parseHTML(html);
  const logos = vm.runInNewContext(asset('harness.js')+';PROVIDER_LOGOS', {});
  for (const logo of Object.values(logos)) assert.ok(document.getElementById('provider-'+logo), logo);
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
});

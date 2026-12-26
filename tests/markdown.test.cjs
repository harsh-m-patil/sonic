const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {parseHTML} = require('../build/test-deps/node_modules/linkedom');
const asset = name => fs.readFileSync(path.join(__dirname, name.startsWith('vendor/') ? '../build/web-assets' : '../android/assets', name), 'utf8');

function renderer(mermaid) {
  const {window, document} = parseHTML(asset('diagram.html'));
  vm.runInNewContext(asset('diagram.js'), {window, document, mermaid});
  return {document, render:window.renderDiagram};
}

test('diagram controller uses strict offline rendering and preserves source as text', async()=>{
  let config, input;
  const {document,render}=renderer({
    initialize:opts=>config=opts,
    render:async(id,source)=>{input=source;return {svg:'<svg xmlns="http://www.w3.org/2000/svg"><text>Start</text></svg>'}}
  });
  const source='flowchart LR\n A["<img src=x onerror=alert(1)>"] --> B';
  await render(source,true);
  assert.equal(config.securityLevel,'strict');assert.equal(config.startOnLoad,false);
  assert.equal(config.flowchart.htmlLabels,false);assert.equal(config.theme,'dark');
  assert.equal(config.maxEdges,500);assert.equal(input,source);
  assert.equal(document.getElementById('source').textContent,source);
  assert.equal(document.getElementById('source').querySelector('img'),null);
  assert(document.getElementById('diagram').querySelector('svg'));
  assert(document.getElementById('status').hidden);
});

test('invalid diagrams leave an error and source, not partial SVG or HTML', async()=>{
  const {document,render}=renderer({initialize(){},render:async()=>{throw new Error('<script>invalid syntax</script>')}});
  await render('invalid diagram',false);
  assert.match(document.getElementById('status').textContent,/Could not render.*\n<script>invalid syntax/s);
  assert.equal(document.querySelector('script:not([src])'),null);
  assert.equal(document.getElementById('source').textContent,'invalid diagram');
  assert.equal(document.getElementById('diagram').childElementCount,0);
});

test('diagram size and configuration limits apply before invoking Mermaid', async()=>{
  const {document,render}=renderer({initialize(){throw new Error('Must not initialize')}});
  for(const source of ['x'.repeat(32001),'%%{init: {"securityLevel":"loose"}}%%\nflowchart LR\n A-->B','---\nconfig:\n securityLevel: loose\n---\nflowchart LR\n A-->B']) {
    await render(source,false);
    assert.match(document.getElementById('status').textContent,/limit|directives/);
    assert.equal(document.getElementById('source').textContent,source);
  }
});

test('diagram document blocks remote resources and does not load application scripts',()=>{
  const html=asset('diagram.html');
  assert.match(html,/default-src 'none'/);assert.match(html,/frame-src 'none'/);
  assert.doesNotMatch(html,/unsafe-eval|https?:\/\/|app\.js|markdown\.js/);
  assert.match(html,/vendor\/mermaid\.js/);
});

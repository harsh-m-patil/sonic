const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const {asset} = require('../android/web/source.cjs');

test('a library loads once for everyone waiting, and again after a failure', async () => {
  const added = [], window = {};
  const el = () => ({remove() {}});
  const loadDiffs = vm.runInNewContext([asset('effect.js'), asset('syntax.js'), 'loadDiffs'].join('\n'),
    {window, el, document: {head: {append: script => added.push(script)}}, setTimeout, clearTimeout, setImmediate});

  const first = loadDiffs(), second = loadDiffs();
  assert.equal(added.length, 1);
  assert.equal(added[0].src, 'vendor/diffs.js');
  added[0].onerror();
  await assert.rejects(first, {message: 'Could not load the code view.'});
  await assert.rejects(second, {message: 'Could not load the code view.'});

  const third = loadDiffs();
  assert.equal(added.length, 2);
  window.SonicDiffs = {};
  added[1].onload();
  assert.equal(await third, window.SonicDiffs);
  assert.equal(await loadDiffs(), window.SonicDiffs);
  assert.equal(added.length, 2);
});

test('the element ids typed for the scripts match the page', () => {
  const kind = {button: 'HTMLButtonElement', textarea: 'HTMLTextAreaElement', input: 'HTMLInputElement', circle: 'SVGCircleElement'};
  const page = [...asset('index.html').matchAll(/<([a-z0-9]+)\b[^>]*?\sid="([^"]+)"/g)]
    .filter(([, tag]) => kind[tag]).map(([, tag, id]) => `${id}: ${kind[tag]};`);
  const typed = fs.readFileSync(path.join(__dirname, '../android/web/types/page.d.ts'), 'utf8').match(/^ {2}.+;$/gm).map(line => line.trim());
  assert.deepEqual(typed, page);
});

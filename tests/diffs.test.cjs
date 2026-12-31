const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// The bundle as the app loads it. Drawing needs a real browser, so this covers what it reads and works out.
const context = vm.createContext({document: {documentElement: {dataset: {theme: 'dark'}}}, MutationObserver: class {observe() {}}, navigator: {userAgent: '', platform: 'Linux'}, console, structuredClone, WebAssembly, atob, btoa,
  TextEncoder, TextDecoder, TransformStream, ReadableStream, performance, setTimeout, clearTimeout, queueMicrotask, URL});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../build/web-assets/vendor/diffs.js'), 'utf8')+';globalThis.SonicDiffs=SonicDiffs', context);
const {readPatch, undoPatch, conflictsIn} = context.SonicDiffs;

test('the bundle works without a network: nothing is fetched or imported later', () => {
  const source = fs.readFileSync(path.join(__dirname, '../build/web-assets/vendor/diffs.js'), 'utf8');
  assert.doesNotMatch(source, /[^.\w]import\(/);assert(source.length < 2_600_000, 'Shiki’s grammars stay out');
});
test('a patch from GitHub is read whole, even when its lines look like headers', () => {
  const diff = readPatch({name: 'a "b"\t.sql', status: 'modified', patch: '@@ -1,3 +1,3 @@ x\n a\n--- foo\n+++ bar\n c\n@@ -20,2 +20,3 @@\n t\n+diff --git a/x b/x\n u'});
  assert.equal(diff.name, 'a "b"\t.sql');assert.equal(diff.hunks.length, 2);
  assert.deepEqual([...diff.deletionLines], ['a\n', '-- foo\n', 'c\n', 't\n', 'u\n']);
  assert.throws(() => readPatch({name: 'a', patch: 'nonsense'}));
});
test('the old file comes from the new one and its patch', () => {
  const old = Array.from({length: 40}, (_, i) => 'line '+i), now = [...old];
  now.splice(30, 2, 'thirty');now.splice(10, 0, 'extra', 'more');now.shift();
  const diff = readPatch({name: 'a', patch: ['@@ -1,2 +1 @@', '-line 0', ' line 1', '@@ -10,2 +9,4 @@', ' line 9', '+extra', '+more', ' line 10',
    '@@ -30,4 +31,3 @@', ' line 29', '-line 30', '-line 31', '+thirty', ' line 32'].join('\n')});
  assert.equal(undoPatch(diff, now.join('\n')+'\n'), old.join('\n')+'\n');
  assert.throws(() => undoPatch(diff, 'something else\n'), /no longer matches/);
  const emptied = readPatch({name: 'a', status: 'modified', patch: '@@ -2,2 +1,0 @@\n-b\n-c'});
  assert.equal(undoPatch(emptied, 'a\nd\n'), 'a\nb\nc\nd\n');
});
test('only complete conflicts count', () => {
  const one = '<<<<<<< HEAD\nmine\n||||||| base\nwas\n=======\ntheirs\n>>>>>>> topic';
  assert.equal(conflictsIn(`a\n${one}\nb\n${one}\n`), 2);
  assert.equal(conflictsIn('Title\n=======\n<<<<<<< HEAD\n'), 0);
});
test('every language the app names is coloured by the bundled highlighter', async () => {
  const syntax = vm.createContext({window: {}});
  vm.runInContext(['effect.js','syntax.js'].map(require('../android/web/source.cjs').asset).join('\n')+';globalThis.names=[...new Set(Object.values(LANG_EXT))];globalThis.named=normalizeLanguage', syntax);
  await context.SonicDiffs.prepare();
  const coloured = (code, lang) => context.SonicDiffs.tokens(code, lang).some(line => line.some(token => token.color.includes('--hl-')));
  assert.equal(syntax.named('JS'), 'javascript');assert.equal(syntax.named('Output'), '');
  for (const name of syntax.names) assert(context.SonicDiffs.tokens('x', name), name);
  assert(coloured('const a = "b"; // c', 'javascript'));
  assert(coloured('if true; then echo "x"; fi', 'bash'));
  // Added and removed lines, not only the hunk's header.
  const lines = context.SonicDiffs.tokens('-old\n+new', 'diff').map(line => line.map(token => token.color).join());
  assert.match(lines[0], /--gh-closed/);assert.match(lines[1], /--gh-open/);
});

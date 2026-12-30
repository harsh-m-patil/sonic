'use strict';
// Browser bundle of @pierre/diffs. Its highlighter carries every language in one WebAssembly
// file, so Shiki's grammars and the libraries' themes, 11 MB of them, stay out.
const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');
const target = path.resolve(__dirname, '../../build/web-assets/vendor');
const none = path.join(__dirname, 'diffs-none.mjs');

const shared = {
  absWorkingDir: __dirname,
  alias: Object.fromEntries(['shiki/langs', 'shiki/wasm', 'shiki/engine/oniguruma', '@pierre/theming/themes', '@pierre/highlights/themes/loader'].map(name => [name, none])),
  bundle: true,
  minify: true,
  legalComments: 'none',
  format: 'iife',
  platform: 'browser',
};
// The highlighting worker goes into the bundle as text. diffs-entry.mjs starts it.
const worker = esbuild.buildSync({...shared, entryPoints: [path.join(__dirname, 'node_modules/@pierre/diffs/dist/worker/worker.js')], write: false}).outputFiles[0].text;
esbuild.buildSync({
  ...shared,
  entryPoints: [path.join(__dirname, 'diffs-entry.mjs')],
  outfile: path.join(target, 'diffs.js'),
  define: {SONIC_WORKER: JSON.stringify(worker)},
  globalName: 'SonicDiffs',
  banner: {js: '/*! @pierre/diffs and @pierre/highlights – Apache-2.0, see vendor/diffs.LICENSE and vendor/diffs.NOTICE */'},
});
fs.copyFileSync(path.join(__dirname, 'node_modules/@pierre/highlights/LICENSE.md'), path.join(target, 'diffs.LICENSE'));
fs.copyFileSync(path.join(__dirname, 'node_modules/@pierre/highlights/NOTICE.md'), path.join(target, 'diffs.NOTICE'));

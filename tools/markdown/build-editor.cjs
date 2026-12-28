'use strict';
// Browser bundle of the code editor: CodeMirror with its languages, search and diff view.
const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');
const target = path.resolve(__dirname, '../../build/web-assets/vendor');

esbuild.buildSync({
  absWorkingDir: __dirname,
  entryPoints: [path.join(__dirname, 'editor-entry.mjs')],
  outfile: path.join(target, 'editor.js'),
  bundle: true,
  minify: true,
  legalComments: 'none',
  format: 'iife',
  globalName: 'SonicEditor',
  platform: 'browser',
  banner: {js: '/*! CodeMirror – MIT, see vendor/codemirror.LICENSE */'},
});
fs.copyFileSync(path.join(__dirname, 'node_modules/@codemirror/state/LICENSE'), path.join(target, 'codemirror.LICENSE'));

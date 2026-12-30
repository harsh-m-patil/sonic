'use strict';
// Browser bundle of @pierre/words.
const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');
const target = path.resolve(__dirname, '../../build/web-assets/vendor');

esbuild.buildSync({
  absWorkingDir: __dirname,
  entryPoints: [path.join(__dirname, 'words-entry.mjs')],
  outfile: path.join(target, 'words.js'),
  bundle: true,
  minify: true,
  legalComments: 'none',
  format: 'iife',
  globalName: 'SonicWords',
  platform: 'browser',
  banner: {js: '/*! @pierre/words – Apache-2.0, see vendor/words.LICENSE and vendor/words.NOTICE */'},
});
fs.copyFileSync(path.join(__dirname, 'node_modules/@pierre/words/LICENSE.md'), path.join(target, 'words.LICENSE'));
fs.copyFileSync(path.join(__dirname, 'node_modules/@pierre/words/NOTICE.md'), path.join(target, 'words.NOTICE'));

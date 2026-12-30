'use strict';
// Browser bundle of @pierre/trees, with the Preact it draws with.
const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');
const target = path.resolve(__dirname, '../../build/web-assets/vendor');

esbuild.buildSync({
  absWorkingDir: __dirname,
  entryPoints: [path.join(__dirname, 'trees-entry.mjs')],
  outfile: path.join(target, 'trees.js'),
  bundle: true,
  minify: true,
  legalComments: 'none',
  format: 'iife',
  globalName: 'SonicTrees',
  platform: 'browser',
  define: {'process.env.NODE_ENV': '"production"'},
  banner: {js: '/*! @pierre/trees – Apache-2.0, see vendor/trees.LICENSE; Preact – MIT, see vendor/preact.LICENSE */'},
});
fs.copyFileSync(path.join(__dirname, 'node_modules/@pierre/trees/LICENSE.md'), path.join(target, 'trees.LICENSE'));
fs.copyFileSync(path.join(__dirname, 'node_modules/preact/LICENSE'), path.join(target, 'preact.LICENSE'));

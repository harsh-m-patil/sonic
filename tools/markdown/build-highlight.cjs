'use strict';
// Browser bundle of highlight.js common languages for Sonic's offline WebView.
const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');

const root = __dirname;
const out = path.resolve(root, '../../build/web-assets/vendor/highlight.js');

esbuild.buildSync({
  absWorkingDir: root,
  entryPoints: [path.join(root, 'highlight-entry.cjs')],
  outfile: out,
  bundle: true,
  format: 'iife',
  globalName: 'hljs',
  platform: 'browser',
  banner: {js: '/*! highlight.js – BSD-3-Clause, see vendor/highlight.LICENSE */'},
});

const license = path.join(root, 'node_modules/highlight.js/LICENSE');
fs.copyFileSync(license, path.join(path.dirname(out), 'highlight.LICENSE'));
// The runtime's sources are modules, bundled from src/main.ts into one script.
// TypeScript is only stripped of its types, so what runs is what is written.
const fs = require('node:fs');
const path = require('node:path');
const {stripTypeScriptTypes} = require('node:module');

/** One source as a plain script, for tests that load only some of them into one scope. */
function read(name) {
  // Effect is built by build.mjs. fuzzy.js is shared with the page.
  if (name === 'fuzzy.js') return require('../web/source.cjs').asset(name);
  if (!name.endsWith('.ts')) return fs.readFileSync(path.join(__dirname, '../../build/runtime', name), 'utf8');
  return stripTypeScriptTypes(fs.readFileSync(path.join(__dirname, 'src', name), 'utf8'))
    .replace(/^import .*;$/gm, '').replace(/^export \{\};$/gm, '').replace(/^export /gm, '');
}

/** The whole runtime. It has no wrapper, so a test can append code that replaces a function. */
function source() {
  const {outputFiles} = require('esbuild').buildSync({
    absWorkingDir: __dirname, entryPoints: ['src/main.ts'], bundle: true, write: false,
    format: 'esm', platform: 'node', target: 'node22', legalComments: 'none', logLevel: 'warning',
  });
  return ["'use strict';", read('effect.js'), read('fuzzy.js'), outputFiles[0].text].join('\n');
}

module.exports = {read, source};

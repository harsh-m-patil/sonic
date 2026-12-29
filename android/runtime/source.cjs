// The runtime is one script: the files in files.txt, in order, sharing one scope.
// TypeScript is only stripped of its types, so what runs is what is written.
const fs = require('node:fs');
const path = require('node:path');
const {stripTypeScriptTypes} = require('node:module');

function read(name) {
  if (name.endsWith('.ts')) return stripTypeScriptTypes(fs.readFileSync(path.join(__dirname, 'src', name), 'utf8'));
  // Effect is built by build.mjs. fuzzy.js is shared with the WebView.
  const dir = name === 'effect.js' ? '../../build/runtime' : '../assets';
  return fs.readFileSync(path.join(__dirname, dir, name), 'utf8');
}
const files = () => fs.readFileSync(path.join(__dirname, 'files.txt'), 'utf8').trim().split('\n');

module.exports = {read, files, source: () => files().map(read).join('\n')};

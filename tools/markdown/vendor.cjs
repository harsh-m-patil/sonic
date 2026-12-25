// Run after: npm ci --prefix tools/markdown --ignore-scripts
const fs = require('node:fs');
const path = require('node:path');
const target = path.resolve(__dirname, '../../android/assets/vendor');
fs.mkdirSync(target, {recursive:true});
for (const [source, name] of [
  ['marked/lib/marked.umd.js', 'marked.js'], ['marked/LICENSE', 'marked.LICENSE'],
  ['mermaid/dist/mermaid.min.js', 'mermaid.js'], ['mermaid/LICENSE', 'mermaid.LICENSE']
]) fs.copyFileSync(path.join(__dirname, 'node_modules', source), path.join(target, name));
require('./build-highlight.cjs');

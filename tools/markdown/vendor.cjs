// Writes the WebView libraries into build/web-assets (git-ignored), which build.sh adds to the APK.
// Run after: bun install --cwd tools/markdown --frozen-lockfile --ignore-scripts
const fs = require('node:fs');
const path = require('node:path');
const target = path.resolve(__dirname, '../../build/web-assets/vendor');
fs.rmSync(target, {recursive:true, force:true});
fs.mkdirSync(target, {recursive:true});
for (const [source, name] of [
  ['marked/lib/marked.umd.js', 'marked.js'], ['marked/LICENSE', 'marked.LICENSE'],
  ['mermaid/dist/mermaid.min.js', 'mermaid.js'], ['mermaid/LICENSE', 'mermaid.LICENSE'],
  ['ghostty-web/dist/ghostty-web.umd.cjs', 'ghostty.js'], ['ghostty-web/LICENSE', 'ghostty-web.LICENSE'], ['ghostty-web/LICENSE-Ghostty', 'ghostty.LICENSE']
]) fs.copyFileSync(path.join(__dirname, 'node_modules', source), path.join(target, name));
require('./build-highlight.cjs');
require('./build-editor.cjs');
require('./build-diffs.cjs');

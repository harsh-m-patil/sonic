# Web libraries

| File | Library | License |
| --- | --- | --- |
| `words.js` | @pierre/words 0.3.0, with its Markdown parser as WebAssembly, from `words-entry.mjs` | Apache-2.0 |
| `mermaid.js` | Mermaid 13.0.0 | MIT, third-party notices in its header |
| `diffs.js` | @pierre/diffs 1.7.3 for code coloring, the file viewer, diffs, conflicts and the editor, with the @pierre/highlights highlighter as WebAssembly, from `diffs-entry.mjs` | Apache-2.0 |
| `trees.js` | @pierre/trees 1.5.0, with Preact, for the Files and Git changes trees, from `trees-entry.mjs` | Apache-2.0, MIT |
| `ghostty.js` | ghostty-web 0.4.0-next.66, with libghostty-vt as WebAssembly | MIT |

`build.sh` generates them into `build/web-assets/vendor/`. To generate them alone:

```sh
bun install --cwd tools/markdown --frozen-lockfile --ignore-scripts
node tools/markdown/vendor.cjs
```

Words' HTML goes into the main WebView as it is, raw HTML included; the page's security policy blocks scripts and event handlers. @pierre/diffs loads when code is first shown, and the terminal's library when it first opens. File text is shown as text, never as HTML. `ghostty.js` is a prerelease because 0.4.0 ignores Android keyboards. Mermaid runs in a separate WebView with no app interface, network or file access.

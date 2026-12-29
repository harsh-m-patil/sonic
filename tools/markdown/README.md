# Web libraries

| File | Library | License |
| --- | --- | --- |
| `marked.js` | Marked 18.4.4 | MIT |
| `highlight.js` | Highlight.js 11.10.0, common languages | BSD-3-Clause |
| `mermaid.js` | Mermaid 13.0.0 | MIT, third-party notices in its header |
| `editor.js` | CodeMirror 6 with its languages, search and diff view, from `editor-entry.mjs` | MIT |
| `diffs.js` | @pierre/diffs 1.7.3 with the @pierre/highlights highlighter as WebAssembly, from `diffs-entry.mjs` | Apache-2.0 |
| `ghostty.js` | ghostty-web 0.4.0-next.66, with libghostty-vt as WebAssembly | MIT |

`build.sh` generates them into `build/web-assets/vendor/`. To generate them alone:

```sh
bun install --cwd tools/markdown --frozen-lockfile --ignore-scripts
node tools/markdown/vendor.cjs
```

Only Marked's lexer runs in the main WebView, which builds DOM nodes rather than HTML. The code editor, the diff views and the terminal load their libraries when they first open. CodeMirror and @pierre/diffs show file text as text, never as HTML. `ghostty.js` is a prerelease because 0.4.0 ignores Android keyboards. Mermaid runs in a separate WebView with no app interface, network or file access.

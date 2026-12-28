# Web libraries

| File | Library | License |
| --- | --- | --- |
| `marked.js` | Marked 18.4.4 | MIT |
| `highlight.js` | Highlight.js 11.10.0, common languages | BSD-3-Clause |
| `mermaid.js` | Mermaid 13.0.0 | MIT, third-party notices in its header |
| `ghostty.js` | ghostty-web 0.4.0-next.66, with libghostty-vt as WebAssembly | MIT |

`build.sh` generates them into `build/web-assets/vendor/`. To generate them alone:

```sh
npm ci --prefix tools/markdown --ignore-scripts
node tools/markdown/vendor.cjs
```

Only Marked's lexer runs in the main WebView, which builds DOM nodes rather than HTML. The terminal loads `ghostty.js` when it first opens. It is a prerelease because 0.4.0 ignores Android keyboards. Mermaid runs in a separate WebView with no app interface, network or file access.

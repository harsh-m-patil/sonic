# Web libraries

| File | Library | License |
| --- | --- | --- |
| `marked.js` | Marked 18.4.4 | MIT |
| `highlight.js` | Highlight.js 11.10.0, common languages | BSD-3-Clause |
| `mermaid.js` | Mermaid 13.0.0 | MIT, third-party notices in its header |

`build.sh` generates them into `build/web-assets/vendor/`. To generate them alone:

```sh
npm ci --prefix tools/markdown --ignore-scripts
node tools/markdown/vendor.cjs
```

Only Marked's lexer runs in the main WebView, which builds DOM nodes rather than HTML. Mermaid runs in a separate WebView with no app interface, network or file access.

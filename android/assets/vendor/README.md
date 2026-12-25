# Offline Markdown dependencies

- `marked.js`: Marked 18.4.4, MIT, from `marked/lib/marked.umd.js`.
- `highlight.js`: Highlight.js 11.10.0, BSD-3-Clause, bundled with the common language set via `tools/markdown/build-highlight.cjs`.
- `mermaid.js`: Mermaid 13.0.0, MIT, from `mermaid/dist/mermaid.min.js`.
  This standalone bundle includes its third-party license notices in its header.

Versions and npm integrity hashes are pinned in `tools/markdown/package-lock.json`.
To refresh these files from the repository root:

```
npm ci --prefix tools/markdown --ignore-scripts
node tools/markdown/vendor.cjs
```

Normal APK builds require no npm install or network. Only Marked's lexer runs in
Sonic's privileged WebView. Markdown is converted into DOM nodes, not HTML.
Mermaid runs on demand in a separate native WebView with no Android JavaScript
interface, no network or file access, and a restrictive asset allowlist/CSP.

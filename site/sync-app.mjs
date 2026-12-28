// Copies the Android app's styles, icons and reasoning slider so the site matches the app.
// Run `npm run sync-app` after the app's UI changes.
import { readFileSync, writeFileSync } from 'node:fs'
const assets = new URL('../android/assets/', import.meta.url)
const out = new URL('./app/', import.meta.url)
const read = name => readFileSync(new URL(name, assets), 'utf8').replace(/\r\n/g, '\n')
const write = (name, text) => writeFileSync(new URL(name, out), text)
const themes = read('code-themes.css')
  .replace(/:root\[data-theme=light\][^{}]*\{[^}]*\}\s*/g, '') // The previews are always dark.
  .replace(/:root(?=\[)/g, '') // A preview sets these on its own wrapper.
const css = (read('style.css') + read('terminal.css') + read('editor.css') + themes)
  .replace(/@font-face\s*\{[^}]*\}\s*/g, '') // The site already loads the same fonts.
  .replace(/^@media \((?:max|min)-(?:width|height)[^{]*\{\n[\s\S]*?^\}\n/gm, '') // These measure the browser, not the preview.
  .replace(/:root\[data-theme=light\]\s*\{[^}]*\}\s*/, '')
  .replace(/:root(?=\s*\{)/g, ':host')
write('style.css', css)
write('icons.svg', read('index.html').match(/<svg class="defs"[\s\S]*?<\/defs><\/svg>/)[0])
// The app loads plain scripts that share globals, so give this one the two it needs.
write('effort.js', `const el = (tag, name = '', text = '') => Object.assign(document.createElement(tag), { className: name, textContent: text })
const effortLabel = level => level === 'xhigh' ? 'Extra high' : level[0].toUpperCase() + level.slice(1)
${read('effort.js').replace("'use strict';\n", '')}
export { effortControl }
`)

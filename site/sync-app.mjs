// Copies the Android app's stylesheet and icons so the site's previews match the app.
// Run `npm run sync-app` after the app's UI changes.
import { readFileSync, writeFileSync } from 'node:fs'
const assets = new URL('../android/assets/', import.meta.url)
const out = new URL('./app/', import.meta.url)
const css = readFileSync(new URL('style.css', assets), 'utf8').replace(/\r\n/g, '\n')
  .replace(/@font-face\s*\{[^}]*\}\s*/g, '') // The site already loads the same fonts.
  .replace(/^@media \((?:max|min)-(?:width|height)[^{]*\{\n[\s\S]*?^\}\n/gm, '') // These measure the browser, not the preview.
  .replace(/:root\[data-theme=light\]\s*\{[^}]*\}\s*/, '')
  .replace(/:root(?=\s*\{)/g, ':host')
const icons = readFileSync(new URL('index.html', assets), 'utf8').match(/<svg class="defs"[\s\S]*?<\/defs><\/svg>/)[0]
writeFileSync(new URL('style.css', out), css)
writeFileSync(new URL('icons.svg', out), icons)

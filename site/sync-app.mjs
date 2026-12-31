// Copies the Android app's styles, icons and some of its code so the site matches the app.
// Run `npm run sync-app` after the app's UI changes.
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const assets = new URL('../android/assets/', import.meta.url)
const out = new URL('./app/', import.meta.url)
// Scripts are written in android/web, and copied here without their types.
const { asset } = createRequire(import.meta.url)('../android/web/source.cjs')
const read = name => (name.endsWith('.js') ? asset(name) : readFileSync(new URL(name, assets), 'utf8')).replace(/\r\n/g, '\n')
const write = (name, text) => writeFileSync(new URL(name, out), text)
const css = (read('style.css') + read('terminal.css') + read('editor.css'))
  .replace(/@font-face\s*\{[^}]*\}\s*/g, '') // The site already loads the same fonts.
  .replace(/^@media \((?:max|min)-(?:width|height)[^{]*\{\n[\s\S]*?^\}\n/gm, '') // These measure the browser, not the preview.
  .replace(/:root\[data-theme=light\]\s*\{[^}]*\}\s*/, '')
  .replace(/:root(?=\s*\{)/g, ':host')
write('style.css', css)
write('icons.svg', read('index.html').match(/<svg class="defs"[\s\S]*?<\/defs><\/svg>/)[0]
  .replace(/<symbol id="provider-[\s\S]*?<\/symbol>\s*/g, '')) // The previews show no model providers, and these logos are large.
// The app loads plain scripts that share globals, so give this one the two it needs.
write('effort.js', `const el = (tag, name = '', text = '') => Object.assign(document.createElement(tag), { className: name, textContent: text })
const effortLabel = level => level === 'xhigh' ? 'Extra high' : level[0].toUpperCase() + level.slice(1)
${read('effort.js').replace("'use strict';\n", '')}
export { effortControl }
`)

// The part of a file from one piece of text up to another.
function slice(name, from, to) {
  const text = read(name), start = text.indexOf(from), end = text.indexOf(to, start)
  if (start < 0 || end < 0) throw new Error(`${name} changed: can’t find “${start < 0 ? from : to}”`)
  return text.slice(start, end)
}
write('schedule.js', `${slice('routines.js', 'const WEEKDAY_NAMES=', 'let routineModels')}${slice('routines.js', 'const clockTime=', 'const scheduleLabel=')}
${slice('routines.js', '// A schedule typed', '// What a thread contributes')}
export { ROUTINE_STARTERS, findSchedule, readSchedule, routineName, runDay, scheduleText, untilRun, withoutSchedule, writeSchedule }
`)
write('drag.js', `${slice('inbox.js', '// Follows the finger sideways', '// Drag an Inbox thread')}export { dragSideways }
`)

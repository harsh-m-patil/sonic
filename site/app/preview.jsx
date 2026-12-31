import React, { useLayoutEffect, useRef, useState } from 'react'
import css from './style.css?raw'
import icons from './icons.svg?raw'
import { bar, dictation, editor, noteCard, pull, spoken, teamMessages, teamThread } from './screens.js'

// The app's stylesheet uses broad selectors, so each preview renders in its own shadow root.
const sheet = new CSSStyleSheet()
sheet.replaceSync(`${css}
:host { display: block; position: relative; overflow: hidden }
[data-theme] { height: 100% }
section { height: 100%; overflow: hidden }
#chat { padding-top: 8px }
#chat #approval { height: auto; flex: none }
main { overflow: hidden }
textarea { overflow: hidden }
#messages .threads .row { width: 100%; pointer-events: none }
#repo { height: auto; overflow: visible }
#repo .gh-body { padding: 0 }
#repo .gh-tabs { margin-inline: 0; padding-inline: 0 }
#editorBody { position: relative; overflow: auto; scrollbar-width: none }
.code-rows { width: max-content; min-width: 100%; padding: 8px 0 24px; font: .8125rem/1.6 var(--mono) }
.code-row { display: flex; padding-right: 16px; white-space: pre }
.code-row[data-line] { cursor: pointer }
.code-row code { font: inherit }
.line-number { flex: none; justify-content: flex-end; width: 40px; min-height: 0; margin-right: 10px; padding: 0 6px 0 0; border-radius: 0; color: var(--soft); font: inherit }
.cm-changedLine .line-number { box-shadow: inset -2px 0 var(--done) }
.cm-deletedChunk .line-number { box-shadow: inset -2px 0 var(--failed) }
.cm-noted { box-shadow: inset 2px 0 var(--attention) }
.cm-changedLine { background: #6fcf9717 }
.cm-deletedChunk { background: #f58a8317 }
.cm-picked { background: var(--tint) }
.cm-collapsedLines { padding: 8px 12px; background: var(--panel); color: var(--dim); font: .8125rem/1.4 Geist, system-ui, sans-serif }
#editor .cm-note-box { padding: 4px 0 8px 50px }
#editor .cm-note { position: sticky; padding: 8px 12px; border-radius: 4px 12px 12px; background: var(--bg-elevated); box-shadow: inset 0 0 0 1px var(--line); font: .875rem/1.45 Geist, system-ui, sans-serif; white-space: normal }
#editor .cm-note { left: 50px; width: max-content; max-width: 240px }
.composer-fit { container-type: inline-size }
@container (max-width: 360px) { #access { display: none } } /* Narrow phones leave this button out too. */
/* On phones the screen is short, so it keeps to what matters. */
@container scene (max-height: 420px) {
  .gh-head, .gh-timeline { display: none }
}
#editorPlace { white-space: nowrap }
@media (max-width: 400px) { #editorTools .icon-btn:nth-last-of-type(2) { display: none } }
@media (prefers-reduced-motion: no-preference) {
  #messages .fresh { animation: arrive 260ms cubic-bezier(.23, 1, .32, 1) both }
}
@keyframes arrive { from { opacity: 0; transform: translateY(6px) } }
`)

export function AppView({ html, onReady, ...props }) {
  const host = useRef(null)
  useLayoutEffect(() => {
    const root = host.current.shadowRoot || host.current.attachShadow({ mode: 'open' })
    root.adoptedStyleSheets = [sheet]
    root.innerHTML = `${icons}<div data-theme="dark">${html}</div>`
    return onReady?.(root)
  }, [html])
  return <div ref={host} {...props} />
}

export const Icons = () => <div className="icons" dangerouslySetInnerHTML={{ __html: icons }} />
export const Icon = ({ name }) => <svg aria-hidden="true"><use href={`#${name}`} /></svg>

// A changed file. Tap a line to comment on it, or a line number to select more.
export function EditorScreen() {
  return <div className="fill" role="group" aria-label="Working example of commenting on code"><AppView html={editor} onReady={root => {
    const $ = id => root.getElementById(id), body = $('editorBody'), rows = [...root.querySelectorAll('[data-line]')]
    let from = 0, to = 0, count = 1
    const inside = row => row.dataset.line >= from && row.dataset.line <= to
    const pick = (a, b) => {
      from = a; to = b
      rows.forEach(row => row.classList.toggle('cm-picked', inside(row)))
      $('annotate').hidden = !a
      $('noteLines').textContent = a === b ? `Line ${a}` : `Lines ${a}–${b}`
      const last = rows.findLast(inside)
      if (last) body.scrollTop = Math.max(body.scrollTop, last.offsetTop + last.offsetHeight + 24 - body.clientHeight)
    }
    const close = () => { $('noteText').value = ''; pick(0, 0) }
    body.onclick = ({ target }) => {
      const line = Number(target.closest('[data-line]')?.dataset.line)
      if (!line) return
      if (from === line && to === line) pick(0, 0)
      else if (from && target.closest('.line-number')) pick(Math.min(from, line), Math.max(to, line))
      else pick(line, line)
    }
    $('noteClose').onclick = close
    $('noteAdd').onclick = () => {
      const text = $('noteText').value.trim(), picked = rows.filter(inside)
      if (!text) return $('noteText').focus()
      picked.forEach(row => row.classList.add('cm-noted'))
      picked.at(-1).insertAdjacentHTML('afterend', noteCard(text))
      $('editorComments').querySelector('span').textContent = ++count
      close()
    }
  }} /></div>
}

// The hero's phone. hero.jsx runs the story, and this shows where it is.
export function TeamScreen({ states, phase, answer }) {
  const root = useRef(null), drawn = useRef('')
  useLayoutEffect(() => {
    const $ = id => root.current.getElementById(id), asking = phase === 'ask', active = ['work', 'ask', 'sending'].includes(phase)
    const html = teamMessages(states, phase)
    if (html !== drawn.current) $('messages').innerHTML = drawn.current = html
    $('status').textContent = asking ? 'Review' : active ? 'Running' : 'Done'
    $('activity').hidden = !active
    $('activityLabel').textContent = asking ? 'Waiting for approval' : phase === 'sending' ? 'Opening a pull request' : 'Working'
    $('approval').hidden = !asking
    $('send').hidden = !active
    $('dictate').hidden = active
    $('transcript').scrollTop = 1e4
  }, [states, phase])
  const click = event => {
    const value = event.nativeEvent.composedPath().find(node => node.dataset?.value)?.dataset.value
    if (value) answer(value === 'deny' ? 'deny' : 'once')
  }
  return <div className="screen" role="group" aria-label="Working example of a thread with subagents"><AppView html={teamThread} onReady={r => { root.current = r; drawn.current = '' }} onClick={click} /></div>
}

// Plays a dictated message each time it scrolls into view.
export const Dictation = () => <AppView html={dictation} aria-hidden="true" inert onReady={root => {
  const $ = id => root.getElementById(id), bars = [...root.querySelectorAll('.dictation-wave i')], time = root.querySelector('.dictation-time'), words = spoken.split(' ')
  const show = (count, tail) => { $('heard').textContent = words.slice(0, count).join(' '); $('tail').textContent = tail ? ` ${tail}` : '' }
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  const level = (i, tick) => .12 + .85 * Math.abs(Math.sin((i + tick) * 1.3) * Math.sin((i + tick) * .37))
  if (still) { show(words.length); bars.forEach((bar, i) => { bar.style.transform = `scaleY(${level(i, 0)})` }); return }
  let tick = 0, timer = 0
  // Ten steps a second: a word about every third, then a rest before it starts over.
  const step = () => {
    const said = Math.floor(tick / 3.4), talking = said <= words.length
    if (talking) show(Math.max(0, said - 1), words[said - 1] || 'Listening…')
    else show(words.length)
    bars.forEach((bar, i) => { bar.style.transform = `scaleY(${talking || i < bars.length - (tick - words.length * 3.4) ? level(i, tick) : .08})` })
    time.textContent = `0:${String(Math.floor(tick / 10)).padStart(2, '0')}`
    tick = tick > words.length * 3.4 + 35 ? 0 : tick + 1
  }
  const watch = new IntersectionObserver(([entry]) => { clearInterval(timer); if (entry.isIntersecting) timer = setInterval(step, 100) })
  step(); watch.observe(root.host)
  return () => { clearInterval(timer); watch.disconnect() }
}} />

// One pull request. Its tabs work, and so does merging.
export function Pull() {
  const [view, setView] = useState('Conversation'), [merged, setMerged] = useState(false), focus = useRef('')
  return <>
    <AppView html={pull(view, merged)} onReady={root => {
      root.querySelectorAll('[data-tab]').forEach(tab => {
        tab.onclick = () => { focus.current = tab.dataset.tab; setView(tab.dataset.tab) }
        if (tab.dataset.tab === focus.current) { focus.current = ''; tab.focus({ preventScroll: true }) }
      })
      const merge = root.getElementById('merge')
      if (merge) merge.onclick = () => { focus.current = 'Conversation'; merge.disabled = true; merge.textContent = 'Merging…'; setTimeout(() => setMerged(true), 900) }
    }} />
    {merged && <button className="replay below" onClick={() => setMerged(false)}>Reopen</button>}
  </>
}

export const Bar = ({ title, note }) => <AppView html={bar(title, note)} aria-hidden="true" inert />

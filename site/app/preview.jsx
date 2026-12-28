import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import css from './style.css?raw'
import icons from './icons.svg?raw'
import { effortControl } from './effort.js'
import { approvals, familyNote, familyRow, inbox, lineage, messages, runs, terminal, thread, usage } from './screens.js'

// The app's stylesheet uses broad selectors, so each preview renders in its own shadow root.
const sheet = new CSSStyleSheet()
sheet.replaceSync(`${css}
:host { display: block; position: relative; overflow: hidden }
[data-theme] { height: 100% }
section { height: 100%; overflow: hidden }
#chat, #projects { padding-top: 8px }
#projects > footer { flex: none }
#chat #approval { height: auto; flex: none }
main { overflow: hidden }
textarea { overflow: hidden }
#lineage { max-width: 100% !important }
#suggest { max-height: none !important; overflow: hidden }
.inbox-strip, .threads .row { border-radius: 14px }
.usage-card { height: auto; margin-top: 0 }
.usage-body .settings-group { margin-top: 16px }
.usage-body .row { display: flex; align-items: center }
.composer-fit { container-type: inline-size }
@container (max-width: 360px) { #access { display: none } } /* Narrow phones leave this button out too. */
.access-list .row { padding-inline: 14px; border-radius: 14px }
.access-list .row:not(.selected) > svg:last-child { visibility: hidden }
#shellScreen pre { margin: 0; padding: 0; background: none; font: .75rem/1.4 var(--mono); white-space: pre-wrap; word-break: break-all }
#shellScreen :is(b, u) { color: var(--done); text-decoration: none }
#shellScreen i { width: auto; height: auto; color: var(--attention); font-style: normal; background: none }
#shellScreen s { background: var(--accent); text-decoration: none }
@media (prefers-reduced-motion: no-preference) {
  #messages .fresh { animation: arrive 260ms cubic-bezier(.23, 1, .32, 1) both }
  .threads .fresh { animation: changed 1.4s ease-out }
}
@keyframes arrive { from { opacity: 0; transform: translateY(6px) } }
@keyframes changed { from { background: #ffffff1f } }`)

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

const status = { ask: 'Review', running: 'Running' }

// The same thread, as the Inbox shows it.
export function InboxScreen({ state }) {
  const first = useRef(state)
  if (state !== first.current) first.current = null
  return <AppView className="screen" html={inbox(status[state] || 'Finished', first.current === null)} aria-hidden="true" inert />
}

// A thread waiting on a command.
export function ThreadScreen({ state, setState }) {
  const root = useRef(null), again = useRef(null), timer = useRef(0)

  useLayoutEffect(() => {
    const $ = id => root.current.getElementById(id)
    const active = state in status
    $('messages').innerHTML = messages(state)
    $('status').textContent = status[state] || 'Done'
    $('activity').hidden = !active
    $('activityLabel').textContent = state === 'ask' ? 'Waiting for approval' : 'Running the navbar tests'
    $('approval').hidden = state !== 'ask'
    $('send').hidden = !active
    $('dictate').hidden = active
    $('transcript').scrollTop = 1e4
  }, [state])
  useEffect(() => () => clearTimeout(timer.current), [])

  const click = event => {
    const value = event.nativeEvent.composedPath().find(node => node.dataset?.value)?.dataset.value
    if (!value) return
    again.current.focus({ preventScroll: true })
    if (value === 'deny') return setState(value)
    setState('running')
    timer.current = setTimeout(() => { setState(value) }, 1100)
  }
  const waiting = state in status
  return <>
    <div className="screen" role="group" aria-label="Working example of a Sonic thread"><AppView html={thread} onReady={r => { root.current = r }} onClick={click} /></div>
    <button ref={again} className="again" aria-disabled={waiting} data-state={state} onClick={() => !waiting && setState('ask')}>{state === 'ask' ? <><b>Approve.</b> Try it: answer the request.</> : state === 'running' ? <><b>Approve.</b> Running…</> : <><b>Approve.</b> <u>Ask me again</u></>}</button>
  </>
}

// Pick a mode, as in a thread's Approvals sheet.
export function Approvals() {
  return <AppView html={approvals} onReady={root => {
    const rows = [...root.querySelectorAll('[data-value]')]
    const pick = id => rows.forEach(row => {
      row.classList.toggle('selected', row.dataset.value === id)
      row.setAttribute('aria-pressed', row.dataset.value === id)
    })
    rows.forEach(row => { row.onclick = () => pick(row.dataset.value) })
    pick('edits') // The app's default.
  }} />
}

export const Terminal = () => <AppView className="shell" html={terminal} aria-hidden="true" inert />
export const Usage = () => <AppView html={usage} aria-hidden="true" inert />

const levels = ['low', 'medium', 'high', 'xhigh', 'max']
export function Reasoning() {
  return <AppView className="reasoning" html="<div id='slot'></div>" onReady={root => {
    let level = 'medium', seen = false
    const visible = () => seen
    const mount = () => root.getElementById('slot').replaceChildren(effortControl({ levels, get: () => level, change: l => { level = l }, commit() {}, visible }))
    // The slider stops drawing for good when it's hidden, so start a new one each time it scrolls in.
    const watch = new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; if (seen) mount() })
    mount()
    watch.observe(root.host)
    return () => watch.disconnect()
  }} />
}

// Plays one delegation when it scrolls into view. Only rows that change are redrawn, so the others keep spinning.
export function Delegation() {
  const [step, setStep] = useState(0), [playing, setPlaying] = useState(false)
  const root = useRef(null), drawn = useRef([])
  useLayoutEffect(() => {
    const list = root.current.querySelector('.threads'), now = runs[step]
    now.forEach((state, i) => {
      if (drawn.current[i] === state) return
      const box = document.createElement('div')
      box.innerHTML = familyRow(i, state)
      if (list.children[i]) list.children[i].replaceWith(box.firstChild)
      else list.append(box.firstChild)
    })
    drawn.current = now
    root.current.querySelector('#lineage span').textContent = familyNote(now)
  }, [step])
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setStep(2)
    const watch = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) { setPlaying(true); watch.disconnect() } }, { threshold: .6 })
    watch.observe(root.current.host)
    return () => watch.disconnect()
  }, [])
  useEffect(() => {
    if (!playing) return
    const timer = setTimeout(() => step < runs.length - 1 ? setStep(step + 1) : setPlaying(false), 1500)
    return () => clearTimeout(timer)
  }, [playing, step])
  return <>
    <AppView className="lineage" html={lineage} onReady={r => { root.current = r }} aria-hidden="true" inert />
    <button className="replay" data-hidden={playing || step === 0 || undefined} onClick={() => { setStep(0); setPlaying(true) }}>Replay</button>
  </>
}

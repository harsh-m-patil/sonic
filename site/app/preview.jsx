import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import css from './style.css?raw'
import icons from './icons.svg?raw'
import { inbox, messages, thread } from './screens.js'

// The app's stylesheet uses broad selectors, so each preview renders in its own shadow root.
const sheet = new CSSStyleSheet()
sheet.replaceSync(`${css}
:host { display: block; position: relative; overflow: hidden }
[data-theme] { height: 100% }
section { height: 100%; overflow: hidden }
#chat, #projects { padding-top: 26px }
main { overflow: hidden }
#veil, #shade { position: absolute }
textarea { overflow: hidden }
.inbox-grid button { padding: 11px; font-size: .9375rem }
.inbox-grid small { font-size: .75rem }`)

export function AppView({ html, onReady, ...props }) {
  const host = useRef(null)
  useLayoutEffect(() => {
    const root = host.current.shadowRoot || host.current.attachShadow({ mode: 'open' })
    root.adoptedStyleSheets = [sheet]
    root.innerHTML = `${icons}<div data-theme="dark">${html}</div>`
    onReady?.(root)
  }, [html])
  return <div ref={host} {...props} />
}

export function InboxPhone() {
  return <div className="phone behind" aria-hidden="true" inert><AppView html={inbox} /></div>
}

const statuses = { ask: 'Review', closed: 'Review', running: 'Running' }

export function ThreadPhone() {
  const [state, setState] = useState('ask')
  const root = useRef(null)
  const again = useRef(null)
  const timer = useRef(0)

  useLayoutEffect(() => {
    const $ = id => root.current.getElementById(id)
    const asking = state === 'ask', active = state in statuses
    $('messages').innerHTML = messages(state)
    $('status').textContent = statuses[state] || 'Done'
    $('activity').hidden = !active
    $('activityLabel').textContent = state === 'running' ? 'Running command npm test' : 'Waiting for approval'
    $('review').hidden = state !== 'closed'
    $('send').hidden = !active
    $('dictate').hidden = active
    $('veil').classList.toggle('open', asking)
    $('chat').inert = asking
  }, [state])
  useEffect(() => () => clearTimeout(timer.current), [])

  const click = event => {
    const button = event.nativeEvent.composedPath().find(node => node.tagName === 'BUTTON')
    if (!button) return
    if (button.id === 'close') setState('closed')
    if (button.id === 'review') setState('ask')
    const { value } = button.dataset
    if (!value) return
    again.current.focus({ preventScroll: true })
    if (value === 'deny') return setState(value)
    setState('running')
    timer.current = setTimeout(() => setState(value), 1100)
  }
  const waiting = state === 'ask' || state === 'closed'
  return <div className="demo">
    <div className="phone" role="group" aria-label="Working example of a Sonic thread"><AppView html={thread} onReady={r => { root.current = r }} onClick={click} /></div>
    <button ref={again} className="again" aria-disabled={waiting} onClick={() => { clearTimeout(timer.current); setState('ask') }}>{waiting ? 'Answer the request to try it' : 'Ask me again'}</button>
  </div>
}

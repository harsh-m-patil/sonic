import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import css from './style.css?raw'
import icons from './icons.svg?raw'
import { effortControl } from './effort.js'
import { dragSideways } from './drag.js'
import { ROUTINE_STARTERS, findSchedule, readSchedule, routineName, runDay, scheduleText, untilRun, withoutSchedule, writeSchedule } from './schedule.js'
import { answered, approvals, editor, familyNote, familyRow, familyTone, followUp, inbox, lineage, messages, noteCard, requests, routine, runs, starter, suggestion, terminal, thread, usage } from './screens.js'
import { upcoming } from './upcoming.js'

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
#family { height: auto }
#familyCard { position: static; width: auto; max-height: none; margin: 4px 8px 0 }
#suggest { max-height: none !important; overflow: hidden }
.inbox-strip, .threads .row { border-radius: 14px }
.usage-card { height: auto; margin-top: 0 }
.usage-views { display: grid }
.usage-views > * { grid-area: 1 / 1 } /* The tallest view sets the height, so switching moves nothing. */
.usage-views > :not(.selected) { visibility: hidden }
#editorBody { position: relative; overflow: auto; scrollbar-width: none }
.code-rows { width: max-content; min-width: 100%; padding: 8px 0 24px; font: .8125rem/1.6 var(--mono) }
.code-row { display: flex; padding-right: 16px; white-space: pre }
.code-row[data-line] { cursor: pointer }
.code-row code { font: inherit }
.line-number { flex: none; justify-content: flex-end; width: 40px; min-height: 0; margin-right: 10px; padding: 0 6px 0 0; border-radius: 0; color: var(--soft); font: inherit }
.cm-changedLine .line-number { box-shadow: inset -2px 0 var(--done) }
.cm-deletedChunk .line-number { box-shadow: inset -2px 0 var(--failed) }
#editor .cm-note-box { padding-left: 50px }
#editor .cm-note { left: 50px; width: max-content; max-width: 240px }
.usage-body .settings-group { margin-top: 16px }
.usage-body .row { display: flex; align-items: center }
.composer-fit { container-type: inline-size }
@container (max-width: 360px) { #access { display: none } } /* Narrow phones leave this button out too. */
.access-list .row { padding-inline: 14px; border-radius: 14px }
.access-list .row:not(.selected) > svg:last-child { visibility: hidden }
#requests { min-height: 178px }
#requests:focus-visible { outline: 2px solid var(--accent); outline-offset: 6px; border-radius: 18px }
.request { user-select: none; -webkit-user-select: none; cursor: grab }
.answered { display: grid; place-content: center; justify-items: center; gap: 8px }
.answered p { margin: 0; color: var(--soft) }
.suggestion-demo { display: grid; gap: 12px }
.suggestion-demo #composer { --editor: 48px }
.suggestion-demo #composer[data-mode=compact] { --editor: 0px }
.routine-demo { display: flex; flex-direction: column; height: 432px }
.routine-stage { overflow: hidden }
.routine-name { display: block }
.routine-field textarea { width: 100%; margin: 0; overflow: auto; background: none }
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

// A changed file. Tap a line to comment on it, or a line number to select more.
export function EditorScreen() {
  return <div className="screen" role="group" aria-label="Working example of commenting on code"><AppView html={editor} onReady={root => {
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

// Makes a group of [data-value] buttons work as one choice.
function choose(root, first, change) {
  const options = [...root.querySelectorAll('[data-value]')]
  const pick = id => {
    options.forEach(option => {
      option.classList.toggle('selected', option.dataset.value === id)
      option.setAttribute('aria-pressed', option.dataset.value === id)
    })
    change?.(id)
  }
  options.forEach(option => { option.onclick = () => pick(option.dataset.value) })
  pick(first)
}

// Pick a mode, as in a thread's Approvals sheet. It starts on the app's default.
export const Approvals = () => <AppView html={approvals} onReady={root => choose(root, 'edits')} />

export const Terminal = () => <AppView className="shell" html={terminal} aria-hidden="true" inert />
export const Usage = () => <AppView html={usage} onReady={root => choose(root, 'Limits', id => {
  root.querySelectorAll('[data-view]').forEach(view => view.classList.toggle('selected', view.dataset.view === id))
})} />

// The composer's suggestion. Tab, the right arrow or its button takes it. Clearing the draft brings it back.
export const Suggestion = () => <AppView html={suggestion} onReady={root => {
  const $ = id => root.getElementById(id), draft = $('draft')
  const draw = () => {
    const offered = !draft.value
    $('composer').dataset.mode = offered ? 'compact' : 'filled'
    $('composer').classList.toggle('suggested', offered)
    draft.placeholder = followUp
    $('accept').hidden = !offered
    for (const id of ['model', 'access', 'send']) $(id).hidden = offered
  }
  const accept = () => { draft.value = followUp; draw() }
  $('accept').onclick = e => { accept(); if (!e.detail) draft.focus({ preventScroll: true }) } // A tap shouldn’t open the keyboard.
  draft.oninput = draw
  draft.onkeydown = e => {
    if (draft.value || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || !['Tab', 'ArrowRight'].includes(e.key)) return
    e.preventDefault()
    accept()
  }
  draw()
}} />

// Swipe a card to answer it, as in the Inbox. The arrow keys work too.
const answerAt = 110
export const Swipe = () => <AppView className="deck" html={'<div id="requests" tabindex="0" role="group" aria-label="Example approvals. Left arrow denies, right arrow allows once."></div>'} onReady={root => {
  const deck = root.getElementById('requests')
  const next = () => {
    deck.classList.remove('dragging')
    if (deck.querySelector('.request')) return
    deck.innerHTML = answered
    deck.querySelector('button').onclick = () => { deal(); deck.focus({ preventScroll: true }) }
  }
  const answer = (card, side) => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { card.remove(); return next() }
    card.inert = true
    card.style.transform = `translateX(${side * 130}%) rotate(${side * 14}deg)`
    setTimeout(() => { card.remove(); next() }, 200)
  }
  const deal = () => {
    deck.innerHTML = requests
    for (const card of deck.children) dragSideways(card, {
      move: dx => {
        card.style.transform = `translateX(${dx}px) rotate(${dx / 28}deg)`
        card.dataset.side = dx > 0 ? 'right' : dx < 0 ? 'left' : ''
        card.style.setProperty('--pull', Math.min(1, Math.abs(dx) / answerAt))
        deck.classList.toggle('dragging', !!dx)
      },
      drop: dx => {
        if (Math.abs(dx) >= answerAt) return answer(card, Math.sign(dx))
        card.style.transform = ''
        card.style.setProperty('--pull', 0)
      },
      settled: () => deck.classList.remove('dragging'),
    })
  }
  deck.onkeydown = e => {
    const side = { ArrowLeft: -1, ArrowRight: 1 }[e.key], card = deck.querySelector('.request')
    if (!side || !card) return
    e.preventDefault()
    if (!card.inert) { deck.classList.add('dragging'); answer(card, side) }
  }
  deal()
}} />

// The routine editor. It reads the schedule out of the task with the app's own parser.
export const Routine = () => <AppView html={routine} onReady={root => {
  const $ = selector => root.querySelector(selector), text = $('textarea'), stage = $('.routine-stage')
  const plan = readSchedule()
  let shown = ''
  const line = (tag, name, words) => Object.assign(document.createElement(tag), { className: name, textContent: words })
  const draw = () => {
    const found = findSchedule(text.value), task = withoutSchedule(text.value, found), view = text.value.trim() ? 'runs' : 'start'
    if (found) Object.assign(plan, found.set)
    $('.routine-mirror').replaceChildren(...found ? [text.value.slice(0, found.start), line('span', 'pill', found.phrase), text.value.slice(found.end)] : [text.value], '\n')
    $('.routine-when').classList.toggle('found', !!found)
    $('.routine-when span').textContent = scheduleText(plan)
    const inner = line('div', shown && shown !== view ? 'routine-enter' : '', '')
    shown = view
    if (view === 'start') {
      inner.innerHTML = `<h3 class="caption">Start from one of these</h3>${ROUTINE_STARTERS.map(starter).join('')}`
      inner.querySelectorAll('[data-starter]').forEach((button, i) => { button.onclick = e => { text.value = ROUTINE_STARTERS[i]; draw(); if (!e.detail) text.focus({ preventScroll: true }) } })
    } else {
      const times = upcoming(...writeSchedule(plan)), list = line('ol', 'routine-runs', '')
      for (const time of times) {
        const item = line('li', '', '')
        item.append(line('b', '', runDay(time)), line('span', '', untilRun(time)))
        list.append(item)
      }
      inner.append(line('b', 'routine-name', routineName(task) || 'Name'), line('p', 'routine-note', 'Claude Opus 5.6 in portfolio'),
        times.length ? list : line('p', 'routine-hint', 'No upcoming run.'))
    }
    stage.replaceChildren(inner)
  }
  text.value = ROUTINE_STARTERS[0]
  text.oninput = draw
  text.onscroll = () => { $('.routine-mirror').scrollTop = text.scrollTop }
  draw()
}} />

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
    const $ = selector => root.current.querySelector(selector), list = $('.threads'), now = runs[step]
    now.slice(1).forEach((state, i) => {
      if (drawn.current[i] === state) return
      const box = document.createElement('div')
      box.innerHTML = familyRow(i, state)
      if (list.children[i]) list.children[i].replaceWith(box.firstChild)
      else list.append(box.firstChild)
    })
    drawn.current = now.slice(1)
    $('#familyCard p').textContent = familyNote(now)
    $('#tone').dataset.tone = familyTone(now)
    $('#status').textContent = now[0] === 'Running' ? 'Running' : 'Done'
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

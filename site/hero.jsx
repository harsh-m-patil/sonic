import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon, TeamScreen } from './app/preview.jsx'
import { COLORS, createField } from './field.js'

// [harness, who started it, task, one word for phones, where it sits beside the phone, where above it (both in %)]
const agents = [
  ['cursor', '', 'Build the toggle', 'Build', [24, 42], [19, 66]],
  ['codex', '', 'Review the code', 'Review', [76, 27], [81, 66]],
  ['antigravity', '', 'Test every page', 'Test', [77, 76], [50, 52]],
  ['opencode', 'cursor', 'Update the styles', 'Styles', [10, 15], [17, 14]],
  ['claude', 'cursor', 'Draw the icon', 'Icon', [11, 76], [50, 8]],
  ['pi', 'codex', 'Check the docs', 'Docs', [90, 51], [83, 14]],
]
const links = agents.map(([id, parent]) => [id, parent])
const names = { cursor: 'Cursor', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode', claude: 'Claude', pi: 'Pi Durable' }
const everyone = state => Object.fromEntries(links.map(([id]) => [id, state]))

// When each agent starts and reports back, in seconds. It ends with a question only the visitor can answer.
const spawns = { cursor: .7, codex: .95, antigravity: 1.2, opencode: 2.3, claude: 2.5, pi: 2.8 }
const returns = { opencode: 4.7, pi: 5.3, claude: 5.6, codex: 6.4, cursor: 6.9, antigravity: 7.4 }
const ASK = 8.5, ARRIVE = .5

export default function Hero({ repo }) {
  const stage = useRef(null), canvas = useRef(null), phone = useRef(null), control = useRef(null)
  const [states, setStates] = useState({}), [phase, setPhase] = useState('work') // work, ask, sending, once or deny

  useLayoutEffect(() => {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const field = createField(canvas.current, links)
    let clock = 0, queue = [], frame = 0, last = 0, visible = false, chatter = 0, asking = false
    const set = (id, state) => setStates(now => ({ ...now, [id]: state }))
    const after = (seconds, run) => { queue.push([clock + seconds, run]) }

    function play() {
      clock = 0; queue = []; asking = false; field.reset(); setStates({}); setPhase('work'); wake()
      if (still) { field.settle(); setStates(everyone('Finished')); return setPhase('ask') }
      after(.1, () => field.ripple('', COLORS.claude))
      for (const id in spawns) {
        after(spawns[id], () => { field.spawn(id); field.spark(id) })
        after(spawns[id] + ARRIVE, () => { set(id, 'Running'); field.ripple(id, COLORS[id]) })
      }
      for (const id in returns) {
        after(returns[id], () => { set(id, 'Finished'); field.spark(id, true) })
        after(returns[id] + .85, () => field.ripple(links.find(([agent]) => agent === id)[1], COLORS[id], { power: .5, life: 1.1 }))
      }
      after(ASK, () => { asking = true; setPhase('ask'); breathe() })
    }
    // While it waits for an answer, the phone keeps asking quietly.
    function breathe() {
      if (!asking) return
      field.ripple('', COLORS.ask, { speed: 230, life: 2.6, band: 46, power: .6 })
      after(2.8, breathe)
    }
    function answer(value) {
      asking = false
      if (still) return setPhase(value)
      wake()
      if (value === 'deny') { field.ripple('', COLORS.deny, { life: 1.2 }); return setPhase('deny') }
      setPhase('sending')
      for (const [id] of links) field.spark(id, false)
      field.ripple('', '#ffffff', { power: .5 })
      after(1, () => {
        setPhase('once')
        for (const delay of [0, .22, .44]) after(delay, () => field.ripple('', '', { speed: 620, life: 2.6, band: 80, power: 1.15 - delay }))
      })
    }
    control.current = { play, answer }

    function loop(now) {
      frame = 0
      const seconds = Math.min(.05, (now - last) / 1000)
      last = now; clock += seconds
      const due = queue.filter(([at]) => at <= clock)
      queue = queue.filter(([at]) => at > clock)
      due.forEach(([, run]) => run())
      // Between events, sparks pass along the wires of agents still at work.
      if (clock > chatter) {
        const busy = Object.keys(spawns).filter(id => clock > spawns[id] + 1 && clock < returns[id] - .5)
        if (busy.length) field.spark(busy[Math.floor(Math.random() * busy.length)], Math.random() < .5)
        chatter = clock + .28
      }
      field.tick(seconds)
      // Rests once nothing is left to move. Anything that starts something wakes it.
      if (queue.length || field.busy()) frame = requestAnimationFrame(loop)
    }
    // Runs only while someone can see it.
    const run = () => {
      cancelAnimationFrame(frame); frame = 0
      if (still || !visible || document.hidden) return
      last = performance.now(); frame = requestAnimationFrame(loop)
    }
    const wake = () => { if (!frame) run() }
    const seen = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; run() })
    const sized = new ResizeObserver(() => field.measure())
    const move = e => {
      if (still || e.pointerType !== 'mouse') return
      const box = stage.current.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top
      field.point({ x, y }); wake()
      phone.current.style.setProperty('--turn', (x / box.width - .5) * 9 + 'deg')
      phone.current.style.setProperty('--tip', (.5 - y / box.height) * 7 + 'deg')
    }
    const leave = () => {
      field.point(null); wake()
      phone.current.style.removeProperty('--turn'); phone.current.style.removeProperty('--tip')
    }
    const host = stage.current
    field.measure(); play()
    seen.observe(host); sized.observe(host)
    document.addEventListener('visibilitychange', run)
    host.addEventListener('pointermove', move); host.addEventListener('pointerleave', leave)
    return () => {
      cancelAnimationFrame(frame); seen.disconnect(); sized.disconnect()
      document.removeEventListener('visibilitychange', run)
      host.removeEventListener('pointermove', move); host.removeEventListener('pointerleave', leave)
    }
  }, [])

  // The answer's buttons leave with the question, so keep keyboard users in place.
  const again = useRef(null), answered = phase === 'once' || phase === 'deny'
  const reply = useRef(false)
  useEffect(() => { if (answered && reply.current) { reply.current = false; again.current.focus({ preventScroll: true }) } }, [answered])

  return <section className="hero" ref={stage}>
    <canvas ref={canvas} aria-hidden="true" />
    <div className="intro wrap">
      <h1>One phone. <span>A whole team of coding agents.</span></h1>
      <p>Run Claude, Codex, Cursor, Antigravity, OpenCode and Pi on Android. They hand work to each other, and you decide what needs your OK.</p>
      <div className="actions"><a className="button" href="#install">Get Sonic</a><a className="button quiet" href={repo}>GitHub</a></div>
    </div>
    <div className="team">
      <ul aria-label="Example: agents working on one task">{agents.map(([id, parent, task, word, [x, y], [mx, my]]) =>
        <li key={id} data-agent={id} data-state={states[id]} style={{ '--x': x + '%', '--y': y + '%', '--mx': mx + '%', '--my': my + '%', '--tint': COLORS[id] }}>
          <Icon name={`harness-${id}`} />
          <span><b>{task}</b><small>{names[id]}{parent && ` for ${names[parent]}`}</small></span><b className="word" aria-hidden="true">{word}</b>
          <i>{states[id] === 'Finished' ? <Icon name="check" /> : null}</i>
        </li>)}</ul>
      <div className="hero-phone" data-phone ref={phone}>
        <TeamScreen states={states} phase={phase} answer={value => { reply.current = true; control.current.answer(value) }} />
      </div>
    </div>
    <p className="cue" role="status" data-phase={phase}>
      {phase === 'ask' ? <span><b>Your call.</b> Answer on the phone.</span> :
        answered ? <button ref={again} onClick={() => control.current.play()}>{phase === 'once' ? 'Shipped.' : 'Nothing was pushed.'} <u>Run it again</u></button> :
          <span>{phase === 'sending' ? 'Opening the pull request…' : 'Six agents, one task.'}</span>}
    </p>
  </section>
}

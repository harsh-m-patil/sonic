import React, { useRef, useState } from 'react'
import { AppView, Approvals, Delegation, Reasoning, Routine, Suggestion, Swipe, Terminal, Usage } from './app/preview.jsx'
import { composer } from './app/screens.js'

// Titles and messages are the ones the app sends (android/src/Pocket.java).
const notices = [
  ['Approval needed', 'Open Workspaces to review pending commands.', 'now'],
  ['Task complete', 'Your reply is ready in Sonic.', '4m'],
  ['Pi is running', 'Tap to view activity or steer the task.', '9m'],
]
// Hover or tap to fan the stack out.
function Notifications() {
  const [open, setOpen] = useState(false), pointer = useRef('')
  return <button className="notices" aria-expanded={open} aria-label="Example notifications"
    onPointerEnter={e => { pointer.current = e.pointerType; if (e.pointerType === 'mouse') setOpen(true) }}
    onPointerLeave={e => { if (e.pointerType === 'mouse') setOpen(false) }}
    onClick={e => { if (!e.detail || pointer.current !== 'mouse') setOpen(!open) }}>
    {notices.map(([title, text, time], i) => <span key={title} style={{ '--i': i }}>
      <img src="./sonic.svg?v=4" alt="" /><small>Sonic · {time}</small><b>{title}</b><span>{text}</span>
    </span>)}
  </button>
}

const sigils = [['/', 'Commands'], ['$', 'Skills'], ['@', 'Files']]
function Composer() {
  const [at, setAt] = useState(0)
  return <div className="picker">
    <div className="tabs" role="group" aria-label="Composer shortcuts" style={{ '--at': at }}>{sigils.map(([sigil, name], i) => <button key={sigil} aria-pressed={i === at} onClick={() => setAt(i)}><code>{sigil}</code>{name}</button>)}</div>
    <AppView className="composer" html={composer(sigils[at][0])} aria-hidden="true" inert />
  </div>
}

// One example beside its text. `flip` puts the example first on wide screens.
const Lead = ({ title, children, flip, Art }) => <div className={flip ? 'lead flip' : 'lead'}>
  <div><h3>{title}</h3><p>{children}</p></div>
  <div className="art"><Art /></div>
</div>
const Feature = ({ title, children, Art }) => <article>
  <h3>{title}</h3><p>{children}</p>
  <div className="art"><Art /></div>
</article>

// Sections follow the work: hand it off, step in, then finish it. Every example stays in view.
export const HandOff = () => <section className="wrap" id="features">
  <h2>Start big tasks from a small screen.</h2>
  <Lead title="Agents can delegate to each other" Art={Delegation}>One agent can start up to three more, each in its own thread.</Lead>
  <div className="pair">
    <Feature title="Less typing" Art={Composer}>Commands, skills and files are one key away.</Feature>
    <div>
      <Feature title="A head start on your reply" Art={Suggestion}>Suggested after Claude and Codex replies. You decide what to send.</Feature>
      <Feature title="Reasoning, per thread" Art={Reasoning}>Drag to set how hard the agent thinks.</Feature>
    </div>
  </div>
</section>

export const Routines = () => <section className="wrap" id="routines">
  <h2>Put regular work on a schedule.</h2>
  <Lead title="Just say when" Art={Routine} flip>Write the task and the time in one sentence. It runs even with the app closed.</Lead>
</section>

export const StepIn = () => <section className="wrap" id="approvals">
  <h2>Step in only when it matters.</h2>
  <Lead title="Swipe to answer" Art={Swipe}>Right allows a command once. Left denies it.</Lead>
  <div className="pair">
    <Feature title="A mode for each thread" Art={Approvals}>Choose what it can do without asking.</Feature>
    <Feature title="Put the phone away" Art={Notifications}>Sonic tells you when a task finishes or needs an answer.</Feature>
  </div>
</section>

export const Finish = () => <section className="wrap" id="tools">
  <h2>Everything else you’d open a laptop for.</h2>
  <Lead title="A real terminal" Art={Terminal} flip>Open a Termux shell in any project. It keeps running when you leave.</Lead>
  <Lead title="See what’s left" Art={Usage}>Check your plan limits, tokens and cost in one place.</Lead>
</section>

const more = [
  ['Edit files', 'Open any text file, change it and save.'],
  ['Git changes', 'See each file against the last commit.'],
  ['Steering', 'Redirect a task while it’s running.'],
  ['A tidy Inbox', 'Pin, snooze or swipe threads away.'],
  ['Projects', 'Create, clone from GitHub or import a ZIP.'],
  ['Keep awake', 'The phone won’t sleep while agents work.'],
]
export const More = () => <section className="wrap" id="more">
  <h2>And the small things.</h2>
  <dl className="more">{more.map(([name, text]) => <div key={name}><dt>{name}</dt><dd>{text}</dd></div>)}</dl>
</section>

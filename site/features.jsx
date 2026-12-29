import React, { useRef, useState } from 'react'
import { AppView, Approvals, Delegation, Reasoning, Terminal, Themes, Usage } from './app/preview.jsx'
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

const cells = [
  ['You decide when they ask.', 'Set an approval mode for each thread. Auto works with Claude only.', Approvals],
  ['Agents can delegate to each other.', 'One agent can start up to three at once, on another harness or model. Each gets its own thread, a tap away in the header.', Delegation],
  ['A terminal for Termux.', 'Open a shell from the Inbox, or in a thread’s project folder. Commands keep running when you go back to your threads.', Terminal, 'wide'],
  ['Everything from the composer.', 'Type / for commands, $ for skills and @ for files. Or dictate.', Composer],
  ['See what’s left.', 'How much of your Claude, Codex, Antigravity and OpenCode plans is used, and when they reset. Plus tokens and estimated cost by agent and model.', Usage],
  ['Fix it yourself.', 'Open any text file in the project up to 512 KB, edit it and save. Pick one of seven code themes, and set the size and wrapping.', Themes, 'wide'],
  ['Reasoning, per thread.', 'Drag to set the level. Works with Pi, Claude, Codex and Antigravity models that support it.', Reasoning],
  ['Runs in the background.', 'You get a notification when a task finishes or needs an answer.', Notifications],
]

export default function Features() {
  return <div className="cells">{cells.map(([title, text, Art, size]) => <article key={title} className={size}>
    <div className="art"><Art /></div>
    <p className="two"><b>{title}</b> {text}</p>
  </article>)}</div>
}

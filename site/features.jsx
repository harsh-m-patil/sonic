import React, { useRef, useState } from 'react'
import { AppView, Approvals, Delegation, Reasoning, Terminal, Usage } from './app/preview.jsx'
import { composer } from './app/screens.js'

// Same rows and colors as the app's native viewer (android/src/Review.java).
const diff = [
  ['title', 'src/Navbar.tsx'],
  ['hunk', '@@ -1,4 +1,5 @@'],
  ['', '    1   import { Links } from "./Links"'],
  ['plus', '    2  +import { useTheme, Toggle } from "./theme"'],
  ['', '    3'],
  ['hunk', '@@ -12,5 +13,8 @@'],
  ['', '   13   export function Navbar() {'],
  ['minus', '   14  -  return <nav className="bar">'],
  ['plus', '   14  +  const [dark, setDark] = useTheme()'],
  ['plus', '   15  +'],
  ['plus', '   16  +  return <nav className="bar">'],
  ['plus', '   17  +    <Toggle on={dark} onChange={setDark} />'],
  ['', '   18       <Links />'],
  ['', '   19     </nav>'],
  ['', '   20   }'],
  ['title', 'src/theme.tsx'],
  ['hunk', '@@ -0,0 +1,8 @@'],
  ['plus', '    1  +export function useTheme() {'],
  ['plus', '    2  +  const [dark, setDark] = useState(read)'],
  ['plus', '    3  +  useEffect(() => save(dark), [dark])'],
  ['plus', '    4  +  return [dark, setDark]'],
  ['plus', '    5  +}'],
]
export const DiffScreen = () => <div className="screen diff">
  <div className="viewer-bar"><b>Working tree</b><span>Done</span></div>
  <pre tabIndex="0" aria-label="Example diff">{diff.map(([kind, text], i) => <div key={i} data-kind={kind}>{text}</div>)}</pre>
</div>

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
  ['Agents can delegate to each other.', 'One agent can start up to three at once, on another harness or model. Each gets its own thread.', Delegation],
  ['A terminal for Termux.', 'Open a shell from the Inbox, or in a thread’s project folder. Commands keep running when you go back to your threads.', Terminal, 'wide'],
  ['Everything from the composer.', 'Type / for commands, $ for skills and @ for files. Or dictate.', Composer],
  ['See what you use.', 'Tokens or estimated cost over 7, 30 or 90 days, by agent and model.', Usage],
  ['Reasoning, per thread.', 'Drag to set the level. Works with Pi, Claude and Antigravity models that support it.', Reasoning],
  ['Runs in the background.', 'You get a notification when a task finishes or needs an answer.', Notifications],
]

export default function Features() {
  return <div className="cells">{cells.map(([title, text, Art, size]) => <article key={title} className={size}>
    <div className="art"><Art /></div>
    <p className="two"><b>{title}</b> {text}</p>
  </article>)}</div>
}

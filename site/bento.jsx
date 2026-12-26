import React from 'react'
import { AppView } from './app/preview.jsx'
import { composer, lineage } from './app/screens.js'

// Same rows and colors as the app's native viewer (android/src/Review.java).
const diff = [
  ['title', 'Working tree'],
  ['hunk', '@@ -12,5 +12,8 @@'],
  ['', '   12   export function Navbar() {'],
  ['minus', '   13  -  return <nav className="bar">'],
  ['plus', '   13  +  const [dark, setDark] = useTheme()'],
  ['plus', '   14  +'],
  ['plus', '   15  +  return <nav className="bar">'],
  ['plus', '   16  +    <Toggle on={dark} onChange={setDark} />'],
  ['', '   17       <Links />'],
  ['', '   18     </nav>'],
  ['', '   19   }'],
]

function Diff() {
  return <div className="diff">
    <div className="viewer-bar"><b>src/Navbar.tsx</b><span>Done</span></div>
    <pre tabIndex="0" aria-label="Example diff">{diff.map(([kind, text], i) => <div key={i} data-kind={kind}>{text}</div>)}</pre>
  </div>
}

// Titles and messages are the ones the app sends (android/src/Pocket.java).
const notices = [
  ['Approval needed', 'Open Workspaces to review pending commands.', 'now'],
  ['Task complete', 'Your reply is ready in Sonic.', '4m'],
  ['Pi is running', 'Tap to view activity or steer the task.', '9m'],
]

function Notifications() {
  return <div className="notices" aria-hidden="true">{notices.map(([title, text, time]) => <div key={title}>
    <img src="./sonic.svg?v=4" alt="" /><small>Sonic · {time}</small><b>{title}</b><span>{text}</span>
  </div>)}</div>
}

const Subagents = () => <AppView className="lineage" html={lineage} aria-hidden="true" inert />
const Dictate = () => <AppView className="draft" html={composer} aria-hidden="true" inert />

// Traced from the app's own Mermaid output.
function Diagram() {
  return <svg className="diagram" viewBox="0 0 370 401" aria-hidden="true">
    <path d="M185 48V86M175 254V277Q175 282 170 282H89Q84 282 84 287V339M195 254V277Q195 282 200 282H281Q286 282 286 287V339" />
    <path className="tip" d="M185 95.4 178.6 85H191.4ZM84 348.5 77.6 338H90.4ZM286 348.5 279.6 338H292.4Z" />
    <g><rect x="109" y="8" width="152" height="40" /><path d="M185 98 268 181 185 264 102 181Z" /><rect x="8" y="352.5" width="152" height="40" /><rect x="210" y="352.5" width="152" height="40" /></g>
    <g className="label"><rect x="64" y="300" width="40" height="24" rx="6" /><rect x="268" y="300" width="36" height="24" rx="6" /></g>
    <text x="185" y="33">Open app</text><text x="185" y="186">Signed in?</text><text x="84" y="317">Yes</text><text x="286" y="317">No</text><text x="84" y="377.5">Home</text><text x="286" y="377.5">Log in</text>
  </svg>
}

const cells = [
  ['See exactly what changed', 'A native diff viewer shows staged and unstaged changes together.', Diff],
  ['Put the phone away', 'Tasks keep going in the background. You get a notification when one finishes or needs you.', Notifications],
  ['Split up the work', 'Pi can run up to three subagents at once, each in its own thread.', Subagents],
  ['Say it out loud', 'Dictate a task, then check the draft before you send it.', Dictate],
  ['Open diagrams offline', 'View and zoom Mermaid diagrams from any reply.', Diagram],
]

export default function Bento() {
  return <section className="wrap" id="features">
    <h2>Made for working from a phone.</h2>
    <div className="bento">{cells.map(([title, text, Art]) => <article key={title}>
      <div className="art"><Art /></div>
      <h3>{title}</h3><p>{text}</p>
    </article>)}</div>
  </section>
}

import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowDown, ArrowUp, ArrowUpRight, BatteryFull, Check, ChevronDown,
  FileCode2, GitBranch, GitCompareArrows, Github, Layers, Menu, Plus,
  RotateCcw, ShieldCheck, Signal, SquareTerminal, Terminal, Wifi, X,
} from 'lucide-react'
import './style.css'

const repo = 'https://github.com/harsh-m-patil/sonic'
const docs = `${repo}#readme`

function Brand() {
  return <a className="brand" href="#top"><img src="./sonic.svg?v=4" alt="" />Sonic</a>
}

function Header() {
  const [open, setOpen] = useState(false)
  return <header onKeyDown={e => e.key === 'Escape' && setOpen(false)}>
    <div className="wrap bar">
      <Brand />
      <nav id="links" className={open ? 'open' : ''} onClick={() => setOpen(false)}>
        <a href="#features">Features</a>
        <a href="#setup">Setup</a>
        <a href="#faq">FAQ</a>
        <a href={docs}>Docs <ArrowUpRight /></a>
      </nav>
      <a className="pill small" href={repo}><Github />GitHub</a>
      <button className="menu" aria-label="Menu" aria-controls="links" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <X /> : <Menu />}
      </button>
    </div>
  </header>
}

// Vary the crest and phase across the strands to form a single twisted ribbon.
function SignalWave() {
  return <svg className="wave" viewBox="0 0 1600 760" preserveAspectRatio="none" aria-hidden="true">
    {Array.from({ length: 55 }, (_, i) => {
      const t = i / 54
      return <path key={i} d={`M-10 ${610 + 120*t}
        C300 ${800 - 175*t} 520 ${555 + 240*t} 740 ${640 - 145*t}
        S970 ${40 + 580*t} 1190 ${340 + 85*t}
        S1470 ${740 - 740*t} 1620 ${245 - 215*t}`} />
    })}
  </svg>
}

function Preview() {
  const [decision, decide] = useState(null)
  return <section className="scene" data-result={decision} aria-label="Interactive example: approve or deny a test run">
    <SignalWave />
    <div className="phone" id="demo">
      <div className="status" aria-hidden="true">9:41 <span /><Wifi /><Signal /><BatteryFull /></div>
      <div className="appbar"><Menu /><strong>portfolio</strong><ChevronDown /><span /><GitBranch /><Layers /></div>
      <div className="chat">
        <div className="request">Add a dark mode toggle to the navbar and test it.</div>
        <strong><img src="./sonic.svg?v=4" alt="" />Pi</strong>
        I’ll add a theme toggle and save your preference across visits.
        <div className="activity">
          <div><FileCode2 />Read <code>Navbar.tsx</code><Check /></div>
          <div><FileCode2 />Edited <code>Navbar.tsx</code><Check /></div>
          <div><FileCode2 />Edited <code>theme.css</code><Check /></div>
        </div>
        <div className="approval" aria-live="polite">
          {decision ? <>
            <strong><Terminal />npm test</strong>
            <p>{decision === 'deny' ? 'Command denied. Tests skipped.' : 'All 12 tests passed.'}</p>
            <button onClick={() => decide(null)}><RotateCcw /> Replay demo</button>
          </> : <>
            <strong><Terminal />Run command?</strong>
            <code>npm test</code>
            <div><button onClick={() => decide('deny')}>Deny</button><button onClick={() => decide('allow')}>Allow once</button></div>
          </>}
        </div>
      </div>
      <div className="composer" aria-hidden="true"><Plus />Message Pi…<span /><ArrowUp /></div>
    </div>
    <div className="readout">Demo / {decision === 'allow' ? 'Tests passed' : decision === 'deny' ? 'Tests skipped' : 'Awaiting approval'}</div>
  </section>
}

const features = [
  [SquareTerminal, 'Local workspaces', 'Create a workspace, import a ZIP, or clone a public GitHub project. Pi edits files on your phone.'],
  [ShieldCheck, 'Command approvals', 'Inspect shell commands before they run. Allow one command, approve the task, or deny it.'],
  [GitCompareArrows, 'Git diff review', 'See staged and unstaged changes together in a native Android diff viewer.'],
]

function Setup() {
  return <section className="split" id="setup">
    <h2>Get started</h2>
    <ol>
      <li><h3>Install the standalone preview</h3>
        <p>Open <b>sonic-alpha.apk</b> on an ARM64 Android phone. Sonic prepares its tools automatically. See the <a href={`${repo}#build-in-termux`}>local build instructions</a> for this preview.</p>
      </li>
      <li><h3>Connect a provider</h3>
        <p>Tap <b>Sign in or add API key</b>. Use your provider’s account sign-in where supported, or enter a key. Credentials are encrypted on your device. Provider usage may cost extra.</p>
      </li>
      <li><h3>Start a project</h3>
        <p>Choose <b>New Project</b> to start from scratch, import a ZIP or clone a public GitHub repo. Describe what you want to build.</p>
      </li>
    </ol>
  </section>
}

const questions = [
  ['Do I need Termux or a computer?', 'Not with the standalone APK. The optional Termux edition is for people who want to use an existing Termux environment and Pi login.'],
  ['Does my code stay on my phone?', 'Project files live on your phone, but Pi sends model requests, including relevant code and attached images, to your configured provider. Export project ZIPs before uninstalling.'],
  ['What can Pi access?', 'Pi reads and edits files directly. Commands require approval and have the same access as Sonic, including other projects. Only work with code you trust.'],
  ['Can I leave a task running?', 'Yes. Enable notifications for completion and approval requests. Reopening Sonic reconnects to the active task unless Android has stopped the runtime.'],
]

function App() {
  return <div id="top">
    <Header />
    <main className="wrap">
      <div className="hero">
        <div className="intro">
          <div className="eyebrow"><Terminal /> Sonic for Android</div>
          <h1>Your code,<br /><em>in your pocket.</em></h1>
          <p>Build with the Pi coding agent on Android. Edit files, approve commands, and review diffs without setting up a terminal.</p>
          <div className="actions">
            <a className="pill" href="#setup">Get started <ArrowDown /></a>
            <a href="#demo" onClick={e => {
              e.preventDefault()
              document.querySelector('.approval button:last-child').focus()
              document.getElementById('demo').scrollIntoView({ block: 'center' })
            }}>Try the demo <ArrowDown /></a>
          </div>
        </div>
        <Preview />
      </div>
      <section id="features" aria-label="Features">
        {features.map(([Icon, title, text]) => <article key={title}><Icon /><h3>{title}</h3><p>{text}</p></article>)}
      </section>
      <Setup />
      <section className="split" id="faq">
        <h2>Frequently asked<br />questions</h2>
        <div>{questions.map(([q, a]) => <details key={q}><summary>{q}<Plus /></summary><p>{a}</p></details>)}</div>
      </section>
    </main>
    <footer className="wrap"><Brand /><a href={docs}>Documentation <ArrowUpRight /></a><a href={repo}>GitHub <ArrowUpRight /></a></footer>
  </div>
}

createRoot(document.getElementById('root')).render(<App />)

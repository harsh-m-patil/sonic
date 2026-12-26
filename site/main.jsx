import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Check, Copy, Github, Plus } from 'lucide-react'
import Bento from './bento.jsx'
import { InboxPhone, ThreadPhone } from './app/preview.jsx'
import './style.css'

const repo = 'https://github.com/harsh-m-patil/sonic'

function Brand() {
  return <a className="brand" href="#top"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M1.1 10.5A11 11 0 0 1 14 1.18C9.4 1.8 6 3.55 6 6.1C6 8.6 8.6 9.7 12 9.7C17.4 9.7 20.6 9.7 22.9 13.5A11 11 0 0 1 10 22.82C14.6 22.2 18 20.45 18 17.9C18 15.4 15.4 14.3 12 14.3C6.6 14.3 3.4 14.3 1.1 10.5ZM18 2.78A11 11 0 0 1 22.73 9.6C18.8 6.5 11 8.6 8.35 6.2Q10 3.4 18 2.78ZM6 21.22A11 11 0 0 1 1.27 14.4C5.2 17.5 13 15.4 15.65 17.8Q14 20.6 6 21.22Z" /></svg>Sonic</a>
}

const agents = [
  ['Pi Durable', 'Sign in to a model provider or use an API key. Runs up to three subagents at once.',
    <svg viewBox="165.29 165.29 469.43 469.43"><path fill="#f09082" d="M165.29 165.29h352.07V400H400V282.65H165.29Z" /><path fill="#4d9abf" d="M165.29 282.65h117.36V400H400v117.36H282.65v117.36H165.29Z" /><path fill="#f1be58" d="M517.36 400h117.36v234.72H517.36Z" /></svg>],
  ['Cursor', 'Sign in with your Cursor account and use its models. No subagents yet.',
    <svg viewBox="0 0 466.73 532.09"><path fill="#edecec" d="M457.43,125.94L244.42,2.96c-6.84-3.95-15.28-3.95-22.12,0L9.3,125.94c-5.75,3.32-9.3,9.46-9.3,16.11v247.99c0,6.65,3.55,12.79,9.3,16.11l213.01,122.98c6.84,3.95,15.28,3.95,22.12,0l213.01-122.98c5.75-3.32,9.3-9.46,9.3-16.11v-247.99c0-6.65-3.55-12.79-9.3-16.11h-.01ZM444.05,151.99l-205.63,356.16c-1.39,2.4-5.06,1.42-5.06-1.36v-233.21c0-4.66-2.49-8.97-6.53-11.31L24.87,145.67c-2.4-1.39-1.42-5.06,1.36-5.06h411.26c5.84,0,9.49,6.33,6.57,11.39h-.01Z" /></svg>],
  ['OpenCode', 'Use the model providers you’ve set up in OpenCode. No subagents yet.',
    <svg viewBox="128 96 256 320"><path fill="#5a5858" d="M320 224V352H192V224H320Z" /><path fill="#fff" fillRule="evenodd" d="M384 416H128V96H384V416ZM320 160H192V352H320V160Z" /></svg>],
]

// Each logo sits on a tilted tile that drifts; inside the hero it also follows the pointer.
function Logo({ index }) {
  return <span className="tile" aria-hidden="true"><span>{agents[index][2]}</span></span>
}

function Hero() {
  const follow = e => {
    const box = e.currentTarget.getBoundingClientRect()
    e.currentTarget.style.setProperty('--x', ((e.clientX - box.left) / box.width - .5).toFixed(3))
    e.currentTarget.style.setProperty('--y', ((e.clientY - box.top) / box.height - .5).toFixed(3))
  }
  return <section className="hero wrap" onPointerMove={follow}>
    <div className="intro">
      <h1>Your coding agents, on your phone.</h1>
      <p>Sonic is one harness on top of the others. Run Pi, Cursor and OpenCode on Android, and approve commands before they run.</p>
      <div className="actions">
        <a className="button primary" href="#install">Install Sonic</a>
        <a className="button" href={repo}><Github />View source</a>
      </div>
    </div>
    <div className="phones"><InboxPhone /><ThreadPhone />{agents.map(([name], i) => <Logo key={name} index={i} />)}</div>
  </section>
}

const commands = `git clone ${repo}.git\ncd sonic\nmake build`

function Install() {
  const [copied, setCopied] = useState('')
  const copy = async () => {
    try { await navigator.clipboard.writeText(commands); setCopied('Copied') }
    catch { setCopied('Select the text to copy it') }
  }
  return <section className="wrap install" id="install">
    <div>
      <h2>Build it and open it.</h2>
      <p className="lead">There’s no ready-made APK yet. Build Sonic on an ARM64 machine, which can be a phone running Termux.</p>
      <a href={`${repo}#build`}>What you need to build</a>
    </div>
    <div>
      <div className="terminal">
        <pre tabIndex="0" aria-label="Build commands">{commands}</pre>
        <button className="button" onClick={copy}>{copied === 'Copied' ? <Check /> : <Copy />}<span aria-live="polite">{copied || 'Copy'}</span></button>
      </div>
      <ol>
        <li>Open <b>Sonic.apk</b> on an ARM64 phone with Android 8 or later.</li>
        <li>Sign in to a provider, or paste an API key.</li>
        <li>Tap <b>New Project</b>. Start empty, import a ZIP or clone a public GitHub repo.</li>
      </ol>
    </div>
  </section>
}

const questions = [
  ['Is Sonic a coding agent?', 'No. It’s a harness that runs on top of other harnesses: Pi, Cursor and OpenCode. Sonic gives them one place on your phone for threads, approvals and diffs.'],
  ['Does my code leave the phone?', 'Your files, thread history and tools stay on the phone. Prompts, relevant code and attached pictures go to the AI provider you choose. Provider sign-ins you add in Sonic are encrypted with Android Keystore.'],
  ['What can the agents access?', 'They edit files without asking. Commands need your approval, then run with Sonic’s own access, which includes your other Sonic projects. Only work with code you trust.'],
  ['Do I need Termux to use it?', 'No. Sonic brings its own tools. If you already have a Termux setup you like, switch to it in Settings.'],
  ['Will a task survive if I close the app?', 'Usually. Reopening Sonic reconnects you to the running task. Android can still stop the app, and a stopped task doesn’t continue by itself.'],
  ['What does it cost?', 'Your AI provider bills you for model use. API usage can be charged separately from a chat subscription.'],
  ['What happens if I uninstall?', 'Your projects and history go with it. Export each project as a ZIP first. The ZIP leaves out Git history and node_modules.'],
]

function App() {
  return <div id="top">
    <header><div className="wrap">
      <Brand />
      <nav aria-label="Main"><a href="#harnesses">Harnesses</a><a href="#features">Features</a><a href="#questions">Questions</a><a href={`${repo}#readme`}>Docs</a><a href={repo}>GitHub</a></nav>
    </div></header>
    <main>
      <Hero />
      <section className="wrap" id="harnesses">
        <h2>Pick a harness for each thread.</h2>
        <p className="lead">Choose before your first message. The thread keeps that harness and its history.</p>
        <div className="agents">{agents.map(([name, text], i) => <article key={name}><Logo index={i} /><h3>{name}</h3><p>{text}</p></article>)}</div>
      </section>
      <Bento />
      <Install />
      <section className="wrap questions" id="questions">
        <h2>Questions</h2>
        <div>{questions.map(([q, a]) => <details key={q}><summary>{q}<Plus /></summary><p>{a}</p></details>)}</div>
      </section>
    </main>
    <footer><div className="wrap"><Brand /><nav aria-label="Footer"><a href={`${repo}#readme`}>Docs</a><a href={`${repo}/releases`}>Releases</a><a href={repo}>GitHub</a></nav></div></footer>
  </div>
}

createRoot(document.getElementById('root')).render(<App />)

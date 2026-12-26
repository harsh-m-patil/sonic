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
  ['Claude', 'Runs the Claude Code you installed and signed in to in Termux. Needs the Termux runtime. No subagents yet.',
    <svg viewBox="0 0 256 257"><path fill="#d97757" d="m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0 82.05 1.426l4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999-.064.065Z" /></svg>],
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
      <p>Sonic is one harness on top of the others. Run Pi, Cursor, OpenCode and Claude on Android, and approve commands before they run.</p>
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
  ['Is Sonic a coding agent?', 'No. It’s a harness that runs on top of other harnesses: Pi, Cursor, OpenCode and Claude. Sonic gives them one place on your phone for threads, approvals and diffs.'],
  ['Does my code leave the phone?', 'Your files, thread history and tools stay on the phone. Prompts, relevant code and attached pictures go to the AI provider you choose. Provider sign-ins you add in Sonic are encrypted with Android Keystore.'],
  ['What can the agents access?', 'They edit files without asking. Commands need your approval, then run with Sonic’s own access, which includes your other Sonic projects. Claude also runs your Claude hooks, including a project’s, without asking. Only work with code you trust.'],
  ['Do I need Termux to use it?', 'Only for Claude, but we recommend it: with Termux, agents can run commands that Sonic doesn’t bundle. Without it, Sonic uses its own tools. Switch in Settings.'],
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

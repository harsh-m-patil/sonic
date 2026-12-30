import React, { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Finish, HandOff, More, Routines, StepIn } from './features.jsx'
import { EditorScreen, Icon, Icons, InboxScreen, ThreadScreen } from './app/preview.jsx'
import Menu from './menu.jsx'
import './style.css'

const repo = 'https://github.com/harsh-m-patil/sonic'

const Brand = () => <a className="brand" href="#top"><Icon name="mark" />Sonic</a>

function Hero() {
  const [state, setState] = useState('ask') // One thread, seen from two screens.
  return <section className="hero wrap">
    <div className="intro">
      <h1>Your coding agents, <span>on your phone.</span></h1>
      <div>
        <p>Run Claude, Codex, Cursor, Antigravity, OpenCode and Pi on Android. They work on local files, and you choose what they can do without asking.</p>
        <div className="actions"><a className="button" href="#install">Get Sonic</a><a className="button quiet" href={repo}>GitHub</a></div>
      </div>
    </div>
    <div className="screens">
      <figure><ThreadScreen state={state} setState={setState} /></figure>
      <figure><InboxScreen state={state} /><figcaption><b>Triage.</b> Threads sorted by what needs you.</figcaption></figure>
      <figure><EditorScreen /><figcaption><b>Review.</b> Tap a line and tell the agent what to fix.</figcaption></figure>
    </div>
  </section>
}

// [icon, name, sign-in, is it a command, models, reasoning levels, works without Termux]
const agents = [
  ['claude', 'Claude', 'claude auth login', true, 'Your Claude account', true, false],
  ['codex', 'Codex', 'ChatGPT or codex login', false, 'Your ChatGPT account', true, false],
  ['cursor', 'Cursor', 'Browser or CURSOR_API_KEY', false, 'Your Cursor account', false, false],
  ['antigravity', 'Antigravity', 'Google sign-in', false, 'Your Google account', true, false],
  ['opencode', 'OpenCode 2', 'Set up in OpenCode', false, 'Your OpenCode providers', false, false],
  ['pi', 'Pi Durable', 'Provider sign-in or API key', false, 'Any provider you connect', true, true],
]
const Has = ({ yes }) => yes ? <><Icon name="check" /><span className="sr">Yes</span></> : <span className="no"><span aria-hidden="true">–</span><span className="sr">No</span></span>

function Agents() {
  const glide = useRef(null)
  // One highlight slides between rows. It fades in where the pointer enters instead of travelling there.
  const follow = e => {
    const row = e.target.closest('tr'), { style } = glide.current
    if (e.pointerType !== 'mouse' || !row) return
    style.transitionProperty = style.opacity === '1' ? 'transform, opacity' : 'opacity'
    style.transform = `translateY(${row.offsetTop}px)`
    style.height = row.offsetHeight + 'px'
    style.opacity = 1
  }
  return <section className="wrap" id="agents">
    <h2>Bring the agents you already use. <span>Sign in with your own accounts, and pick one per thread.</span></h2>
    <div className="table" tabIndex="0" role="region" aria-label="Supported agents"><i className="glide" ref={glide} /><table>
      <thead><tr><th scope="col">Agent</th><th scope="col">Sign in</th><th scope="col">Models</th><th scope="col">Reasoning levels</th><th scope="col">Without Termux</th></tr></thead>
      <tbody onPointerOver={follow} onPointerLeave={() => { glide.current.style.opacity = 0 }}>{agents.map(([id, name, login, code, models, levels, alone]) => <tr key={id}>
        <th scope="row"><span><Icon name={`harness-${id}`} />{name}</span></th>
        <td>{code ? <code>{login}</code> : login}</td><td>{models}</td><td><Has yes={levels} /></td><td><Has yes={alone} /></td>
      </tr>)}</tbody>
    </table></div>
  </section>
}

const commands = `git clone ${repo}.git\ncd sonic\nmake build`

function Install() {
  const [copied, setCopied] = useState('')
  const copy = async () => {
    try { await navigator.clipboard.writeText(commands); setCopied('Copied') }
    catch { setCopied('Select to copy') }
    setTimeout(() => setCopied(''), 2500)
  }
  return <section className="wrap" id="install">
    <h2>Get the APK. <span>Or build it from source.</span></h2>
    <div className="install">
      <div className="terminal">
        <div><span>Terminal</span><button onClick={copy}><span className="swap" data-done={copied === 'Copied' || undefined}><Icon name="copy" /><Icon name="check" /></span><span className="label" aria-live="polite">{copied || 'Copy'}</span></button></div>
        <pre tabIndex="0" aria-label="Build commands">{commands.split('\n').map(line => <span key={line}>{line}{'\n'}</span>)}</pre>
      </div>
      <ol>
        <li><b>Build on ARM64.</b> A phone running Termux works. See <a href={`${repo}/blob/main/BUILDING.md`}>what you need</a>.</li>
        <li><b>Open Sonic.apk.</b> <a href={`${repo}/releases/latest`}>Download it</a> or build it. It needs an ARM64 phone with Android 8 or later.</li>
        <li><b>Connect Termux.</b> Allow access and paste one line. Sonic installs Node.js, Git and Pi. Get Termux <a href="https://f-droid.org/packages/com.termux/">from F-Droid</a>.</li>
        <li><b>Pick an agent.</b> Sign in and start a thread. Claude may need a one-time download of about 350 MB.</li>
      </ol>
    </div>
  </section>
}

const questions = [
  ['Is Sonic a coding agent?', 'No. It runs agents made by others: Claude, Codex, Cursor, Antigravity, OpenCode and Pi. Sonic gives them one place on your phone for threads, approvals and code review.'],
  ['Do I need Termux?', 'For Claude, Codex, Cursor, Antigravity and OpenCode, yes. Pi also works without it, using the tools that come with Sonic. You can switch in Settings.'],
  ['Does my code leave the phone?', 'Your files, thread history and tools stay on the phone. Prompts, relevant code and attachments go to the AI provider you choose.'],
  ['What can the agents access?', 'By default they edit files without asking, and ask before shell commands. Each thread has its own mode: Ask also stops at edits, Auto lets Claude judge each action, and Full access never asks. Commands aren’t sandboxed: they can reach your other projects, and with Termux, everything Termux can. Claude also runs your Claude hooks, including a project’s, without asking. Only work with code you trust.'],
  ['Will a task survive if I close the app?', 'Usually. Reopening Sonic reconnects you to the running task, and the phone stays awake while an agent works. Android can still stop the app, and a stopped task doesn’t continue by itself.'],
  ['What does it cost?', 'Sonic is free and open source under the MIT license. Your AI provider bills you for model use, and API usage can be charged separately from a subscription.'],
  ['What happens if I uninstall?', 'Projects and history kept inside Sonic are deleted, so export each project as a ZIP first. The ZIP leaves out Git history and node_modules. Projects in Termux stay in Termux.'],
]

const menu = [
  ['Agents', 'Section', '#agents'], ['Features', 'Section', '#features'], ['Routines', 'Section', '#routines'], ['Approvals', 'Section', '#approvals'], ['Terminal and usage', 'Section', '#tools'], ['Get Sonic', 'Section', '#install'], ['Questions', 'Section', '#questions'],
  ['Copy build commands', 'Action', () => navigator.clipboard.writeText(commands)],
  ['Documentation', 'GitHub', `${repo}#readme`], ['Source code', 'GitHub', repo], ['Termux', 'F-Droid', 'https://f-droid.org/packages/com.termux/'],
]

function App() {
  return <div id="top">
    <Icons />
    <header><div className="wrap"><Brand /><nav aria-label="Main"><a href="#agents">Agents</a><a href="#features">Features</a><a href="#routines">Routines</a><a href="#approvals">Approvals</a><a href="#questions">Questions</a><a href={`${repo}#readme`}>Docs</a></nav><Menu items={menu} /><a className="button small" href="#install">Get Sonic</a></div></header>
    <main>
      <Hero />
      <Agents />
      <HandOff />
      <Routines />
      <StepIn />
      <Finish />
      <More />
      <Install />
      <section className="wrap questions" id="questions">
        <h2>Questions</h2>
        <div>{questions.map(([q, a]) => <details key={q}><summary>{q}<Icon name="plus" /></summary><p>{a}</p></details>)}</div>
      </section>
    </main>
    <footer><div className="wrap"><Brand /><nav aria-label="Footer"><a href={`${repo}#readme`}>Docs</a><a href={`${repo}/blob/main/LICENSE`}>MIT license</a><a href={repo}>GitHub</a></nav></div></footer>
  </div>
}

createRoot(document.getElementById('root')).render(<App />)

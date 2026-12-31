import React from 'react'
import { createRoot } from 'react-dom/client'
import { Icon, Icons } from './app/preview.jsx'
import Hero from './hero.jsx'
import Story from './story.jsx'
import './style.css'

const repo = 'https://github.com/harsh-m-patil/sonic'

const Brand = () => <a className="brand" href="#top"><Icon name="mark" />Sonic</a>

const agents = [['claude', 'Claude'], ['codex', 'Codex'], ['cursor', 'Cursor'], ['antigravity', 'Antigravity'], ['opencode', 'OpenCode'], ['pi', 'Pi']]
const features = [
  ['Start', ['Dictation', 'Skills', 'File mentions', 'Images', 'Suggested replies', 'Reasoning levels']],
  ['Run', ['Subagents', 'Steering', 'Approval modes', 'Routines', 'Live thinking', 'Terminal']],
  ['Review', ['Code editor', 'Line comments', 'Git changes', 'Pull requests', 'Issues', 'Mockups']],
  ['Keep track', ['Inbox', 'Pin and snooze', 'Notifications', 'Plan limits', 'Tokens and cost', 'ZIP export']],
]

const questions = [
  ['Do I need Termux?', 'For Claude, Codex, Cursor, Antigravity and OpenCode, yes. Pi also works without it, using the tools that come with Sonic. You can switch in Settings.'],
  ['Does my code leave the phone?', 'Your files, thread history and tools stay on the phone. Prompts, relevant code and attachments go to the AI provider you choose. Dictation uses Android’s speech service, unless you download a language to use offline.'],
  ['What can the agents access?', 'By default they edit files without asking, and ask before shell commands. Each thread has its own mode: Ask also stops at edits, Auto lets Claude judge each action, and Full access never asks. Commands aren’t sandboxed: they can reach your other projects, and with Termux, everything Termux can. Claude also runs your Claude hooks, including a project’s, without asking. Only work with code you trust.'],
  ['Will a task survive if I close the app?', 'Usually. Reopening Sonic reconnects you to the running task, and the phone stays awake while an agent works. Android can still stop the app, and a stopped task doesn’t continue by itself.'],
  ['What does it cost?', 'Sonic is free and open source under the MIT license. Your AI provider bills you for model use, and API usage can be charged separately from a subscription.'],
  ['What happens if I uninstall?', 'Projects and history kept inside Sonic are deleted, so export each project as a ZIP first. The ZIP leaves out Git history and node_modules. Projects in Termux stay in Termux.'],
]

function App() {
  return <div id="top">
    <Icons />
    <header><div className="wrap"><Brand /><nav aria-label="Main"><a href="#features">Features</a><a href="#questions">Questions</a><a href={`${repo}#readme`}>Docs</a></nav><a className="button small" href="#install">Get Sonic</a></div></header>
    <main>
      <Hero repo={repo} />
      <Story />
      <section className="wrap" id="agents">
        <h2>Use the agents you already have</h2>
        <ul className="agents">{agents.map(([id, name]) => <li key={id}><Icon name={`harness-${id}`} />{name}</li>)}</ul>
      </section>
      <section className="wrap" id="features">
        <h2>Features</h2>
        <div className="features">{features.map(([name, items]) => <div key={name}><h3>{name}</h3><ul>{items.map(item => <li key={item}>{item}</li>)}</ul></div>)}</div>
      </section>
      <section className="wrap" id="install">
        <h2>Get Sonic</h2>
        <p>Free and open source, for ARM64 phones with Android 8 or later. To use agents other than Pi, connect <a href="https://f-droid.org/packages/com.termux/">Termux</a> by pasting one line.</p>
        <div className="actions"><a className="button" href={`${repo}/releases/latest/download/Sonic.apk`}>Download the APK</a><a className="button quiet" href={`${repo}/blob/main/BUILDING.md`}>Build it</a></div>
      </section>
      <section className="wrap" id="questions">
        <h2>Questions</h2>
        <div>{questions.map(([q, a]) => <details key={q}><summary>{q}<Icon name="plus" /></summary><p>{a}</p></details>)}</div>
      </section>
    </main>
    <footer><div className="wrap"><Brand /><nav aria-label="Footer"><a href={`${repo}#readme`}>Docs</a><a href={repo}>GitHub</a><a href={`${repo}/blob/main/LICENSE`}>MIT license</a></nav></div></footer>
  </div>
}

createRoot(document.getElementById('root')).render(<App />)

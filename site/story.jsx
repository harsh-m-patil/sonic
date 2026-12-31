import React from 'react'
import { Bar, Dictation, EditorScreen, Pull } from './app/preview.jsx'

// Each step: its name in links, what it says, and what the phone shows. The code and the pull request work.
const steps = [
  ['say', 'Say it', 'Talk, and the words land in your draft. It can work offline.', <><Bar title="New thread" note="Claude in portfolio" /><div className="body end"><Dictation /></div></>],
  ['fix', 'Fix it', 'Tap a line of code and tell the agent what’s wrong.', <EditorScreen />],
  ['ship', 'Ship it', 'Open a pull request, watch its checks and merge.', <><Bar title="Pull request #12" note="portfolio" /><div className="body"><Pull /></div></>],
]

export default () => <section className="story wrap" aria-label="How it works">
  {steps.map(([id, title, text, screen]) => <article key={id} id={id}>
    <div><h2>{title}</h2><p>{text}</p></div>
    <div className="screen scene">{screen}</div>
  </article>)}
</section>

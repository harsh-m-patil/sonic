// Markup captured from the running app (android/assets), trimmed to what each preview shows.
export const icon = (name, tone) => `<svg aria-hidden="true"${tone ? ` data-tone="${tone}"` : ''}><use href="#${name}"></use></svg>`
const logo = (id, name = '', badge = '') => `<div class="harness-icon harness-logo ${name}">${icon('harness-' + id)}${badge}</div>`

const thread = `<section id="chat">
  <header inert>
    <button id="menu" aria-label="Workspaces and threads">${icon('right')}</button>
    <div id="workspace"><b id="projectTitle">Dark mode toggle</b><div class="metadata"><i></i><span id="status"></span></div></div>
    <button id="more" aria-label="Thread options">${icon('moreIcon')}</button>
  </header>
  <main id="transcript"><div id="messages" aria-live="polite"></div><div class="activity-line"><div id="activity"><i></i><span id="activityLabel"></span></div></div></main>
  <footer>
    <section id="approval" aria-labelledby="approvalTitle">
      <small>Run this command?</small><h2 id="approvalTitle">Run the navbar tests</h2>
      <div class="output command-line"><pre class="code wrapped">npm test -- navbar</pre></div>
      <div class="approval-actions"><button id="deny" class="secondary" data-value="deny">Deny</button><button class="primary" data-value="once">Allow once</button></div>
      <button class="approval-all" data-value="task">Allow all commands for this task</button>
    </section>
    <div id="composer" data-mode="compact" inert>
      <textarea id="draft" rows="1" placeholder="Follow up…" aria-label="Message"></textarea>
      <button id="attachMenu" class="icon-btn" aria-label="Add attachment">${icon('plus')}</button>
      <button id="dictate" class="icon-btn" aria-label="Dictate message">${icon('mic')}</button>
      <button id="send" class="icon-btn" aria-label="Stop">${icon('stop')}</button>
    </div>
  </footer>
</section>`

const answer = (text, fresh = '') => `<div class="answer ${fresh}"><div class="markdown"><p>${text}</p></div><div class="author" inert><button aria-label="Copy reply">${icon('copy')}</button><time>Just now</time></div></div>`
const step = (state, image, text, fresh = '') => `<button class="tool ${fresh}" data-state="${state}" inert><span class="outcome">${icon(image)}</span><span>${text}</span>${icon('right')}</button>`

const states = { Running: ['runningIcon', 'working'], Review: ['promptIcon', 'review'], Finished: ['doneIcon', 'done'] }
const row = (harness, title, note, state, depth = 0, fresh = '') => `<button class="row ${fresh}" style="--depth:${depth}">${logo(harness, 'agent-mark', icon(...states[state]))}<span>${title}<small class="thread-details"><span>${note}</span><b class="thread-state">${state}</b></small></span></button>`

// The hero's thread: Claude hands out three tasks, waits for them, then asks before it opens a pull request.
const team = [['cursor', 'Build the toggle', 'Cursor'], ['codex', 'Review the code', 'Codex'], ['antigravity', 'Test every page', 'Antigravity']]
export function teamMessages(agents, phase) {
  const last = {
    ask: answer('Built, reviewed and tested. Ready to open a pull request.', 'fresh'),
    sending: step('running', 'runningIcon', 'Opening a pull request', 'fresh'),
    once: step('ok', 'check', 'Opened a pull request') + answer('Pull request #12 is open, and its checks are running.', 'fresh'),
    deny: step('fail', 'alert', 'Open a pull request') + answer('I didn’t push anything. The changes are on your phone.', 'fresh'),
  }[phase] || ''
  const cards = team.filter(([id]) => agents[id]).map(card => row(...card, agents[card[0]]))
  return `<div class="user-turn"><div class="user">Add a dark mode toggle. Get it reviewed and tested.</div></div>
    ${answer('I’ll split this between three agents.')}<div class="threads">${cards.join('')}</div>${last}`
}
export const teamThread = thread.replace('Dark mode toggle', 'Add a dark mode toggle').replace('Run the navbar tests', 'Open a pull request').replace('npm test -- navbar', 'gh pr create --fill')

// Just enough highlighting for the sample below, with the app's color names.
const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const token = /(?<comment>\/\/.*)|(?<string>"[^"]*"|`[^`]*`)|\b(?<keyword>import|from|export|default|async|function|const|return)\b|\b(?<number>\d+)\b|(?<title>(?<=<\/?)\w+|\w+(?=\())|(?<attr>\w+(?==[{"]))/g
function paint(text) {
  let html = '', at = 0
  for (const match of text.matchAll(token)) {
    const [name] = Object.entries(match.groups).find(([, value]) => value)
    html += `${escape(text.slice(at, match.index))}<span style="color:var(--hl-${name})">${escape(match[0])}</span>`
    at = match.index + match[0].length
  }
  return html + escape(text.slice(at))
}

// The code editor with changes showing. A number skips unchanged lines, as the app does.
const code = [
  ' import { Links } from "./Links"', '+import { useTheme, Toggle } from "./theme"', ' ', ' // Shown on every page.', ' const links = [', 6, ' ]', ' ',
  ' export function Navbar() {', '-  return <nav>', '+  const [dark, setDark] = useTheme()', '+', '+  return <nav className="bar">', '+    <Toggle on={dark} onChange={setDark} />',
  '     <Links items={links} />', '   </nav>', ' }',
]
const noted = 18
export const noteCard = text => `<div class="cm-note-box"><div class="cm-note">${escape(text)}</div></div>`
let number = 0
const lines = code.map(line => {
  if (typeof line === 'number') { number += line; return `<div class="cm-collapsedLines">${line} unchanged lines</div>` }
  const kind = line[0], text = paint(line.slice(1)) || ' '
  if (kind === '-') return `<div class="cm-deletedChunk"><div class="code-row"><span class="line-number"></span><code>${text}</code></div></div>`
  number++
  return `<div class="code-row${kind === '+' ? ' cm-changedLine' : ''}${number === noted ? ' cm-noted' : ''}" data-line="${number}"><button class="line-number" aria-label="Line ${number}">${number}</button><code>${text}</code></div>${number === noted ? noteCard('Add a label for screen readers.') : ''}`
}).join('')
const total = kind => code.filter(line => line[0] === kind).length
export const editor = `<section id="editor">
  <header inert><button id="editorBack" class="settings-back" aria-label="Close file">${icon('right')}</button><div class="editor-name"><b>Navbar.tsx</b><small><span class="plus">+${total('+')}</span><span class="minus">−${total('-')}</span><span class="editor-folder">src</span></small></div><button id="editorEdit">Edit</button></header>
  <div id="editorBody"><div class="code-rows">${lines}</div></div>
  <div id="annotate" role="group" aria-labelledby="noteLines" hidden>
    <div class="line"><b id="noteLines"></b><small>Tap a line number to select more</small><button id="noteClose" class="icon-btn" aria-label="Cancel comment">${icon('cross')}</button></div>
    <div class="note-entry"><textarea id="noteText" rows="1" maxlength="4000" placeholder="Add a comment…" aria-label="Comment"></textarea><button id="noteAdd">Add</button></div>
  </div>
  <div id="editorTools" inert><button id="editorPrevious" class="icon-btn" disabled>${icon('right')}</button><span id="editorPlace">1/2</span><button class="icon-btn">${icon('right')}</button><span class="spacer"></span><button class="icon-btn" aria-pressed="true">${icon('diffIcon')}</button><button class="icon-btn">${icon('wrap')}</button><button class="icon-btn">${icon('search')}</button><button id="editorComments">${icon('bubble')}<span>1</span></button></div>
</section>`


// Dictation in the composer, listening on the phone.
export const spoken = 'Rename the settings page, then fix the links that point to it'
export const dictation = `<div class="composer-fit"><div id="composer" class="dictating"><div class="dictation">
  <div class="dictation-words"><span id="heard"></span><span class="dictation-tail" id="tail"></span></div>
  <div class="dictation-strip"><button class="icon-btn dictation-cancel">${icon('cross')}</button><div class="dictation-wave">${'<i></i>'.repeat(24)}</div><span class="dictation-time">0:00</span><button class="dictation-stop">${icon('stop')}</button></div>
</div></div></div>`

// GitHub, with the app's own parts.
const mark = (tone, image) => `<span class="gh-mark" data-tone="${tone}">${icon(image)}</span>`
const stage = (tone, image, title, note = '') => `<div class="gh-step">${mark(tone, image)}<span class="gh-row-text"><b>${title}</b>${note && `<span class="gh-meta">${note}</span>`}</span></div>`
const commits = [['Add the dark mode toggle', '4be1c07', '14m ago'], ['Label it for screen readers', '9d20a5e', '6m ago']]
const checks = ['test', 'lint', 'build']
const pullViews = {
  Conversation: merged => `<div class="gh-timeline"><section class="gh-comment"><div class="gh-comment-top"><span class="gh-avatar" data-slot="1">Y</span><b>you</b><small>opened this · 5m ago</small></div>
      <article class="answer"><div class="markdown"><p>Adds a toggle to the navbar and remembers the choice. Closes #9.</p></div></article></section></div>
    <section class="gh-merge" data-tone="${merged ? 'merged' : 'open'}">${merged ? stage('merged', 'ghMerged', 'Merged by you', '2 commits into main · now') : stage('passed', 'doneIcon', 'All checks have passed', '3 of 3 passed') + stage('passed', 'doneIcon', 'No conflicts with the base branch') + '<div class="gh-merge-actions"><button class="gh-go" id="merge">Merge pull request</button></div>'}</section>`,
  Commits: () => `<section class="gh-card">${commits.map(([title, sha, time]) => `<div class="gh-row"><span class="gh-avatar" data-slot="1">Y</span><span class="gh-row-text"><b>${title}</b><span class="gh-meta">${sha} · you · ${time}</span></span><span class="gh-side">${mark('passed', 'doneIcon')}</span></div>`).join('')}</section>`,
  Checks: () => `<section class="gh-card">${checks.map(name => stage('passed', 'doneIcon', name, 'Passed')).join('')}</section>`,
}
const pullTabs = [['Conversation', ''], ['Commits', commits.length], ['Checks', checks.length]]
export const pull = (view, merged) => `<section id="repo"><div class="gh-body">
  <div class="gh-head"><h1>Add a dark mode toggle</h1><div class="gh-status"><span class="gh-pill" data-tone="${merged ? 'merged' : 'open'}">${icon(merged ? 'ghMerged' : 'ghPull')}${merged ? 'Merged' : 'Open'}</span><small class="gh-refs"><code>main</code> ← <code>dark-mode</code></small></div></div>
  <div class="gh-tabs" role="group" aria-label="Pull request">${pullTabs.map(([name, total]) => `<button data-tab="${name}" aria-pressed="${name === view}" class="${name === view ? 'selected' : ''}">${name}${total && `<span class="gh-count">${total}</span>`}</button>`).join('')}</div>
  ${pullViews[view](merged)}
</div></section>`

// The top of a screen: where you are, and what's going on there.
export const bar = (title, note) => `<div id="chat"><header><button id="menu">${icon('right')}</button><div id="workspace"><b id="projectTitle">${title}</b><div class="metadata"><i></i><span id="status">${note}</span></div></div><button id="more">${icon('moreIcon')}</button></header></div>`

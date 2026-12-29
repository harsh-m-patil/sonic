// Markup captured from the running app (android/assets), trimmed to what each preview shows.
export const icon = (name, tone) => `<svg aria-hidden="true"${tone ? ` data-tone="${tone}"` : ''}><use href="#${name}"></use></svg>`
const logo = (id, name = '', badge = '') => `<div class="harness-icon harness-logo ${name}">${icon('harness-' + id)}${badge}</div>`

export const thread = `<section id="chat">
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

export function messages(state) {
  const denied = state === 'deny', finished = denied || state === 'once' || state === 'task'
  const run = { ask: '', running: step('running', 'runningIcon', 'Running the navbar tests', 'fresh'), deny: step('fail', 'alert', 'Run the navbar tests') }[state] ?? step('ok', 'check', 'Ran the navbar tests')
  return `<div class="user-turn"><time>Just now</time><div class="user">Add a dark mode toggle to the navbar and test it.</div></div>
    ${answer('I’ll add a toggle and remember the choice between visits.')}
    ${step('ok', 'check', 'Explored 3 files, edited 2 files')}${run}
    ${finished ? answer(denied ? 'I skipped the tests because you denied the command. The edits are ready to review.' : 'The toggle works, and the tests pass.', 'fresh') : ''}`
}

const states = { Running: ['runningIcon', 'working'], Review: ['promptIcon', 'review'], Finished: ['doneIcon', 'done'] }
const tile = (id, title, note, [image, tone], total) => `<button id="${id}">${icon(image, tone)}<span>${title}</span><small>${note}</small><b>${total}</b></button>`
const row = (harness, title, note, state, depth = 0, fresh = '') => `<button class="row ${fresh}" style="--depth:${depth}">${logo(harness, 'agent-mark', icon(...states[state]))}<span>${title}<small class="thread-details"><span>${note}</span><b class="thread-state">${state}</b></small></span></button>`

// `state` is what the thread next to it is doing: Review, Running or Finished.
export const inbox = (state, fresh) => `<section id="projects"><main><div class="page">
  <header><button id="disconnect" class="settings-link">${icon('mark')}<span>Settings</span></button><span class="spacer"></span><button>${icon('search')}</button><button>${icon('terminal')}</button><button>${icon('addFolder')}</button></header>
  <h1>Inbox</h1>
  <div class="inbox-strip">
    ${tile('attention', 'Attention', 'Fix the contact form', ['bellIcon', 'attention'], 1)}
    ${tile('working', 'Working', state === 'Running' ? 'Add a dark mode toggle' : 'Import bank statements', states.Running, state === 'Running' ? 3 : 2)}
    ${state === 'Review' ? tile('inReview', 'Review', 'Add a dark mode toggle', states.Review, 1) : ''}
  </div>
  <div class="line group-title"><h2>Threads</h2><button id="allAgents">All <b>5</b>${icon('right')}</button></div>
  <div class="threads">${row('claude', 'Add a dark mode toggle', '~/portfolio', state, 0, fresh ? 'fresh' : '')}${row('cursor', 'Import bank statements', '~/expenses', 'Running')}${row('antigravity', 'Write the changelog', '~/portfolio', 'Running')}${row('opencode', 'Speed up the build', '~/expenses', 'Finished')}</div>
</div></main>
<footer><div id="quickComposer" class="line"><button class="icon-btn">${icon('plus')}</button><textarea id="quickDraft" rows="1" placeholder="Plan, ask, build…"></textarea><button class="icon-btn">${icon('mic')}</button></div></footer></section>`

// One delegation, step by step: the state of the parent and its three subagents.
export const runs = [
  ['Running', 'Running', 'Running', 'Running'],
  ['Running', 'Running', 'Running', 'Finished'],
  ['Running', 'Running', 'Review', 'Finished'],
  ['Running', 'Finished', 'Review', 'Finished'],
  ['Running', 'Finished', 'Running', 'Finished'],
  ['Finished', 'Finished', 'Finished', 'Finished'],
]
const family = [['claude', 'Plan the release', 'Claude'], ['cursor', 'Check the layout', 'Cursor'], ['codex', 'Review the tests', 'Codex'], ['pi', 'Read the docs', 'Pi Durable']]
export const familyRow = (i, state) => row(...family[i + 1], state)
const count = (states, state) => states.filter(s => s === state).length
export function familyNote([, ...children]) {
  return '3 subagents' + (count(children, 'Review') ? ` · ${count(children, 'Review')} to review` : count(children, 'Running') ? ` · ${count(children, 'Running')} running` : '')
}
export const familyTone = ([, ...children]) => count(children, 'Review') ? 'review' : count(children, 'Running') ? 'working' : 'done'
export const lineage = `<div id="chat">
  <header>
    <button id="menu">${icon('right')}</button>
    <div id="workspace"><b id="projectTitle">${family[0][1]}</b><div class="metadata"><i></i><span id="status"></span></div></div>
    <button id="lineage"><div class="agent-stack">${logo('cursor')}${logo('codex')}${logo('pi')}</div><i id="tone"></i></button>
    <button id="more">${icon('moreIcon')}</button>
  </header>
  <div id="family"><div id="familyCard"><p></p><div class="threads"></div></div></div>
</div>`

const option = (image, title, note, first) => `<button class="row" aria-selected="${!!first}">${icon(image)}<span>${title}<small>${note}</small></span></button>`
const suggestions = {
  '/': [['layers', 'model', 'Choose the harness, model and reasoning'], ['gauge', 'context', 'See what fills the context window'], ['branch', 'changes', 'Review Git changes'], ['branch', 'subagent', 'Start a linked thread for a task']],
  '$': [['starOn', 'code-review', 'Review the changes on this branch'], ['starOn', 'release-notes', 'Draft notes from merged work'], ['starOn', 'tdd', 'Write the failing test first'], ['starOn', 'writing', 'Edit copy to match the style guide']],
  '@': [['folder', 'src', 'portfolio'], ['file', 'Navbar.tsx', 'src'], ['file', 'theme.tsx', 'src'], ['file', 'package.json', 'portfolio']],
}
export const composer = sigil => `<div class="composer-fit"><div id="composer" data-mode="filled">
  <div id="suggest">${suggestions[sigil].map((c, i) => option(...c, !i)).join('')}</div>
  <textarea id="draft" rows="1">${sigil}</textarea>
  <button id="attachMenu" class="icon-btn">${icon('plus')}</button>
  <button id="model">${logo('claude')}<span>Claude Opus 5.6</span>${icon('down')}</button>
  <button id="access" class="icon-btn" data-mode="edits">${icon('edit')}</button>
  <button id="ring" class="icon-btn"><svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/><circle id="ringFill" cx="10" cy="10" r="8" pathLength="100" stroke-dasharray="35 100"/></svg></button><button id="dictate" class="icon-btn">${icon('mic')}</button><button id="send" class="icon-btn">${icon('up')}</button>
</div></div>`

// After a reply, the composer offers a next message. Taking it fills the draft.
export const followUp = 'Now test the saved theme'
export const suggestion = `<div class="suggestion-demo">
  ${answer('The toggle works, and the tests pass.')}
  <div class="composer-fit"><div id="composer">
    <textarea id="draft" rows="1" aria-label="Example message"></textarea>
    <button id="attachMenu" class="icon-btn" inert>${icon('plus')}</button>
    <button id="model" inert>${logo('claude')}<span>Claude Opus 5.6</span></button>
    <button id="access" class="icon-btn" data-mode="edits" inert>${icon('edit')}</button>
    <button id="dictate" class="icon-btn" inert>${icon('mic')}</button>
    <button id="send" class="icon-btn" inert>${icon('up')}</button>
    <button id="accept" class="icon-btn" aria-label="Use suggestion">${icon('insert')}</button>
  </div></div>
</div>`

// Approvals waiting in the Inbox, oldest first.
const asks = [
  ['claude', 'Add a dark mode toggle', 'portfolio', 'Run the navbar tests', 'npm test -- navbar'],
  ['codex', 'Import bank statements', 'expenses', 'Install the CSV parser', 'npm install csv-parse'],
  ['cursor', 'Write the changelog', 'portfolio', 'Push the branch', 'git push origin changelog'],
]
export const requests = asks.map(([harness, title, project, note, command]) => `<div class="request">
  <div class="row"><div class="harness-icon harness-logo agent-mark">${icon('harness-' + harness)}</div><span>${title}<small>${project} · ${note}</small></span></div>
  <div class="output command-line"><pre class="code wrapped">${command}</pre></div>
  <div class="swipe-hint"><span>← Deny</span><span>Allow once →</span></div>
  <b class="stamp" aria-hidden="true">Allow</b><b class="stamp" aria-hidden="true">Deny</b>
</div>`).join('')
export const answered = `<div class="answered"><p>All answered.</p><button class="secondary">Show them again</button></div>`

// The routine editor. preview.jsx fills in the stage as you type.
export const routine = `<div class="routine-demo">
  <div class="scroll routine-stage"></div>
  <div class="routine-box">
    <div class="routine-field"><div class="routine-mirror" aria-hidden="true"></div><textarea rows="2" maxlength="400" spellcheck="false" placeholder="Every weekday at 9am, summarize…" aria-label="Task and when to run it"></textarea></div>
    <div class="routine-bar" inert>
      <button class="routine-tool routine-when">${icon('clock')}<span></span></button>
      <button class="routine-tool routine-project">${icon('folder')}<span>portfolio</span></button>
      <button class="routine-tool">${logo('claude')}</button>
      <button class="routine-tool">${icon('shield')}</button>
      <button class="icon-btn routine-save">${icon('up')}</button>
    </div>
  </div>
</div>`
export const starter = text => `<button class="row" data-starter>${icon('insert')}<span>${text}</span></button>`

const modes = [
  ['ask', 'help', 'Ask', 'Asks before edits and commands.'],
  ['edits', 'edit', 'Accept edits', 'Edits files freely. Asks before commands.'],
  ['auto', 'settledIcon', 'Auto', 'Claude checks each action itself and blocks risky ones. It seldom asks.'],
  ['full', 'warningIcon', 'Full access', 'Never asks. Commands can reach everything Sonic can.'],
]
export const approvals = `<div class="access-list" role="group" aria-label="Example approval modes">${modes.map(([id, image, name, note]) => `<button class="row" data-value="${id}">${icon(image)}<span>${name}<small>${note}</small></span>${icon('check')}</button>`).join('')}</div>`

const facts = [['OS', 'Android 14 aarch64'], ['Kernel', '4.19.191+'], ['Uptime', '9 days, 14 hours, 6 mins'], ['Packages', '247 (dpkg)'], ['Shell', 'bash 5.3.20'], ['Memory', '5.41 GiB / 7.27 GiB (<i>74%</i>)'], ['Disk', '84.66 GiB / 106.01 GiB (<i>80%</i>)']]
const robot = String.raw`  ;,           ,;
   ';,.-----.,;'
  ,'           ',
 /    O     O    \
|                 |
'-----------------'`
const keys = ['Esc', '/', '-', 'Home', '↑', 'End', 'PgUp', 'Tab', 'Ctrl', 'Alt', '←', '↓', '→', 'PgDn']
export const terminal = `<section id="shell">
  <header><button id="shellBack" class="settings-back">${icon('right')}</button><b id="shellTitle">Home</b><button class="icon-btn">${icon('copy')}</button><button class="icon-btn">${icon('clipboard')}</button></header>
  <div id="shellScreen"><pre><u>~</u> $ fastfetch
<b>${robot}</b>
${facts.map(([name, value]) => `<b>${name.padEnd(8)}</b> ${value}`).join('\n')}
<u>~</u> $ <s> </s></pre></div>
  <div id="shellKeys">${keys.map(key => `<button>${key}</button>`).join('')}</div>
</section>`

// Example: a real week of tokens, in millions, projected to 30 days at the same pace. Pi, Claude, OpenCode.
const week = [[0, 0, 0], [0, 0, 0], [.4, 0, 0], [70.2, 0, 0], [.1, 22.7, 5.4], [0, 40, 0], [0, 68.8, 3.6]]
const shape = [[2, 5, 0], [0, 8, 1], [6, 3, 0], [0, 0, 0], [1, 4, 0], [9, 5, 1], [3, 9, 0], [0, 12, 2], [5, 6, 0], [0, 7, 1], [0, 0, 0], [2, 1, 0], [8, 6, 0], [1, 11, 2], [0, 9, 0], [7, 7, 1], [4, 3, 0], [0, 1, 0], [0, 0, 0], [3, 10, 1], [10, 4, 0], [2, 11, 2], [1, 6, 0]]
const sum = list => list.reduce((a, b) => a + b, 0)
const of = (list, i) => sum(list.map(day => day[i]))
const days = [...shape.map(day => day.map((n, i) => n / of(shape, i) * of(week, i) * 23 / 7)), ...week]
const agents = [['claude', 'Claude', 1, 214, 401.36], ['pi', 'Pi Durable', 0, 129, 254.26], ['opencode', 'OpenCode', 2, 17, 0]]
const tokens = n => `${+n.toFixed(n < 100 ? 1 : 0)}M`, money = n => `$${n.toFixed(2)}`
function spend(cost) {
  const show = cost ? money : tokens
  const rate = [0, 1, 2].map(i => cost ? agents.find(agent => agent[2] === i)[4] / of(days, i) : 1)
  const bars = days.map(day => day.map((n, i) => n * rate[i])), total = sum(bars.map(sum)), peak = Math.max(...bars.map(sum))
  return `<section class="usage-card"><b>${cost ? money(total) : tokens(total)}</b><p>${cost ? 'API-equivalent cost' : 'Tokens'} · 360 sessions</p>
    <div class="usage-top"><span>${show(peak)}</span></div>
    <div class="usage-plot">${bars.map(day => `<div>${sum(day) ? `<span style="height:${sum(day) / peak * 100}%">${day.map((n, i) => n ? `<i data-slot="${i + 1}" style="flex-grow:${n}"></i>` : '').reverse().join('')}</span>` : ''}</div>`).join('')}</div>
    <div class="usage-axis"><span>Nov 29</span><span>Today</span></div>
  </section>
  <div class="settings-group">${agents.map(([id, name, i, sessions, price]) => {
    const both = [tokens(of(days, i)), money(price)]
    return `<div class="row">${logo(id)}<span>${name}<small><i data-slot="${i + 1}"></i>${Math.round(of(bars, i) / total * 100)}% · ${sessions} sessions</small></span><span class="setting-value">${both[+cost]}<small>${both[+!cost]}${cost ? ' tokens' : ''}</small></span></div>`
  }).join('')}</div>`
}
// Example plans. Cursor and Pi can't report theirs.
const plans = [
  ['claude', 'Claude', 'Max', 2, [['5 hours', 34, 'Resets 6:40 PM'], ['7 days', 61, 'Resets Thu, Dec 31, 9:00 AM']]],
  ['opencode', 'OpenCode', 'Go', 3, [['5 hours', 12, 'Resets 8:15 PM'], ['7 days', 48, 'Resets Fri, Jan 1, 5:30 AM']]],
]
const limits = `<div class="settings-group">${plans.map(([id, name, plan, slot, rows]) => `<div class="limit-agent"><div class="row line">${logo(id)}<span>${name}<small>${plan}</small></span></div>${rows.map(([title, used, resets]) => `<div class="limit"><p><span>${title}</span><b>${used}% used</b></p><div class="limit-bar"><i data-slot="${slot}" style="width:${used}%"></i></div><small>${resets}</small></div>`).join('')}</div>`).join('')}</div>
  <p class="settings-note">Cursor and Pi Durable don’t share plan limits with Sonic.</p>`
export const usage = `<div class="settings-body usage-body">
  <div class="usage-choice" role="group" aria-label="Show">${['Tokens', 'Cost', 'Limits'].map(name => `<button data-value="${name}">${name}</button>`).join('')}</div>
  <div class="usage-views"><div data-view="Tokens">${spend(false)}</div><div data-view="Cost">${spend(true)}</div><div data-view="Limits">${limits}</div></div>
</div>`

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

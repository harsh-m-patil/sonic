// Markup captured from the running app (android/assets), trimmed to what each preview shows.
export const icon = (name, tone) => `<svg aria-hidden="true"${tone ? ` data-tone="${tone}"` : ''}><use href="#${name}"></use></svg>`
const logo = (id, name = '', badge = '') => `<div class="harness-icon harness-logo ${name}">${icon('harness-' + id)}${badge}</div>`

export const thread = `<section id="chat">
  <header inert>
    <button id="menu" aria-label="Workspaces and threads">${icon('right')}</button>
    <div id="workspace"><b id="projectTitle">Dark mode toggle</b><div class="metadata"><i></i><span id="status"></span></div></div>
    <button id="more" aria-label="Thread options">${icon('moreIcon')}</button>
  </header>
  <main id="transcript"><div id="messages" aria-live="polite"></div></main>
  <footer>
    <div class="line activity-line"><div id="activity"><i></i><span id="activityLabel"></span></div></div>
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
  <header><button id="disconnect" class="settings-link">${icon('mark')}<span>Settings</span></button><span class="spacer"></span><button>${icon('search')}</button><button>${icon('addFolder')}</button></header>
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
const family = [['claude', 'Plan the release', 'Claude'], ['cursor', 'Check the layout', 'Cursor'], ['antigravity', 'Review the tests', 'Antigravity'], ['pi', 'Read the docs', 'Pi Durable']]
export const familyRow = (i, state) => row(...family[i], state, i && 1)
export function familyNote([, ...children]) {
  const count = state => children.filter(s => s === state).length
  return '3 subagents' + (count('Review') ? ` · ${count('Review')} to review` : count('Running') ? ` · ${count('Running')} running` : '')
}
export const lineage = `<div data-view="lineage"><button id="lineage"><div class="agent-stack">${logo('cursor')}${logo('antigravity')}${logo('pi')}</div><span></span>${icon('right')}</button><div class="threads"></div></div>`

const option = (image, title, note, first) => `<button class="row" aria-selected="${!!first}">${icon(image)}<span>${title}<small>${note}</small></span></button>`
const suggestions = {
  '/': [['layers', 'model', 'Choose the harness, model and reasoning'], ['gauge', 'context', 'See what fills the context window'], ['branch', 'changes', 'Review Git changes'], ['branch', 'subagent', 'Start a linked thread for a task']],
  '$': [['starOn', 'code-review', 'Review the changes on this branch'], ['starOn', 'release-notes', 'Draft notes from merged work'], ['starOn', 'tdd', 'Write the failing test first'], ['starOn', 'writing', 'Edit copy to match the style guide']],
  '@': [['folder', 'src', 'portfolio'], ['file', 'Navbar.tsx', 'src'], ['file', 'theme.tsx', 'src'], ['file', 'package.json', 'portfolio']],
}
export const composer = sigil => `<div id="composer" data-mode="filled">
  <div id="suggest">${suggestions[sigil].map((c, i) => option(...c, !i)).join('')}</div>
  <textarea id="draft" rows="1">${sigil}</textarea>
  <button id="attachMenu" class="icon-btn">${icon('plus')}</button>
  <button id="model">${logo('claude')}<span>Claude Opus 5.6</span>${icon('down')}</button>
  <button id="ring" class="icon-btn"><svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/><circle id="ringFill" cx="10" cy="10" r="8" pathLength="100" stroke-dasharray="35 100"/></svg></button><button id="dictate" class="icon-btn">${icon('mic')}</button><button id="send" class="icon-btn">${icon('up')}</button>
</div>`

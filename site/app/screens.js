// Markup captured from the running app (android/assets), trimmed to what each preview shows.
const icon = (name, tone) => `<svg aria-hidden="true"${tone ? ` data-tone="${tone}"` : ''}><use href="#${name}"></use></svg>`

export const thread = `<section id="chat">
  <header inert>
    <button id="menu" aria-label="Workspaces and threads">${icon('right')}</button>
    <div id="workspace"><b id="projectTitle">Dark mode toggle</b><div class="metadata"><i></i><span id="status"></span></div></div>
    <button id="more" aria-label="Thread options">${icon('moreIcon')}</button>
  </header>
  <main id="transcript"><div id="messages" aria-live="polite"></div></main>
  <footer>
    <div class="line activity-line"><div id="activity"><i></i><span id="activityLabel"></span></div><button id="review">Review</button></div>
    <div id="composer" data-mode="compact" inert>
      <textarea id="draft" rows="1" placeholder="Follow up…" aria-label="Message"></textarea>
      <button id="attachMenu" class="icon-btn" aria-label="Add attachment">${icon('plus')}</button>
      <button id="dictate" class="icon-btn" aria-label="Dictate message">${icon('mic')}</button>
      <button id="send" class="icon-btn" aria-label="Stop">${icon('stop')}</button>
    </div>
  </footer>
</section>
<div id="veil" data-view="approval"><div id="shade"></div><div id="sheet" role="group" aria-labelledby="sheetTitle">
  <header id="grip"><button id="close" class="icon-btn sheet-close" aria-label="Close">${icon('cross')}</button><h2 id="sheetTitle">Run this command?</h2></header>
  <div id="content"><p>Dark mode toggle</p><p class="path">Projects/portfolio</p><pre class="command">npm test</pre>
    <p>Shell commands and file edits have the same access as Sonic. Only work with code you trust.</p>
    <button class="primary" data-value="once">Allow once</button><button class="secondary" data-value="task">Allow for task</button><button class="secondary danger" data-value="deny">Deny</button></div>
</div></div>`

const answer = text => `<div class="answer"><div class="markdown"><p>${text}</p></div><div class="author" inert><button aria-label="Copy reply">${icon('copy')}</button><time>Just now</time></div></div>`

export function messages(state) {
  const finished = state === 'once' || state === 'task' || state === 'deny'
  const count = finished ? '5 operations completed' : state === 'running' ? '4 of 5 operations completed' : '4 operations completed'
  return `<div class="user-turn"><time>Just now</time><div class="user">Add a dark mode toggle to the navbar and test it.</div><button inert aria-label="Copy message" class="user-copy">${icon('copy')}</button></div>
    ${answer('I’ll add a toggle and remember the choice between visits.')}
    <button class="operations" inert><span>${count}</span><small class="minus">${state === 'deny' ? '1 failed' : ''}</small>${icon('right')}</button>
    ${finished ? answer(state === 'deny' ? 'I skipped the tests because you denied the command. The edits are ready to review.' : 'The toggle works, and all 12 tests pass.') : ''}`
}

const folder = (name, total = '', image = 'projectIcon') => `<button class="row folder-row">${icon(image)}<span>${name}</span>${total && `<b class="folder-total">${total}</b>`}${icon('right')}</button>`

const statusIcons = { Running: ['runningIcon', 'working'], Review: ['promptIcon', 'review'], Finished: ['doneIcon', 'done'] }
const state = (id, title, note, status) => `<button id="${id}">${icon(...status)}<span>${title}</span><small>${note}</small><b>1</b></button>`
const agent = (title, note, state, depth) => `<button class="row" style="--depth:${depth}">${icon(...statusIcons[state])}<span>${title}<small class="thread-details"><span>${note}</span><b class="thread-state">${state}</b></small></span></button>`
const shelf = (image, name, total) => `<button class="section-head shelf">${icon(image)}<span>${name} <b>${total}</b></span>${icon('right')}</button>`

export const inbox = `<section id="projects"><main><div class="page">
  <header><button id="disconnect" class="settings-link">${icon('mark')}<span>Settings</span></button><span class="spacer"></span><button>${icon('search')}</button><button>${icon('addFolder')}</button></header>
  <h1>Inbox</h1>
  <div class="inbox-strip">
    ${state('attention', 'Attention', 'Fix the contact form', ['bellIcon', 'attention'])}
    ${state('working', 'Working', 'Import bank statements', statusIcons.Running)}
    ${state('inReview', 'Review', 'Add a dark mode toggle', statusIcons.Review)}
  </div>
  <div class="line group-title"><h2>Threads</h2><button id="allAgents">All <b>3</b>${icon('right')}</button></div>
  <div class="threads">${agent('Add a dark mode toggle', '~/portfolio', 'Review', 0)}${agent('Import bank statements', '~/expenses', 'Running', 0)}${agent('Fix the contact form', '~/portfolio', 'Finished', 0)}</div>
  ${shelf('moonIcon', 'Snoozed', 1)}${shelf('archive', 'Archived', 3)}
  <div class="line group-title"><h2>Projects</h2><button>${icon('addFolder')}</button></div>
  <div id="projectList">${folder('portfolio', '2')}${folder('expenses')}</div>
  <button id="newProject" class="row">${icon('plus')}New Project</button>
</div></main>
<footer><div id="quickComposer" class="line"><button class="icon-btn">${icon('plus')}</button><textarea id="quickDraft" rows="1" placeholder="Plan, ask, build…"></textarea><button class="icon-btn">${icon('mic')}</button></div></footer></section>`

export const lineage = `<div data-view="lineage"><button id="lineage">${icon('branch')}<span>3 subagents · 1 to review</span>${icon('right')}</button>
  <div class="threads">${agent('Plan the release', 'Root thread', 'Running', 0)}${agent('Check the UI', 'Subagent of Plan the release', 'Running', 1)}${agent('Review the tests', 'Subagent of Plan the release', 'Review', 1)}${agent('Read the docs', 'Subagent of Plan the release', 'Finished', 1)}</div></div>`

export const composer = `<div id="composer" data-mode="filled">
  <textarea id="draft" rows="2">Make the export button easier to find on small screens</textarea>
  <button id="attachMenu" class="icon-btn">${icon('plus')}</button>
  <button id="model"><div class="harness-icon harness-logo">${icon('harness-pi')}</div><span>Claude Opus 5.6</span>${icon('down')}</button>
  <button id="ring" class="icon-btn"><svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/><circle id="ringFill" cx="10" cy="10" r="8" pathLength="100" stroke-dasharray="35 100"/></svg></button><button id="dictate" class="icon-btn">${icon('mic')}</button><button id="send" class="icon-btn">${icon('up')}</button>
</div>`

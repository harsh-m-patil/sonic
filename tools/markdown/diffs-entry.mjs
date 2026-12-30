// All code the app shows: @pierre/diffs with its WebAssembly highlighter, colored by the app's
// own code theme. It draws files, diffs, conflicts and the editor.
import {CodeView, FileDiff, UnresolvedFile, getSharedHighlighter, parseDiffFromFile, parsePatchFiles, registerCustomTheme} from '@pierre/diffs';
import {Editor} from '@pierre/diffs/edit';
import {WorkerPoolManager} from '@pierre/diffs/worker';

// Colors here are names of the app's CSS variables. A code theme only sets some of them.
const color = name => ({color: 'hl-'+name}), ink = {color: 'code-ink'};
const cssVariables = {prefix: '--', defaults: {'code-ink': 'var(--ink)', 'code-bg': 'var(--bg)'}};
const theme = {name: 'sonic', appearance: 'dark', cssVariables, style: {
  background: 'code-bg', text: 'code-ink', 'editor.background': 'code-bg', 'editor.foreground': 'code-ink',
  syntax: {
    keyword: color('keyword'), boolean: color('keyword'), preproc: color('keyword'), 'constant.builtin': color('keyword'),
    string: color('string'), 'text.literal': color('string'), number: color('number'), constant: color('number'),
    function: color('title'), title: color('title'), tag: color('title'), selector: color('title'),
    type: color('built_in'), enum: color('built_in'), variant: color('built_in'), constructor: color('built_in'), namespace: color('built_in'),
    attribute: color('attr'), property: color('meta'), label: color('symbol'), link_text: color('section'), link_uri: color('section'),
    comment: {...color('comment'), font_style: 'italic'}, variable: ink, operator: ink, punctuation: ink, primary: ink, embedded: ink,
    emphasis: {...ink, font_style: 'italic'}, 'emphasis.strong': {...ink, font_weight: 600},
    // Added and removed lines in a ```diff block, in the diff views' green and red.
    'diff.plus': {color: 'gh-open'}, 'diff.minus': {color: 'gh-closed'}, 'diff.delta': color('attr')
  }}};
registerCustomTheme('sonic', async () => theme, 'zed');

const SIDE = {additions: 'new', deletions: 'old'}, toSide = side => side === 'old' ? 'deletions' : 'additions';
const mode = () => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
const live = new Set();
new MutationObserver(() => {for (const view of live) view.setThemeType(mode());}).observe(document.documentElement, {attributeFilter: ['data-theme']});

const base = {theme: {dark: 'sonic', light: 'sonic'}, preferredHighlighter: 'highlights', disableFileHeader: true, hunkSeparators: 'line-info',
  expansionLineCount: 20, lineHoverHighlight: 'disabled'};
// Large files and diffs are coloured on another thread. The WebView can't load a worker from the
// app's assets, so build-diffs.cjs packs its script into this bundle.
let pool;
function workers() {
  if (pool !== undefined || typeof Worker === 'undefined') return pool;
  try {
    const url = URL.createObjectURL(new Blob([SONIC_WORKER], {type: 'text/javascript'}));
    pool = new WorkerPoolManager({workerFactory: () => new Worker(url), poolSize: 1, mainThreadMaxCharacters: 20000},
      {theme: base.theme, preferredHighlighter: 'highlights'});
    // Without a worker, the views colour on this thread.
    pool.initialize().catch(() => {});
  } catch {pool = undefined;}
  return pool;
}
// Two columns once there is room for them, as on a tablet or an unfolded phone.
const WIDE = 840;
const look = ({split, wrap}) => ({diffStyle: split ? 'split' : 'unified', overflow: wrap ? 'wrap' : 'scroll', themeType: mode()});

// GitHub sends the hunks alone. The file's name is set afterwards, as a header would need it quoted.
export function readPatch({patch, name, old, status}) {
  const from = status === 'added' ? '/dev/null' : 'a/file', to = status === 'removed' ? '/dev/null' : 'b/file';
  const diff = parsePatchFiles(`diff --git a/file b/file\n--- ${from}\n+++ ${to}\n${patch}\n`, undefined, true)[0]?.files[0];
  if (!diff?.hunks.length) throw Error('This diff can’t be shown.');
  diff.name = name;
  if (old) diff.prevName = old;
  return diff;
}
const splitLines = text => text.match(/[^\n]*\n|[^\n]+$/g) || [];
const bare = line => line.replace(/\r?\n$/, '');
// The old file is the new one with every hunk undone, so only one has to be downloaded.
export function undoPatch(diff, after) {
  const lines = splitLines(after);
  for (const hunk of [...diff.hunks].reverse()) {
    const at = hunk.additionCount ? hunk.additionStart-1 : hunk.additionStart;
    const now = diff.additionLines.slice(hunk.additionLineIndex, hunk.additionLineIndex+hunk.additionCount);
    if (now.some((line, i) => bare(line) !== bare(lines[at+i] ?? '\0'))) throw Error('This file no longer matches its diff.');
    lines.splice(at, hunk.additionCount, ...diff.deletionLines.slice(hunk.deletionLineIndex, hunk.deletionLineIndex+hunk.deletionCount));
  }
  return lines.join('');
}

// One file's diff. `notes` are {side,line,...} and `drawNote` makes the element under that line.
// `load` fetches the whole new file, for the unchanged lines around a patch.
export function show({parent, diff, wrap = false, notes = [], drawNote, onLine, load}) {
  const marks = list => list.map(note => ({side: toSide(note.side), lineNumber: note.end || note.line, metadata: note}));
  let split = parent.clientWidth >= WIDE;
  const options = {...base, ...look({split, wrap}), renderAnnotation: ({metadata}) => drawNote(metadata),
    onLineClick: ({annotationSide, lineNumber, numberColumn}) => {
      // Selecting text to copy ends in a click too.
      if (onLine && (getSelection()?.isCollapsed ?? true)) onLine({side: SIDE[annotationSide], line: lineNumber}, numberColumn);
    },
    ...load && {loadDiffFiles: async () => {
      const after = await load(), before = undoPatch(diff, after);
      return {oldFile: {name: diff.prevName || diff.name, contents: before}, newFile: {name: diff.name, contents: after}};
    }}};
  const view = new FileDiff(options, workers());live.add(view);
  view.render({fileDiff: diff, containerWrapper: parent, lineAnnotations: marks(notes)});
  const paint = () => {view.setOptions({...options, ...look({split, wrap})});view.rerender();};
  const size = new ResizeObserver(() => {
    const wide = parent.clientWidth >= WIDE;
    if (parent.clientWidth && wide !== split) {split = wide;paint();}
  });
  size.observe(parent);
  return {
    setNotes(list) {view.setLineAnnotations(marks(list));view.rerender();},
    pick: lines => view.setSelectedLines(lines && {start: lines.line, end: lines.end, side: toSide(lines.side), endSide: toSide(lines.side)}, {notify: false}),
    setWrap(on) {wrap = on;paint();},
    destroy() {size.disconnect();live.delete(view);view.cleanUp();}
  };
}
function scroller(parent) {
  const box = document.createElement('div');box.className = 'diff-scroll';parent.append(box);return box;
}

// Code is coloured once the highlighter has loaded, without any of the diff components.
let highlighter = null, preparing = null;
export function prepare() {
  return preparing ||= getSharedHighlighter({themes: ['sonic'], langs: [], preferredHighlighter: 'highlights'})
    .then(loaded => {highlighter = loaded;}, error => {preparing = null;throw error;});
}
// Lines of {content, color, fontStyle}, or null until prepare() has finished.
export const tokens = (code, lang) => highlighter && highlighter.codeToTokens(code, {lang, theme: 'sonic'}).tokens;

let drawn = 0;
// One file to read, compare or edit, behind android/assets/editor.js. Only what is on screen is
// drawn. `before` is the committed text, `removed` shows a deleted file, and `line` is one to start at.
export function create({parent, body, base: before, name, removed = false, diff = false, editable = false, wrap = false, line,
  drawNote, onLine, onChange, onSave}) {
  const box = scroller(parent);
  let comparing = diff, editing = editable, text = body, picked = null, notes = [], version = 0, editor = null, wantsFocus = false;
  let lastLine = line, placed = false;
  let id, item, parsed = null;
  let split = parent.clientWidth >= WIDE;
  // A deleted file is its old text against nothing.
  const compare = () => parsed ||= parseDiffFromFile({name, contents: removed ? text : before ?? ''}, {name, contents: removed ? '' : text});
  const marks = () => notes.filter(note => item === 'diff' || note.side === 'new')
    .map(note => ({...item === 'diff' && {side: toSide(note.side)}, lineNumber: note.end, metadata: note}));
  const build = () => ({id, type: item, version, edit: editing, annotations: marks(),
    ...item === 'diff' ? {fileDiff: compare()} : {file: {name, contents: text, cacheKey: id+':'+version}}});
  const clicked = props => {
    // Selecting text to copy ends in a click too.
    if (getSelection()?.isCollapsed ?? true)
      onLine?.({side: removed ? 'old' : SIDE[props.annotationSide] || 'new', line: props.lineNumber}, props.numberColumn);
  };
  const options = () => ({...base, ...look({split, wrap}), layout: {paddingTop: 8, gap: 0, paddingBottom: Math.round(innerHeight*.4)},
    renderAnnotation: ({metadata}) => drawNote(metadata),
    // While typing, a tap places the cursor, so only the line numbers choose lines.
    onLineClick: props => {if (!editing) clicked(props);},
    onLineNumberClick: clicked,
    createEditor: (type, hooks, key) => editor = new Editor(type, {...hooks, onAttach(attached) {
      editor = attached;
      if (wantsFocus) {wantsFocus = false;place();}
    }}, key),
    onItemEditChange(event) {
      text = event.file.contents;parsed = null;
      // Comments keep to their lines while the text around them changes.
      for (const mark of event.lineAnnotations || []) {
        const size = mark.metadata.end-mark.metadata.line;
        mark.metadata.end = mark.lineNumber;mark.metadata.line = mark.lineNumber-size;
      }
      onChange?.();
    },
    onItemEditComplete: () => 'accept'
  });
  const view = new CodeView(options(), workers());
  view.setup(box);
  const show = () => {
    item = removed || comparing && before != null ? 'diff' : 'file';
    id = 'file'+ ++drawn;editor = null;parsed = null;placed = false;
    view.setItems([build()]);view.render(true);
  };
  const update = () => {version++;view.updateItem(build());};
  const restyle = () => {view.setOptions(options());view.render();};
  const select = () => view.setSelectedLines(picked && {id, range: {start: picked.line, end: picked.end,
    ...item === 'diff' && {side: toSide(picked.side), endSide: toSide(picked.side)}}}, {notify: false});
  const reveal = (at, side, align) => view.scrollTo({type: 'line', id, lineNumber: at, side: item === 'diff' ? side : undefined, align});
  show();
  const paint = {setThemeType: themeType => {view.setOptions({...options(), themeType});view.render();}};
  live.add(paint);
  // The comment bar and the keyboard take room. Keep the chosen lines above them.
  const size = new ResizeObserver(() => {
    const wide = parent.clientWidth >= WIDE;
    if (parent.clientWidth && wide !== split) {split = wide;restyle();}
    if (picked) reveal(picked.end, toSide(picked.side), 'nearest');
  });
  size.observe(box);
  if (line) reveal(line, 'deletions', 'center');
  const save = event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 's') {event.preventDefault();onSave?.();}
  };
  box.addEventListener('keydown', save);
  // The editor has no call for indenting, only its shortcuts.
  const press = (key, code) => () => editor && box.querySelector('diffs-container')?.shadowRoot.querySelector('[contenteditable=true]')
    ?.dispatchEvent(new KeyboardEvent('keydown', {key, code, ctrlKey: true, bubbles: true, cancelable: true, composed: true}));
  // Start typing where the reader was, not at the top of the file, and stay put after that.
  const place = () => {
    editor.focus({preventScroll: true, ...!placed && {lineNumber: lastLine || 'first-visible'}});placed = true;
  };
  const focus = () => {if (editor) place();else wantsFocus = true;};
  const lineList = value => value.split('\n');
  const changes = () => before == null && !removed ? [] : compare().hunks.flatMap(hunk => hunk.hunkContent.filter(part => part.type === 'change'));
  return {
    text: () => text,
    lines: (side, from, to) => lineList(side === 'old' && !removed ? before ?? '' : text).slice(from-1, to).join('\n'),
    // Where each comment is now, after edits.
    places: () => notes.filter(note => note.side !== 'old').map(({id, line, end}) => ({id, line, end})),
    stats: () => before == null ? null :
      changes().reduce((sum, part) => ({added: sum.added+part.additions, deleted: sum.deleted+part.deletions}), {added: 0, deleted: 0}),
    // The file without the change that these lines are part of, or null if they aren't in one.
    without({side, line, end}) {
      if (removed) return null;
      const [at, length] = side === 'old' ? ['deletionLineIndex', 'deletions'] : ['additionLineIndex', 'additions'];
      const part = changes().find(part => part[at] < end && line <= part[at]+part[length]), diff = part && compare();
      if (!part) return null;
      return [...diff.additionLines.slice(0, part.additionLineIndex), ...diff.deletionLines.slice(part.deletionLineIndex, part.deletionLineIndex+part.deletions),
        ...diff.additionLines.slice(part.additionLineIndex+part.additions)].join('');
    },
    // Copies, as their lines move while editing.
    setNotes(list) {notes = list.map(note => ({...note}));update();},
    pick(lines) {picked = lines;if (lines?.side === 'new') lastLine = lines.line;select();},
    setWrap(on) {wrap = on;restyle();},
    setEditable(on) {
      if (on === editing) return;
      editing = on;if (!on) {editor = null;wantsFocus = false;placed = false;}
      update();
    },
    // A diff and a file are different items, so switching starts a new one.
    setDiff(on) {
      if (on === comparing) return;
      comparing = on;show();select();
    },
    focus,
    undo() {editor?.undo();focus();}, redo() {editor?.redo();focus();},
    indent: press(']', 'BracketRight'), outdent: press('[', 'BracketLeft'),
    find() {if (view.isSearchOpen()) view.closeSearch();else view.openSearch({mode: editing ? 'replace' : 'find'});},
    get scroll() {return view.getScrollTop();},
    set scroll(top) {view.scrollTo({type: 'position', position: top});},
    destroy() {size.disconnect();live.delete(paint);box.removeEventListener('keydown', save);view.cleanUp();box.remove();}
  };
}

export const compare = ({name, old, before, after, removed}) =>
  parseDiffFromFile({name: old || name, contents: before}, {name, contents: removed ? '' : after});

// Every changed file in one list. A file is {key, name, old, diff}, or has a `message` in place
// of its diff. Only what is on screen is drawn, and Find covers all of it.
export function review({parent, files, wrap = false, drawNote, onLine, onOpen, load}) {
  const box = scroller(parent), batch = ++drawn, notes = new Map(), closed = new Set(), versions = new Map();
  let split = parent.clientWidth >= WIDE, at = 0, picked = null;
  const byId = new Map(files.map((file, i) => [batch+':'+i, file]));
  const ids = new Map([...byId].map(([id, file]) => [file.key, id]));
  const build = ([id, file]) => ({id, version: versions.get(id) || 0, collapsed: closed.has(id),
    annotations: (notes.get(file.key) || []).map(note => ({...file.diff && {side: toSide(note.side)}, lineNumber: note.end || note.line, metadata: note})),
    ...file.diff ? {type: 'diff', fileDiff: file.diff} : {type: 'file', file: {name: file.name, contents: file.message, cacheKey: id}}});
  const update = key => {
    const id = ids.get(key);
    if (id) {versions.set(id, (versions.get(id) || 0)+1);view.updateItem(build([id, byId.get(id)]));}
  };
  const control = (text, label, action) => {
    const button = document.createElement('button');
    button.className = 'diff-head-button';button.textContent = text;button.setAttribute('aria-label', label);
    button.onclick = event => {event.stopPropagation();action();};
    return button;
  };
  const options = () => ({...base, ...look({split, wrap}), disableFileHeader: false, stickyHeaders: true,
    layout: {paddingTop: 0, gap: 8, paddingBottom: Math.round(innerHeight*.4)},
    renderAnnotation: ({metadata}) => drawNote(metadata),
    renderHeaderPrefix(_, context) {
      const {id} = context.item, shut = closed.has(id);
      return control(shut ? '▸' : '▾', (shut ? 'Show ' : 'Hide ')+byId.get(id).name, () => {
        if (!closed.delete(id)) closed.add(id);
        update(byId.get(id).key);
      });
    },
    ...onOpen && {renderHeaderMetadata: (_, context) => control('Open', 'Open '+byId.get(context.item.id).name, () => onOpen(byId.get(context.item.id).key))},
    onLineClick(props, context) {
      const file = byId.get(context.item.id);
      if (file.diff && (getSelection()?.isCollapsed ?? true))
        onLine(file.key, {side: SIDE[props.annotationSide] || 'new', line: props.lineNumber}, props.numberColumn);
    },
    ...load && {loadDiffFiles: async diff => {
      const after = await load(files.find(file => file.name === diff.name).key), before = undoPatch(diff, after);
      return {oldFile: {name: diff.prevName || diff.name, contents: before}, newFile: {name: diff.name, contents: after}};
    }}});
  const view = new CodeView(options(), workers());
  view.setup(box);view.setItems([...byId].map(build));view.render(true);
  const restyle = () => {view.setOptions(options());view.render();};
  const paint = {setThemeType: themeType => {view.setOptions({...options(), themeType});view.render();}};
  live.add(paint);
  const size = new ResizeObserver(() => {
    const wide = parent.clientWidth >= WIDE;
    if (parent.clientWidth && wide !== split) {split = wide;restyle();}
  });
  size.observe(box);
  return {
    setNotes(key, list) {
      if (!list.length && !notes.has(key)) return;
      notes.set(key, list);update(key);
    },
    pick(key, lines) {
      picked = lines && {id: ids.get(key), range: {start: lines.line, end: lines.end, side: toSide(lines.side), endSide: toSide(lines.side)}};
      view.setSelectedLines(picked, {notify: false});
    },
    lines(key, side, from, to) {
      const diff = byId.get(ids.get(key))?.diff;
      if (!diff) return '';
      const [list, start, count, index] = side === 'old' ? [diff.deletionLines, 'deletionStart', 'deletionCount', 'deletionLineIndex'] :
        [diff.additionLines, 'additionStart', 'additionCount', 'additionLineIndex'];
      // A patch holds only its hunks, so a line number is found within one.
      if (!diff.isPartial) return list.slice(from-1, to).join('').replace(/\n$/, '');
      const hunk = diff.hunks.find(hunk => from >= hunk[start] && from < hunk[start]+hunk[count]);
      return hunk ? list.slice(hunk[index]+from-hunk[start], hunk[index]+to-hunk[start]+1).join('').replace(/\n$/, '') : '';
    },
    // Moves to the file before or after the one at the top, and says which that is.
    jump(step) {
      at = Math.max(0, Math.min(files.length-1, at+step));
      view.scrollTo({type: 'item', id: batch+':'+at, align: 'start'});
      return at;
    },
    onScroll: callback => view.subscribeToScroll(top => {
      let now = 0;
      for (let i = 0; i < files.length; i++) if (view.getTopForItem(batch+':'+i) <= top+8) now = i;
      if (now !== at) {at = now;callback(now);}
    }),
    find() {if (view.isSearchOpen()) view.closeSearch();else view.openSearch({mode: 'find', scope: 'all'});},
    setWrap(on) {wrap = on;restyle();},
    get scroll() {return view.getScrollTop();},
    set scroll(top) {view.scrollTo({type: 'position', position: top});},
    destroy() {size.disconnect();live.delete(paint);view.cleanUp();box.remove();}
  };
}

// A file Git left with conflict markers, with a choice above each conflict.
export const conflictsIn = body => (body.match(/^<{7}(?: .*)?\n(?:(?!<{7}|>{7}).*\n)*?={7}\n(?:(?!<{7}|>{7}).*\n)*?>{7}(?: .*)?$/gm) || []).length;
export function resolve({parent, body, name, wrap, onResolve}) {
  const box = scroller(parent);
  const options = {...base, ...look({wrap}), mergeConflictActionsType: 'default',
    // Sized for a finger.
    unsafeCSS: '[data-merge-conflict-actions-content]{gap:6px;padding-block:6px;flex-wrap:wrap}[data-merge-conflict-action]{min-height:40px;padding-inline:12px;border-radius:10px;color:inherit;background:var(--raised)}[data-merge-conflict-action-separator]{display:none}',
    onMergeConflictResolve(file) {const was = body;body = file.contents;onResolve(conflictsIn(body), was);}};
  const view = new UnresolvedFile(options);live.add(view);
  view.render({file: {name, contents: body}, containerWrapper: box});
  return {
    text: () => body, stats: () => null, places: () => [], setNotes() {}, pick() {}, setEditable() {},
    setWrap(on) {view.setOptions({...options, ...look({wrap: on})});view.rerender();},
    get scroll() {return box.scrollTop;},
    set scroll(top) {requestAnimationFrame(() => {box.scrollTop = top;});},
    destroy() {live.delete(view);view.cleanUp();box.remove();}
  };
}

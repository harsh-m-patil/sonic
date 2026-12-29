// The diff views behind android/assets/editor.js and github.js: @pierre/diffs with its
// WebAssembly highlighter, colored by the app's own code theme.
import {FileDiff, UnresolvedFile, parseDiffFromFile, parsePatchFiles, registerCustomTheme} from '@pierre/diffs';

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
    emphasis: {...ink, font_style: 'italic'}, 'emphasis.strong': {...ink, font_weight: 600}
  }}};
registerCustomTheme('sonic', async () => theme, 'zed');

// Past this a page of rows takes too long to build. CodeMirror only draws what is on screen.
const MAX_ROWS = 3000;
const SIDE = {additions: 'new', deletions: 'old'}, toSide = side => side === 'old' ? 'deletions' : 'additions';
const mode = () => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
const live = new Set();
new MutationObserver(() => {for (const view of live) view.setThemeType(mode());}).observe(document.documentElement, {attributeFilter: ['data-theme']});

const base = {theme: {dark: 'sonic', light: 'sonic'}, preferredHighlighter: 'highlights', disableFileHeader: true, hunkSeparators: 'line-info',
  expansionLineCount: 20, lineHoverHighlight: 'disabled'};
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
  const view = new FileDiff(options);live.add(view);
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

// Reads like the editor's own create(), for a file being compared but not edited.
// `line` is one to start at, in the old text. Null means the diff is too long for it.
export function create({parent, body, base: before, name, wrap, line, drawNote, onLine}) {
  const diff = parseDiffFromFile({name, contents: before}, {name, contents: body});
  if (diff.unifiedLineCount > MAX_ROWS) return null;
  const box = scroller(parent), texts = {old: before.split('\n'), new: body.split('\n')};
  let notes = [], picked = null;
  const view = show({parent: box, diff, wrap, drawNote, onLine}), changes = diff.hunks.flatMap(hunk => hunk.hunkContent.filter(part => part.type === 'change'));
  const reveal = ({side, line}, block) => [...box.querySelector('diffs-container')?.shadowRoot.querySelectorAll(`[data-line="${Number(line)}"]`) || []]
    .find(row => (row.dataset.lineType === 'change-deletion') === (side === 'old'))?.scrollIntoView({block});
  // The comment bar and the keyboard take room. Keep the chosen lines above them.
  const watch = new ResizeObserver(() => {if (picked) reveal({side: picked.side, line: picked.end}, 'nearest');});
  watch.observe(box);
  if (line) requestAnimationFrame(() => reveal({side: 'old', line}, 'center'));
  return {
    text: () => body,
    lines: (side, from, to) => texts[side === 'old' ? 'old' : 'new'].slice(from-1, to).join('\n'),
    places: () => notes.filter(note => note.side !== 'old').map(({id, line, end}) => ({id, line, end})),
    stats: () => changes.reduce((sum, part) => ({added: sum.added+part.additions, deleted: sum.deleted+part.deletions}), {added: 0, deleted: 0}),
    // The file without the change that these lines are part of, or null if they aren't in one.
    without({side, line, end}) {
      const [at, size] = side === 'old' ? ['deletionLineIndex', 'deletions'] : ['additionLineIndex', 'additions'];
      const part = changes.find(part => part[at] < end && line <= part[at]+part[size]);
      if (!part) return null;
      return [...diff.additionLines.slice(0, part.additionLineIndex), ...diff.deletionLines.slice(part.deletionLineIndex, part.deletionLineIndex+part.deletions),
        ...diff.additionLines.slice(part.additionLineIndex+part.additions)].join('');
    },
    setNotes(list) {notes = list;view.setNotes(list);},
    pick(lines) {picked = lines;view.pick(lines);},
    setWrap: view.setWrap,
    setEditable() {},
    get scroll() {return box.scrollTop;},
    set scroll(top) {requestAnimationFrame(() => {box.scrollTop = top;});},
    destroy() {watch.disconnect();view.destroy();box.remove();}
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

// The code editor behind android/assets/editor.js, which owns the page around it.
// Everything CodeMirror stays in here: the page only deals in text and line numbers.
import {Compartment, EditorState, StateEffect, StateField} from '@codemirror/state';
import {Decoration, EditorView, WidgetType, highlightActiveLine, highlightSpecialChars, keymap, lineNumbers} from '@codemirror/view';
import {defaultKeymap, history, historyKeymap, indentLess, indentMore, redo, undo} from '@codemirror/commands';
import {HighlightStyle, LanguageDescription, bracketMatching, indentOnInput, indentUnit, syntaxHighlighting} from '@codemirror/language';
import {languages} from '@codemirror/language-data';
import {closeSearchPanel, openSearchPanel, search, searchKeymap, searchPanelOpen} from '@codemirror/search';
import {getChunks, getOriginalDoc, unifiedMergeView} from '@codemirror/merge';
import {tags as t} from '@lezer/highlight';

const color = name => `var(--hl-${name})`;
const colors = HighlightStyle.define([
  {tag: [t.keyword, t.operatorKeyword, t.modifier, t.bool, t.null, t.self], color: color('keyword')},
  {tag: [t.string, t.special(t.string), t.regexp, t.character, t.inserted], color: color('string')},
  {tag: [t.number, t.unit, t.color, t.atom], color: color('number')},
  {tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.className), t.heading, t.tagName], color: color('title')},
  {tag: [t.typeName, t.className, t.namespace, t.standard(t.name)], color: color('built_in')},
  {tag: t.attributeName, color: color('attr')},
  {tag: t.propertyName, color: color('meta')},
  {tag: [t.deleted, t.invalid], color: color('symbol')},
  {tag: [t.comment, t.quote], color: color('comment'), fontStyle: 'italic'},
  {tag: [t.meta, t.processingInstruction], color: color('meta')},
  {tag: [t.link, t.url], color: color('section')},
  {tag: t.strong, fontWeight: 600}, {tag: t.emphasis, fontStyle: 'italic'}
]);

const showNotes = StateEffect.define(), pickLines = StateEffect.define();
const pickedLine = Decoration.line({class: 'cm-picked'}), notedLine = Decoration.line({class: 'cm-noted'}), removedLine = Decoration.line({class: 'cm-removed'});
const lineStart = (doc, n) => doc.line(Math.max(1, Math.min(doc.lines, n))).from;

class NoteCard extends WidgetType {
  constructor(note, open) {super();this.note = note;this.open = open;}
  eq(other) {return other.note.id === this.note.id && other.note.body === this.note.body;}
  toDOM() {
    const card = document.createElement('button');
    card.className = 'cm-note';card.textContent = this.note.body;
    card.setAttribute('aria-label', 'Edit comment: ' + this.note.body);
    card.onclick = () => this.open(this.note.id);
    // Margins aren't measured, and would move the line numbers out of step.
    const box = document.createElement('div');
    box.className = 'cm-note-box';box.append(card);return box;
  }
}

// Notes keep to their lines while the text around them changes.
function noteField({removed, onNote}) {
  function draw(state, notes, picked) {
    const marks = [], diff = getChunks(state), original = diff && getOriginalDoc(state);
    const lines = (deco, from, to) => {
      for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) marks.push(deco.range(state.doc.line(n).from));
    };
    for (const note of notes) {
      const widget = new NoteCard(note, onNote);
      if (note.side === 'old' && !removed) {
        if (!original || note.end > original.lines) continue;
        const at = original.line(note.end).from, chunk = diff.chunks.find(c => c.toA > c.fromA && c.fromA <= at && at <= c.endA);
        if (chunk) marks.push(Decoration.widget({widget, block: true, side: 0}).range(Math.min(chunk.fromB, state.doc.length)));
      } else {
        lines(notedLine, note.from, note.to);
        marks.push(Decoration.widget({widget, block: true, side: 1}).range(state.doc.lineAt(note.to).to));
      }
    }
    if (picked && (picked.side === 'new' || removed)) lines(pickedLine, picked.from, picked.to);
    return {notes, picked, diff: diff?.chunks, deco: Decoration.set(marks, true)};
  }
  const place = (state, item) => item && {...item, from: lineStart(state.doc, item.line), to: lineStart(state.doc, item.end)};
  return StateField.define({
    create: state => draw(state, [], null),
    update(value, tr) {
      let {notes, picked} = value, changed = tr.docChanged || value.diff !== getChunks(tr.state)?.chunks;
      if (tr.docChanged) {
        const move = item => item && {...item, from: tr.changes.mapPos(item.from, 1), to: tr.changes.mapPos(item.to, 1)};
        notes = notes.map(move);picked = move(picked);
      }
      for (const effect of tr.effects) {
        if (effect.is(showNotes)) {notes = effect.value.map(note => place(tr.state, note));changed = true;}
        if (effect.is(pickLines)) {picked = place(tr.state, effect.value);changed = true;}
      }
      return changed ? draw(tr.state, notes, picked) : value;
    },
    provide: field => EditorView.decorations.from(field, value => value.deco)
  });
}

function indentOf(text) {
  const found = /^(\t+| {2,8})\S/m.exec(text)?.[1] || '  ';
  return found[0] === '\t' ? '\t' : ' '.repeat(Math.min(found.length, 4));
}

// `base` is the committed text to compare with. `removed` shows a deleted file.
export async function create({parent, body, base, name, removed = false, diff = false, editable = false, wrap = false, line, onLine, onNote, onChange, onSave}) {
  const language = LanguageDescription.matchFilename(languages, name);
  const support = await language?.load().catch(() => null);
  const editing = new Compartment(), comparing = new Compartment(), wrapping = new Compartment();
  const field = noteField({removed, onNote});
  const editingSetup = on => [EditorView.editable.of(on), EditorState.readOnly.of(!on), on ? highlightActiveLine() : []];
  const diffSetup = on => on ? unifiedMergeView({original: base, mergeControls: false, allowInlineDiffs: false, highlightChanges: !!base,
    collapseUnchanged: {margin: 3, minSize: 6}, diffConfig: {scanLimit: 1000, timeout: 400}}) : [];
  const wrapSetup = on => on ? EditorView.lineWrapping : [];

  const view = new EditorView({parent, doc: body, extensions: [
    lineNumbers({domEventHandlers: {click: (view, block) => {
      onLine({side: removed ? 'old' : 'new', line: view.state.doc.lineAt(block.from).number}, true);return true;
    }}}),
    highlightSpecialChars(), history(), bracketMatching(), indentOnInput(), search({top: true}),
    syntaxHighlighting(colors), support || [], indentUnit.of(indentOf(body)), EditorState.tabSize.of(4),
    field, removed ? EditorView.decorations.of(view => {
      const marks = [];
      for (const {from, to} of view.visibleRanges) for (let at = from; at <= to;) {
        const row = view.state.doc.lineAt(at);marks.push(removedLine.range(row.from));at = row.to + 1;
      }
      return Decoration.set(marks, true);
    }) : [],
    keymap.of([{key: 'Mod-s', run: () => {onSave();return true;}}, {key: 'Tab', run: indentMore, shift: indentLess}, ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
    EditorView.contentAttributes.of({spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off', 'aria-label': name}),
    editing.of(editingSetup(editable)), comparing.of(diffSetup(diff)), wrapping.of(wrapSetup(wrap)),
    EditorView.updateListener.of(update => {if (update.docChanged) onChange();})
  ]});

  // While reading, a tap on a line chooses it. Widgets keep their events from
  // CodeMirror's own handlers, so listen on the page.
  view.contentDOM.addEventListener('click', event => {
    if (!view.state.readOnly || !(getSelection()?.isCollapsed ?? true)) return;
    const gone = event.target.closest?.('.cm-deletedLine');
    if (gone) {
      const chunkNode = gone.closest('.cm-deletedChunk'), at = view.posAtDOM(chunkNode);
      const chunk = getChunks(view.state)?.chunks.find(c => c.fromB === at);
      if (!chunk) return;
      const first = getOriginalDoc(view.state).lineAt(chunk.fromA).number;
      return onLine({side: 'old', line: first + [...chunkNode.querySelectorAll('.cm-deletedLine')].indexOf(gone)}, false);
    }
    const row = event.target.closest?.('.cm-line');
    if (row) onLine({side: removed ? 'old' : 'new', line: view.state.doc.lineAt(view.posAtDOM(row)).number}, false);
  });
  const reconfigure = (part, value) => view.dispatch({effects: part.reconfigure(value)});
  const run = command => () => {command(view);view.focus();};
  // The comment bar and the keyboard take room. Keep the chosen lines above them.
  const watch = new ResizeObserver(() => {
    const {picked} = view.state.field(field);
    if (picked && picked.side === (removed ? 'old' : 'new')) view.dispatch({effects: EditorView.scrollIntoView(picked.to, {y: 'nearest', yMargin: 24})});
  });
  watch.observe(parent);
  if (line) view.dispatch({effects: EditorView.scrollIntoView(lineStart(view.state.doc, line), {y: 'center'})});
  return {
    text: () => view.state.doc.toString(),
    lines: (side, from, to) => {
      const doc = side === 'old' && !removed ? getOriginalDoc(view.state) : view.state.doc;
      return doc.sliceString(lineStart(doc, from), doc.line(Math.min(to, doc.lines)).to);
    },
    // Where each note is now, after edits.
    places: () => view.state.field(field).notes.filter(note => note.side !== 'old').map(note => {
      const line = view.state.doc.lineAt(note.from).number, end = view.state.doc.lineAt(note.to).number;
      return {id: note.id, line, end};
    }),
    stats() {
      const chunks = getChunks(view.state)?.chunks, original = chunks && getOriginalDoc(view.state);
      if (!chunks) return null;
      const count = (doc, from, to, end) => to <= from ? 0 :
        doc.lineAt(end).number - doc.lineAt(from).number + (end === doc.length && doc.line(doc.lines).length === 0 ? 0 : 1);
      return chunks.reduce((sum, c) => ({added: sum.added + count(view.state.doc, c.fromB, c.toB, c.endB),
        deleted: sum.deleted + count(original, c.fromA, c.toA, c.endA)}), {added: 0, deleted: 0});
    },
    setNotes: notes => view.dispatch({effects: showNotes.of(notes)}),
    pick(lines) {
      for (const node of view.dom.querySelectorAll('.cm-deletedLine.cm-picked')) node.classList.remove('cm-picked');
      view.dispatch({effects: pickLines.of(lines)});
      if (!lines || lines.side !== 'old' || removed) return;
      const original = getOriginalDoc(view.state);
      for (const node of view.dom.querySelectorAll('.cm-deletedChunk')) {
        const chunk = getChunks(view.state).chunks.find(c => c.fromB === view.posAtDOM(node));
        if (!chunk) continue;
        const first = original.lineAt(chunk.fromA).number;
        node.querySelectorAll('.cm-deletedLine').forEach((row, i) => row.classList.toggle('cm-picked', first + i >= lines.line && first + i <= lines.end));
      }
    },
    setEditable(on) {
      // Start typing where the reader was, not at the top of the file.
      const top = view.lineBlockAtHeight(view.scrollDOM.scrollTop + 8).from, {picked} = view.state.field(field);
      view.dispatch({effects: editing.reconfigure(editingSetup(on)), ...on && !view.state.selection.main.head && {selection: {anchor: picked?.from ?? top}}});
    },
    setDiff: on => reconfigure(comparing, diffSetup(on)),
    setWrap: on => reconfigure(wrapping, wrapSetup(on)),
    focus: () => view.focus(),
    undo: run(undo), redo: run(redo), indent: run(indentMore), outdent: run(indentLess),
    find() {if (searchPanelOpen(view.state)) closeSearchPanel(view);else openSearchPanel(view);},
    get scroll() {return view.scrollDOM.scrollTop;},
    set scroll(top) {view.requestMeasure({read() {}, write: () => {view.scrollDOM.scrollTop = top;}});},
    destroy() {watch.disconnect();view.destroy();}
  };
}

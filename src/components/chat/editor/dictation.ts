/**
 * Words being spoken into a draft.
 *
 * They go in as they come, as real text, so they can be corrected while the
 * person is still speaking. `spoken-draft.ts` says where each one goes and
 * what the finished text may still change. This does it in the message box:
 * the caret stays with someone who's writing, the box follows the words as
 * they grow, and one undo afterwards takes back all that was said.
 *
 * A model that shows nothing until the end has no words to put in yet. A note
 * says they're coming, drawn where they'll be and never part of the draft.
 */
import type { Editor } from '@tiptap/core';
import { Extension } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { closeHistory } from '@tiptap/pm/history';
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { CHIP, draftChanged, hear, nextPlace, startSpeaking, unsay, type Draft, type Edit, type Spoken } from '@/lib/voice/spoken-draft';

interface Dictation {
  spoken: Spoken;
  note: HTMLElement;
  /** When the person last did anything in the box. */
  touchedAt: number;
}
const key = new PluginKey<Dictation | null>('dictation');

/** Someone who typed this recently is still typing, so their caret stays where it is. */
const TYPING_MS = 1_000;
/** Someone who did something this recently is reading where they are, so the box doesn't scroll away from it. */
const READING_MS = 3_000;

export const DictationExtension = Extension.create({
  name: 'dictation',
  addProseMirrorPlugins() {
    return [new Plugin<Dictation | null>({
      key,
      state: {
        init: () => null,
        apply(tr, dictation) {
          const change = tr.getMeta(key) as Dictation | null | undefined;
          if (change !== undefined) return change;
          if (!dictation || !(tr.docChanged || tr.selectionSet)) return dictation;
          if (!tr.docChanged) return { ...dictation, touchedAt: tr.time };
          const { mapping, doc } = tr;
          const spoken = draftChanged(dictation.spoken, { to: (at, side) => mapping.map(at, side), gone: (at) => mapping.mapResult(at).deletedAcross }, draftOf(tr.before), draftOf(doc), tr.time);
          return { ...dictation, touchedAt: tr.time, spoken: { ...spoken, place: textPlace(doc, spoken.place), typed: spoken.typed.map((on) => ({ ...on, at: textPlace(doc, on.at) })) } };
        },
      },
      props: {
        decorations(state) {
          const dictation = key.getState(state);
          // The same key keeps the same element, so a new note never redraws the draft or moves its caret.
          return dictation && DecorationSet.create(state.doc, [Decoration.widget(textPlace(state.doc, nextPlace(dictation.spoken)), () => dictation.note, { key: 'dictation', side: -1, ignoreSelection: true })]);
        },
      },
    })];
  },
});

const draftOf = (doc: Node): Draft => ({
  slice: (from, to) => doc.textBetween(Math.max(0, from), Math.min(to, doc.content.size), '\n', (node) => node.type.name === 'hardBreak' ? '\n' : CHIP),
});

/** The nearest place to there that text can go. */
function textPlace(doc: Node, at: number): number {
  const $at = doc.resolve(Math.min(at, doc.content.size));
  return $at.parent.isTextblock ? $at.pos : Selection.near($at, -1).to;
}

/** Marks the caret's place. A selection keeps its text: the words go after it. */
export function startDictation(editor: Editor): void {
  const note = editor.view.dom.ownerDocument.createElement('span');
  note.dataset.voiceNote = '';
  note.className = 'text-muted-foreground';
  left.delete(editor.view.dom);
  editor.view.dispatch(quietly(editor.state.tr).setMeta(key, { note, touchedAt: 0, spoken: startSpeaking(editor.state.selection.to) } satisfies Dictation));
}

export const isDictating = (editor: Editor): boolean => !!key.getState(editor.state);

/** Says at the words' place that they're on their way. For a recording that waited in another chat's box, that starts a new place. */
export function noteDictation(editor: Editor, text: string): void {
  if (text && !key.getState(editor.state)) startDictation(editor);
  const dictation = key.getState(editor.state);
  if (!dictation || dictation.note.textContent === text) return;
  const follow = following(editor, nextPlace(dictation.spoken));
  const before = draftOf(editor.state.doc).slice(nextPlace(dictation.spoken) - 1, nextPlace(dictation.spoken));
  dictation.note.textContent = text && (before && !/[\s([{“‘"']/u.test(before) ? ` ${text}` : text);
  follow(nextPlace(dictation.spoken), dictation.note);
}

/** All the words so far. `since`: the new ones were said after this, by the clock. */
export function showDictation(editor: Editor, text: string, since: number): void {
  if (!key.getState(editor.state)) startDictation(editor);
  readBox(editor);
  const dictation = key.getState(editor.state)!;
  const { state, view } = editor;
  const { spoken, edits, added } = hear(dictation.spoken, text, since, draftOf(state.doc));
  const tr = write(quietly(state.tr), edits);
  const { selection } = state;
  if (selection instanceof TextSelection) {
    // The caret goes along at the end of the words, until someone is writing there. A selection never takes in new ones.
    const along = selection.empty && added?.at === selection.head && Date.now() - dictation.spoken.typedAt > TYPING_MS && !choosing(state);
    const to = (at: number) => along ? added!.end : tr.mapping.map(at, -1);
    tr.setSelection(TextSelection.create(tr.doc, to(selection.anchor), to(selection.head)));
  }
  const follow = following(editor, nextPlace(dictation.spoken));
  view.dispatch(tr.setMeta(key, { ...dictation, spoken }));
  follow(spoken.place);
}

/** The finished text. True when anything was said. */
export function finishDictation(editor: Editor, text: string, since: number): boolean {
  if (!text.trim()) { endDictation(editor); return false; }
  noteDictation(editor, '');
  showDictation(editor, text, since);
  const { state, view } = editor;
  // What was said comes out and goes back in, before anything is drawn, so that one undo takes back all of it and nothing that was typed.
  const said = textIn(state.doc, unsay(key.getState(state)!.spoken, draftOf(state.doc)));
  if (!said.length || view.composing) { endDictation(editor); return true; }
  const without = quietly(state.tr).setMeta(key, null).setMeta('preventUpdate', true);
  for (const { from, to } of [...said].reverse()) without.delete(from, to);
  view.dispatch(without);
  const back = closeHistory(view.state.tr);
  for (const { from, to } of said) back.insert(from, state.doc.slice(from, to).content);
  view.dispatch(back.setSelection(Selection.fromJSON(back.doc, state.selection.toJSON())));
  return true;
}

/** Takes out what was said, with the corrections to it. Undo brings it back. */
export function discardDictation(editor: Editor): void {
  const dictation = key.getState(editor.state);
  if (!dictation) return;
  const { state, view } = editor;
  const tr = closeHistory(state.tr).setMeta(key, null);
  for (const { from, to } of textIn(state.doc, unsay(dictation.spoken, draftOf(state.doc))).reverse()) tr.delete(from, to);
  view.dispatch(tr);
}

/** The words so far stay as they are, and nothing more comes. Returns what was heard of them. */
export function endDictation(editor: Editor): string {
  const dictation = key.getState(editor.state);
  if (dictation) editor.view.dispatch(quietly(editor.state.tr).setMeta(key, null));
  return dictation?.spoken.heard ?? '';
}

/** The browser tells the editor about a click or a key a moment later. Words coming in between must not undo it. */
function readBox({ view }: Editor): void {
  const { domObserver } = view as EditorView & { domObserver?: { forceFlush(): void; flush(): void } };
  if (!view.hasFocus()) return;
  domObserver?.forceFlush();
  domObserver?.flush();
}

/** Undo is for what the person did, not for each word that came. */
const quietly = (tr: Transaction) => tr.setMeta('addToHistory', false);

/** From the end, so the places before each change stay where they were. */
function write(tr: Transaction, edits: Edit[]): Transaction {
  for (const { from, to, text } of [...edits].reverse()) {
    if (text) tr.replaceWith(from, to, tr.doc.type.schema.text(text)); else tr.delete(from, to);
  }
  return tr;
}

/** Only the text there. A file or a mention someone put between the words isn't something they said. */
function textIn(doc: Node, ranges: { from: number; to: number }[]): { from: number; to: number }[] {
  return ranges.flatMap(({ from, to }) => {
    const parts: { from: number; to: number }[] = [];
    doc.nodesBetween(from, to, (node, at) => { if (node.isText) parts.push({ from: Math.max(from, at), to: Math.min(to, at + node.nodeSize) }); });
    return parts;
  });
}

/** An `@` or `/` menu is open, and what's typed before the caret is its search. */
const choosing = (state: EditorState) => state.plugins.some((plugin) => { const menu = plugin.getState(state) as { active?: boolean; query?: unknown } | undefined; return menu?.active === true && 'query' in menu; });

/** Where the box was left after the last words. Still there, nobody scrolled, even if what they typed pushed the words further down. */
const left = new WeakMap<Element, number>();
/** Keeps the words in view as they grow past the bottom, unless the person scrolled up to read, or is writing further up. */
function following({ view }: Editor, place: number): (place: number, drawn?: Element) => void {
  const box = view.dom;
  const below = (at: number, drawn?: Element) => (drawn?.textContent ? drawn.getBoundingClientRect() : view.coordsAtPos(at)).bottom - box.getBoundingClientRect().bottom;
  const follows = below(place) <= 4 || left.get(box) === box.scrollTop;
  left.delete(box);
  return (at, drawn) => {
    if (!follows) return;
    const past = below(at, drawn);
    const busy = view.hasFocus() && view.state.selection.head !== at && Date.now() - (key.getState(view.state)?.touchedAt ?? 0) < READING_MS;
    if (past > 0 && !busy) box.scrollTop += past + 8;
    left.set(box, box.scrollTop);
  };
}

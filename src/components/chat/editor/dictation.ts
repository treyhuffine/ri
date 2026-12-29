/**
 * Words being spoken into a draft.
 *
 * While someone speaks, their words show at the place the caret was, drawn
 * beside the text rather than in it. So the draft being saved, sent or typed
 * in never holds words that can still change, and dropping them leaves no
 * trace. The place moves with whatever is typed around it, and typing at it
 * goes after the words. The finished text goes in there, once.
 */
import type { Editor } from '@tiptap/core';
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, Selection, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

interface Place { at: number; words: HTMLElement }
const key = new PluginKey<Place | null>('dictation');

export const DictationExtension = Extension.create({
  name: 'dictation',
  addProseMirrorPlugins() {
    return [new Plugin<Place | null>({
      key,
      state: {
        init: () => null,
        apply(tr, place) {
          const change = tr.getMeta(key) as Place | null | undefined;
          if (change !== undefined) return change;
          if (!place || !tr.docChanged) return place;
          const { pos, deletedAcross } = tr.mapping.mapResult(place.at, -1);
          // What was around it is gone (a recalled message, another draft): the end is the only place left.
          return { ...place, at: deletedAcross ? Selection.atEnd(tr.doc).from : pos };
        },
      },
      props: {
        decorations(state) {
          const place = key.getState(state);
          // The same key keeps the same element, so new words never redraw the draft or move its caret.
          return place && DecorationSet.create(state.doc, [Decoration.widget(textPlace(state, place.at), () => place.words, { key: 'dictation', side: -1, ignoreSelection: true })]);
        },
      },
    })];
  },
});

/** The nearest place to there that text can go. */
function textPlace(state: EditorState, at: number): number {
  const $at = state.doc.resolve(Math.min(at, state.doc.content.size));
  return $at.parent.isTextblock ? $at.pos : Selection.near($at).from;
}

/** Marks the caret's place. A selection keeps its text: the words go after it. */
export function startDictation(editor: Editor): void {
  const words = editor.view.dom.ownerDocument.createElement('span');
  words.dataset.voiceWords = '';
  words.className = 'text-muted-foreground';
  editor.view.dispatch(editor.state.tr.setMeta(key, { at: editor.state.selection.to, words } satisfies Place).setMeta('addToHistory', false));
}

export const isDictating = (editor: Editor): boolean => !!key.getState(editor.state);

/** All the words so far. For a recording that waited in another chat's box, that starts a new place. */
export function showDictation(editor: Editor, text: string): void {
  if (!key.getState(editor.state)) startDictation(editor);
  const place = key.getState(editor.state);
  if (!place || place.words.textContent === text) return;
  const { words } = place;
  const box = editor.view.dom;
  // Follow the words as they grow past the bottom, unless the person has scrolled up to read.
  const following = !words.textContent || words.getBoundingClientRect().bottom <= box.getBoundingClientRect().bottom + 4;
  const { before, after } = spaces(editor.state, textPlace(editor.state, place.at));
  words.textContent = text && before + text + after;
  const past = words.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom;
  if (following && past > 0) box.scrollTop += past + 8;
}

/** Puts the finished text in and ends it. True when there was somewhere to put it. */
export function finishDictation(editor: Editor, text: string): boolean {
  const place = key.getState(editor.state);
  const at = textPlace(editor.state, place?.at ?? editor.state.selection.to);
  const { before, after } = spaces(editor.state, at);
  const line = text.trim().replace(/\s*\n\s*/g, ' ');
  const tr = editor.state.tr.setMeta(key, null);
  if (line) tr.insertText(before + line + after, at).scrollIntoView();
  editor.view.dispatch(tr);
  return !!line;
}

/** Drops the words. The draft is as it was. */
export function cancelDictation(editor: Editor): void {
  if (key.getState(editor.state)) editor.view.dispatch(editor.state.tr.setMeta(key, null).setMeta('addToHistory', false));
}

/** What keeps spoken words apart from typed ones on either side. */
function spaces(state: EditorState, at: number): { before: string; after: string } {
  const { nodeBefore, nodeAfter } = state.doc.resolve(at);
  const left = nodeBefore && (nodeBefore.isText ? nodeBefore.text!.at(-1)! : 'chip');
  const right = nodeAfter && (nodeAfter.isText ? nodeAfter.text![0] : nodeAfter.type.name === 'hardBreak' ? ' ' : 'chip');
  return {
    before: left && nodeBefore?.type.name !== 'hardBreak' && !/[\s([{“‘"']$/u.test(left) ? ' ' : '',
    after: right && !/^[\s.,;:!?)\]}”’"']/u.test(right) ? ' ' : '',
  };
}

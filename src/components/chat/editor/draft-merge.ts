import type { Node } from '@tiptap/pm/model';
import { redoDepth, undoDepth } from '@tiptap/pm/history';
import { Selection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Transform } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import { changedParts } from '@/components/editor/changed-parts';

/**
 * The same chat in another window has the same unsent message. `base` is the
 * draft as both had it and `theirs` what the other window made of it. This
 * makes those changes here, around what only this window has: a file on its
 * way up, the place words are being spoken into, or a letter it just typed.
 */
export function mergeDraft(state: EditorState, base: Node, theirs: Node): Transaction {
  // Where each place in `base` is in this box: past what was typed here since, then past the files.
  const files = pendingFiles(state.doc);
  const bare = new Transform(state.doc);
  for (const { at, node } of [...files.values()].reverse()) bare.delete(at, at + node.nodeSize);
  const typed = new Transform(base);
  for (const { from, to, slice } of changedParts(base, bare.doc).reverse()) typed.replace(from, to, slice);
  const back = bare.mapping.invert();
  const here = (at: number, side: 1 | -1) => back.map(typed.mapping.map(at, side), side);

  const tr = state.tr;
  // From the end, so the places before each change stay where they were.
  for (const { from, to, slice } of changedParts(base, theirs).reverse()) {
    const start = here(from, 1);
    tr.replace(start, Math.max(start, here(to, -1)), slice);
  }
  // The other window can't see a file still on its way up, so removing the words around it doesn't remove the file.
  const left = pendingFiles(tr.doc);
  for (const [id, { node }] of files) if (!left.has(id)) tr.insert(Selection.atEnd(tr.doc).from, node);
  return tr.setMeta('addToHistory', false);
}

/**
 * Undo starts over once the box holds words that came from somewhere else.
 * Taking back an earlier edit takes everything between its ends, so undoing a
 * paste would remove what another window wrote in the middle of it.
 */
export function forgetUndo(view: EditorView): void {
  const { state } = view;
  if (!undoDepth(state) && !redoDepth(state)) return;
  // A plugin that's added again starts from nothing. The history one is known by its setting.
  const others = state.plugins.filter(plugin => plugin.spec.config?.newGroupDelay === undefined);
  view.updateState(state.reconfigure({ plugins: others }).reconfigure({ plugins: state.plugins }));
}

function pendingFiles(doc: Node): Map<string, { at: number; node: Node }> {
  const files = new Map<string, { at: number; node: Node }>();
  doc.descendants((node, at) => { if (node.attrs.pending === true) files.set(node.attrs.pendingId, { at, node }); });
  return files;
}

import { Schema, type Node } from '@tiptap/pm/model';
import { schema as basic } from '@tiptap/pm/schema-basic';
import { addListNodes } from '@tiptap/pm/schema-list';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { history, undo } from '@tiptap/pm/history';
import { describe, expect, it } from 'vitest';
import { changedParts } from './changed-parts';

const schema = new Schema({ nodes: addListNodes(basic.spec.nodes, 'paragraph block*', 'block'), marks: basic.spec.marks });
const p = (text: string) => schema.node('paragraph', null, text ? [schema.text(text)] : []);
const list = (...items: string[]) => schema.node('bullet_list', null, items.map(item => schema.node('list_item', null, [p(item)])));
const doc = (...blocks: Node[]) => schema.node('doc', null, blocks);

function show(state: EditorState, next: Node) {
  const tr = state.tr;
  for (const { from, to, slice } of changedParts(state.doc, next).reverse()) tr.replace(from, to, slice);
  return state.apply(tr.setMeta('addToHistory', false));
}
const caretAfter = (node: Node, text: string) => {
  let at = -1;
  node.descendants((child, pos) => { if (child.isText && child.text!.includes(text)) at = pos + child.text!.indexOf(text) + text.length; });
  return at;
};
function typed(node: Node, after: string, text: string) {
  let state = EditorState.create({ doc: node, plugins: [history()] });
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, caretAfter(node, after))));
  return state.apply(state.tr.insertText(text));
}

describe('changedParts', () => {
  it.each([
    ['paragraphs', doc(p('First'), p('Middle'), p('Last')), doc(p('First, new'), p('Middle typed'), p('Last, new'))],
    ['items of one list', doc(list('First', 'Middle', 'Last')), doc(list('First, new', 'Middle typed', 'Last, new'))],
    ['paragraphs, with one added and one removed', doc(p('First'), p('Middle'), p('Last')), doc(p('Zero'), p('First'), p('Middle typed'))],
  ])('leaves the caret and undo in the middle of %s changed on both sides', (_, before, after) => {
    const state = show(typed(before, 'Middle', ' typed'), after);
    expect(state.doc.eq(after)).toBe(true);
    expect(state.selection.from).toBe(caretAfter(after, 'Middle typed'));
    let undone = state;
    undo(state, tr => { undone = state.apply(tr); });
    expect(undone.doc.textContent).toBe(after.textContent.replace(' typed', ''));
  });

  it.each([
    ['paragraph and adds one after it', doc(p('Paint door')), doc(p('Paint red door today'), p('Buy brushes'))],
    ['paragraph and adds one before it', doc(p('Paint door')), doc(p('Buy brushes'), p('Paint red door today'))],
    ['item and adds one after it', doc(p('Work'), list('Paint door')), doc(p('Work'), list('Paint red door today', 'Buy brushes'))],
    ['paragraph, removes the next, and adds two', doc(p('Paint door'), p('Old')), doc(p('Paint red door today'), p('Buy brushes'), p('Call Sam'))],
  ])('leaves the caret and undo in place when someone changes the end of the %s', (_, before, after) => {
    const state = show(typed(before, 'Paint', ' red'), after);
    expect(state.doc.eq(after)).toBe(true);
    expect(state.selection.from).toBe(caretAfter(after, 'Paint red'));
    let undone = state;
    undo(state, tr => { undone = state.apply(tr); });
    expect(undone.doc.textContent).toBe(after.textContent.replace(' red', ''));
  });

  it.each([
    ['paragraph and adds one after it', doc(p('Paint door before the inspection')), doc(p('Paint red door once the new lock arrives'), p('Buy brushes'))],
    ['item and adds one after it', doc(p('Work'), list('Paint door before the inspection')), doc(p('Work'), list('Paint red door once the new lock arrives', 'Buy brushes'))],
  ])('leaves the caret and undo in place when someone rewrites most of the %s', (_, before, after) => {
    const state = show(typed(before, 'Paint', ' red'), after);
    expect(state.doc.eq(after)).toBe(true);
    expect(state.selection.from).toBe(caretAfter(after, 'Paint red'));
    let undone = state;
    undo(state, tr => { undone = state.apply(tr); });
    expect(undone.doc.textContent).toBe(after.textContent.replace(' red', ''));
  });

  it('changes only the words that differ in a paragraph', () => {
    const before = doc(p('Call home at six'));
    const parts = changedParts(before, doc(p('Call home tomorrow at six')));
    expect(parts).toHaveLength(1);
    expect(parts[0].to - parts[0].from).toBeLessThanOrEqual(2);
  });

  it('always arrives at the new text', () => {
    let seed = 7;
    const random = (below: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % below; };
    const words = ['', 'a', 'aa', 'ab', 'b', 'ba'];
    const block = () => {
      const word = words[random(words.length)];
      switch (random(5)) {
        case 0: return list(...Array.from({ length: 1 + random(3) }, () => words[random(words.length)]));
        case 1: return schema.node('heading', { level: 1 + random(2) }, word ? [schema.text(word)] : []);
        case 2: return schema.node('horizontal_rule');
        case 3: return schema.node('blockquote', null, [p(word), p(words[random(words.length)])]);
        default: return p(word);
      }
    };
    const any = () => doc(...Array.from({ length: 1 + random(5) }, block));
    for (let n = 0; n < 3000; n += 1) {
      const before = any(), after = any();
      expect(show(EditorState.create({ doc: before }), after).doc.toJSON()).toEqual(after.toJSON());
    }
  });
});

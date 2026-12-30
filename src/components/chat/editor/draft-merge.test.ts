import { Schema, type Node } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { history, undo } from '@tiptap/pm/history';
import { describe, expect, it } from 'vitest';
import { mergeDraft } from './draft-merge';

const schema = new Schema({ nodes: {
  doc: { content: 'paragraph+' },
  paragraph: { content: 'inline*' },
  text: { group: 'inline' },
  file: { group: 'inline', inline: true, atom: true, attrs: { pending: { default: false }, pendingId: { default: '' } } },
} });
/** A line of a draft. `<name>` is a file still on its way up. */
const p = (text: string) => schema.node('paragraph', null, text.split(/(<\w+>)/).filter(Boolean)
  .map(part => (part[0] === '<' ? schema.node('file', { pending: true, pendingId: part.slice(1, -1) }) : schema.text(part))));
const doc = (...lines: string[]) => schema.node('doc', null, (lines.length ? lines : ['']).map(p));
const read = (node: Node) => node.content.content.map(line => line.textBetween(0, line.content.size, '', leaf => `<${leaf.attrs.pendingId}>`));
const merged = (base: Node, here: Node, theirs: Node) => {
  const state = EditorState.create({ doc: here });
  return read(state.apply(mergeDraft(state, base, theirs)).doc);
};

describe('mergeDraft', () => {
  it('takes in what the other window typed around a file on its way up', () => {
    expect(merged(doc('Plan'), doc('Plan<a>'), doc('Plan', 'First this', 'Then that'))).toEqual(['Plan<a>', 'First this', 'Then that']);
    expect(merged(doc('Plan'), doc('<a>Plan<b>'), doc('The plan'))).toEqual(['<a>The plan<b>']);
    expect(merged(doc('Buy milk and eggs'), doc('Buy <a>milk and <b>eggs'), doc('Buy oat milk and brown eggs'))).toEqual(['Buy <a>oat milk and brown <b>eggs']);
    expect(merged(doc(), doc('<a>'), doc('Plan'))).toEqual(['<a>Plan']);
  });

  it('keeps only the file once the message was sent in the other window', () => {
    expect(merged(doc('Plan'), doc('Plan<a>'), doc())).toEqual(['<a>']);
    expect(merged(doc('Plan', 'First this'), doc('Plan', 'First<a> this'), doc())).toEqual(['<a>']);
    expect(merged(doc('Plan'), doc('Plan'), doc())).toEqual(['']);
  });

  it('keeps a letter typed here before the other window was heard', () => {
    expect(merged(doc('Plan'), doc('Plan!'), doc('Plan', 'More'))).toEqual(['Plan!', 'More']);
    expect(merged(doc('Plan'), doc('Plan!'), doc())).toEqual(['!']);
  });

  it('leaves the caret where it was, and undo to what was typed here', () => {
    let state = EditorState.create({ doc: doc('Plan'), plugins: [history()] });
    state = state.apply(state.tr.insertText(' it', 5));
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)));
    state = state.apply(mergeDraft(state, state.doc, doc('Plan it', 'From the other window')));
    expect(state.selection.from).toBe(3);
    undo(state, tr => { state = state.apply(tr); });
    expect(read(state.doc)).toEqual(['Plan', 'From the other window']);
    let sent = state.apply(mergeDraft(state, state.doc, doc()));
    undo(sent, tr => { sent = sent.apply(tr); });
    expect(read(sent.doc)).toEqual(['']);
  });
});

import { describe, expect, it } from 'vitest';
import { pastedLines, type PastedLink } from './pasted-links';

const chip = (link: PastedLink) => ({ type: 'chip', attrs: link });
const note = '[[note:019e47aa-cac5-7a63-a715-104ecff927ef]]';
const noteChip = { type: 'chip', attrs: { kind: 'note', id: '019e47aa-cac5-7a63-a715-104ecff927ef', homeId: null } };

describe('pasted task and note links', () => {
  it('stands a chip in for a link on its own', () => {
    expect(pastedLines(note, chip)).toEqual([[noteChip]]);
  });

  it('keeps the words and the lines around it', () => {
    expect(pastedLines(`Read ${note} first\r\n\r\nthen [[task:t1]].`, chip)).toEqual([
      [{ type: 'text', text: 'Read ' }, noteChip, { type: 'text', text: ' first' }],
      [],
      [{ type: 'text', text: 'then ' }, { type: 'chip', attrs: { kind: 'task', id: 't1', homeId: null } }, { type: 'text', text: '.' }],
    ]);
  });

  it('says which Home a link names', () => {
    expect(pastedLines('[[note:team-1/n1]]', chip)).toEqual([[{ type: 'chip', attrs: { kind: 'note', id: 'n1', homeId: 'team-1' } }]]);
  });

  it('leaves a paste alone when nothing in it is a task or note', () => {
    for (const text of ['', 'plain words', 'an [[array]] of [[things]]', '[[file:a.png]]', '[[scratchpad]]', '[[agent:ws]]', '[[area:team-1/a1]]', '[[note:]]']) {
      expect(pastedLines(text, chip)).toBeNull();
    }
  });

  it('leaves a link as text when the place it lands has no chip for it', () => {
    expect(pastedLines('[[note:team-1/n1]]', () => null)).toBeNull();
    expect(pastedLines(`${note} [[note:team-1/n1]]`, (link) => link.homeId ? null : chip(link))).toEqual([
      [noteChip, { type: 'text', text: ' ' }, { type: 'text', text: '[[note:team-1/n1]]' }],
    ]);
  });
});

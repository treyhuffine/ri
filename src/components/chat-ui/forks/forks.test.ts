import { describe, expect, it } from 'vitest';
import type { ChatEventDTO } from '@/lib/api/dto/chat-event';
import type { Attachment } from '@/db/types';
import { messageDraft } from './edited-draft';
import { forkableMessages } from './forkable';

const event = (id: string, source: string, more: Partial<ChatEventDTO> = {}) => ({ id, source, content: id, ...more }) as ChatEventDTO;
const forkable = (events: ChatEventDTO[], more: Partial<{ isRunning: boolean; reader: string | null }> = {}) =>
  Object.fromEntries(forkableMessages(events, { isRunning: false, reader: null, ...more }));

describe('which messages a chat can go back to', () => {
  const turns = [event('ask', 'user'), event('thinking out loud', 'agent'), event('ran', 'tool_call'), event('reply', 'agent'), event('ask 2', 'user'), event('reply 2', 'agent')];

  it('is the last reply before each message, and the person\'s own messages', () => {
    expect(forkable(turns)).toEqual({ ask: 'edit', reply: 'reply', 'ask 2': 'edit', 'reply 2': 'reply' });
  });

  it('leaves out a reply in the turn under way, and lets its message be changed', () => {
    expect(forkable(turns, { isRunning: true })).toEqual({ ask: 'edit', reply: 'reply', 'ask 2': 'edit' });
  });

  it('offers no edit of what nobody here typed', () => {
    expect(forkable([
      event('from a chat', 'user', { senderSessionId: 'other' }), event('a', 'agent'),
      event('from a schedule', 'user', { fromSchedule: { name: 'Mornings', triggerId: 't' } }), event('b', 'agent'),
      event('empty', 'user', { content: ' ' }), event('c', 'agent'),
    ])).toEqual({ a: 'reply', b: 'reply', c: 'reply' });
  });

  it('lets a member change only their own words, until someone else has written after them, and fork from any reply', () => {
    const mine = (id: string) => event(id, 'user', { authorMemberId: 'me' });
    const shared = [mine('first'), event('a', 'agent'), event('theirs', 'user', { authorMemberId: 'them' }), event('b', 'agent'), mine('second'), event('c', 'agent'), mine('third')];
    expect(forkable(shared, { reader: 'me' })).toEqual({ a: 'reply', b: 'reply', second: 'edit', c: 'reply', third: 'edit' });
    expect(forkable(shared, { reader: 'them' })).toEqual({ a: 'reply', b: 'reply', c: 'reply' });
  });
});

describe('a sent message back in the box', () => {
  const file: Attachment = { fileName: 'a.png', originalName: 'Week view.png', mimeType: 'image/png', size: 9, uploadedAt: '2026-01-01T00:00:00Z' };
  const inline = (content: string, attachments: Attachment[] = [], titles = new Map()) => messageDraft(content, attachments, titles).content[0]!.content as Array<Record<string, unknown>>;

  it('keeps lines, files and references where they were', () => {
    const content = inline('Look at [[file:a.png]] for [[task:t1]]\nand fix it', [file], new Map([['task:t1', { title: 'Late events', status: 'todo' }]]));
    expect(content.map((node) => node.type)).toEqual(['text', 'fileChip', 'text', 'entityChip', 'hardBreak', 'text']);
    expect(content[1]).toMatchObject({ attrs: { fileName: 'a.png', originalName: 'Week view.png', pending: false } });
    expect(content[3]).toMatchObject({ attrs: { kind: 'task', id: 't1', title: 'Late events', status: 'todo' } });
  });

  it('leaves a file the message no longer has as it was written, and names no reference it can\'t', () => {
    expect(inline('See [[file:gone.png]]')).toEqual([{ type: 'text', text: 'See ' }, { type: 'text', text: '[[file:gone.png]]' }]);
    expect(inline('[[note:n1]]')).toEqual([{ type: expect.any(String), attrs: { kind: 'note', id: 'n1', title: '', status: '' } }]);
    expect(messageDraft('', [], new Map())).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
  });
});

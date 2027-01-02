/** What a changed message takes out of a window's copy of the chat, however that window finds out. */
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it } from 'vitest';
import { CHAT_PAGE_SIZE } from '@/constants/chat';
import type { ChatEventDTO } from '@/lib/api/dto/chat-event';
import { chatEventsKey, chatPaginationKey, dropReplaced, mergeNewest } from './chat-edits';

const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
const row = (n: number, more: Partial<ChatEventDTO> = {}) => ({ id: `e${n}`, source: 'agent', createdAt: at(n), ...more }) as ChatEventDTO;
const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => row(from + i));
const ids = (events: ChatEventDTO[]) => events.map((event) => event.id);

describe('a window told about it', () => {
  let client: QueryClient;
  const load = (events: ChatEventDTO[]) => client.setQueryData(chatEventsKey('chat'), events);
  const left = () => ids(client.getQueryData<ChatEventDTO[]>(chatEventsKey('chat'))!);
  beforeEach(() => { client = new QueryClient(); });

  it('drops what it replaced, once', () => {
    load(rows(1, 6));
    dropReplaced(client, 'chat', { messageId: 'new', fromId: 'e4' });
    expect(left()).toEqual(['e1', 'e2', 'e3']);
    load([...rows(1, 3), row(7, { id: 'new' }), row(8)]);
    dropReplaced(client, 'chat', { messageId: 'new', fromId: 'e4' });
    expect(left()).toEqual(['e1', 'e2', 'e3', 'new', 'e8']);
  });

  it('drops everything when the message is further back than it has loaded, and nothing when nothing was replaced', () => {
    load(rows(5, 9));
    dropReplaced(client, 'chat', { messageId: 'new', fromId: null });
    expect(left()).toHaveLength(5);
    dropReplaced(client, 'chat', { messageId: 'new', fromId: 'e2' });
    expect(left()).toEqual([]);
  });

  it('still says there are older messages when few are left of a full page', () => {
    load(rows(1, CHAT_PAGE_SIZE));
    dropReplaced(client, 'chat', { messageId: 'new', fromId: 'e10' });
    expect(client.getQueryData(chatPaginationKey('chat'))).toEqual({ exhausted: false, more: true });
    client.setQueryData(chatPaginationKey('chat'), { exhausted: true });
    load(rows(1, CHAT_PAGE_SIZE));
    dropReplaced(client, 'chat', { messageId: 'new', fromId: 'e10' });
    expect(client.getQueryData(chatPaginationKey('chat'))).toEqual({ exhausted: true });
  });
});

describe('a window that reads the chat again', () => {
  const changed = (n: number) => row(n, { id: 'new', source: 'user', earlierVersion: 'version' });

  it('keeps older pages and what arrived since', () => {
    const fresh = rows(101, 100 + CHAT_PAGE_SIZE);
    expect(ids(mergeNewest(fresh, [...rows(50, 150), row(9_000)]))).toEqual(ids([...rows(50, 100), ...fresh, row(9_000)]));
  });

  it('leaves out what was replaced while it wasn\'t listening', () => {
    const fresh = [...rows(1, 3), changed(20), row(21)];
    expect(ids(mergeNewest(fresh, [...rows(1, 9), row(30)]))).toEqual(['e1', 'e2', 'e3', 'new', 'e21', 'e30']);
    // Its first message, so nothing it had is left.
    expect(ids(mergeNewest([changed(20), row(21)], rows(1, 9)))).toEqual(['new', 'e21']);
  });

  it('starts from what it read when too much came since to tell what was replaced', () => {
    const fresh = rows(5_000, 4_999 + CHAT_PAGE_SIZE);
    expect(ids(mergeNewest(fresh, rows(1, 9)))).toEqual(ids(fresh));
  });
});

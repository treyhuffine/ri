/** Going back to a message: what's sent, what the chat shows meanwhile, and that its words are never lost on the way. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ newChat: vi.fn(), sendMessage: vi.fn(), error: vi.fn(), storage: new Map<string, string>() }));
vi.mock('@/lib/api/sessions', () => ({ sessionsApi: { newChat: api.newChat, sendMessage: api.sendMessage } }));
vi.mock('sonner', () => ({ toast: Object.assign(() => {}, { error: api.error }) }));
vi.mock('@/lib/file-icons', () => ({ fileIconUrl: () => '', folderIconUrl: () => '', iconForFile: () => '', iconForFolder: () => '' }));

import { DRAFT_STORAGE_PREFIX } from '@/components/chat/editor/draft-storage';
import type { ChatEventDTO } from '@/lib/api/dto/chat-event';
import { chatEventsKey, pendingEditKey, pendingEditQuery, withPendingEdit, type PendingEdit } from '@/lib/query/chat-edits';
import { useForkChat } from './use-fork-chat';

const file = { fileName: 'a.txt', originalName: 'notes.txt', mimeType: 'text/plain', size: 4, uploadedAt: '2026-01-01T00:00:00Z' };
const message = { text: 'Try it in blue [[file:a.txt]]', attachments: [file] };
const DRAFT = `${DRAFT_STORAGE_PREFIX}edit:two`;
const row = (id: string, minute: number, more: Partial<ChatEventDTO> = {}) => ({ id, sessionId: 'chat', source: 'user', content: id, createdAt: `2026-01-01T00:0${minute}:00.000Z`, ...more }) as ChatEventDTO;
const open = vi.fn();
let client: QueryClient;

function forkChat() {
  const read = vi.fn<(hook: ReturnType<typeof useForkChat>) => void>();
  function Uses() { read(useForkChat('chat', open)); return null; }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Uses)));
  return read.mock.lastCall![0];
}
const cached = () => client.getQueryData<ChatEventDTO[]>(chatEventsKey('chat'))!;
/** What the chat shows, which is what's cached with the change drawn over it. */
const shown = () => withPendingEdit(cached(), client.getQueryData<PendingEdit>(pendingEditKey('chat'))).map((event) => event.content);

beforeEach(() => {
  vi.clearAllMocks();
  api.storage.clear();
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => api.storage.get(key) ?? null, setItem: (key: string, value: string) => api.storage.set(key, value), removeItem: (key: string) => api.storage.delete(key) } });
  client = new QueryClient();
  client.setQueryData(chatEventsKey('chat'), [row('one', 1), row('a', 2), row('two', 3), row('b', 4)]);
  api.storage.set(DRAFT, '{}');
  api.newChat.mockResolvedValue({ session: { id: 'fork', label: null } });
  api.sendMessage.mockImplementation(async (id: string, content: string, { eventId }: { eventId: string }) => row(eventId, 5, { content, earlierVersion: 'version' }));
});

describe('changing a message', () => {
  it('shows it in its new words at once, with nothing after it, and sends it in the same chat', async () => {
    let answer!: (sent: ChatEventDTO) => void;
    api.sendMessage.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const hook = forkChat();
    hook.edit({ id: 'two', sessionId: 'chat' }, message);
    expect(shown()).toEqual(['one', 'a', message.text]);
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalled());
    const [chatId, text, sent] = api.sendMessage.mock.lastCall!;
    expect([chatId, text]).toEqual(['chat', message.text]);
    expect(sent).toMatchObject({ attachments: [file], replaces: 'two', eventId: expect.any(String) });
    expect(api.newChat).not.toHaveBeenCalled();
    // Once is enough, and its words are kept until the home has them.
    hook.edit({ id: 'two', sessionId: 'chat' }, message);
    expect(api.storage.has(DRAFT)).toBe(true);

    answer(row(sent.eventId, 5, { content: message.text, earlierVersion: 'version' }));
    await vi.waitFor(() => expect(client.getQueryData(pendingEditKey('chat'))).toBeNull());
    expect(cached().map((event) => event.content)).toEqual(['one', 'a', message.text]);
    expect(cached().at(-1)).toMatchObject({ earlierVersion: 'version' });
    expect(api.storage.has(DRAFT)).toBe(false);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.error).not.toHaveBeenCalled();
  });

  it('puts the chat back as it was when it\'s refused, says why, and keeps the words', async () => {
    api.sendMessage.mockRejectedValue(new Error('The computer is offline.'));
    forkChat().edit({ id: 'two', sessionId: 'chat' }, message);
    await vi.waitFor(() => expect(api.error).toHaveBeenCalledWith("Couldn't change your message", { description: 'The computer is offline.' }));
    expect(shown()).toEqual(['one', 'a', 'two', 'b']);
    expect(api.storage.has(DRAFT)).toBe(true);
  });

  it('takes the change as made when only the answer to it was lost', async () => {
    api.sendMessage.mockImplementation(async (id: string, content: string, { eventId }: { eventId: string }) => {
      client.setQueryData(chatEventsKey('chat'), [row('one', 1), row('a', 2), row(eventId, 5, { content })]);
      throw new Error('The connection dropped.');
    });
    forkChat().edit({ id: 'two', sessionId: 'chat' }, message);
    await vi.waitFor(() => expect(api.storage.has(DRAFT)).toBe(false));
    expect(api.error).not.toHaveBeenCalled();
    expect(shown()).toEqual(['one', 'a', message.text]);
  });

  it('can be changed again straight away, with the chat on screen the whole time', async () => {
    const stop = new QueryObserver(client, pendingEditQuery('chat')).subscribe(() => { });
    forkChat().edit({ id: 'two', sessionId: 'chat' }, message);
    await vi.waitFor(() => expect(cached().map((event) => event.content)).toEqual(['one', 'a', message.text]));
    // Everything about the chat is read again now. The change that's over doesn't come back with it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.getQueryData(pendingEditKey('chat'))).toBeNull();
    forkChat().edit({ id: cached().at(-1)!.id, sessionId: 'chat' }, { text: 'Or in green', attachments: [] });
    await vi.waitFor(() => expect(cached().map((event) => event.content)).toEqual(['one', 'a', 'Or in green']));
    expect(api.sendMessage).toHaveBeenCalledTimes(2);
    stop();
  });

  it('leaves nothing of a fork\'s own when it changes a message the fork started with', async () => {
    forkChat().edit({ id: 'earlier', sessionId: 'original' }, message);
    expect(shown()).toEqual([message.text]);
    await vi.waitFor(() => expect(client.getQueryData(pendingEditKey('chat'))).toBeNull());
    expect(cached().map((event) => event.content)).toEqual([message.text]);
  });
});

it('forks from a reply in a new tab, with nothing said', async () => {
  forkChat().fork('one');
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith('fork'));
  expect(api.newChat).toHaveBeenCalledWith('chat', { fork: { eventId: 'one', edit: false } });
  expect(api.sendMessage).not.toHaveBeenCalled();
});

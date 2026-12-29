/** Sending a changed message in a new tab: what's sent where, and that its words are never lost on the way. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ newChat: vi.fn(), sendMessage: vi.fn(), error: vi.fn(), storage: new Map<string, string>() }));
vi.mock('@/lib/api/sessions', () => ({ sessionsApi: { newChat: api.newChat, sendMessage: api.sendMessage } }));
vi.mock('sonner', () => ({ toast: Object.assign(() => {}, { error: api.error }) }));
vi.mock('@/lib/file-icons', () => ({ fileIconUrl: () => '', folderIconUrl: () => '', iconForFile: () => '', iconForFolder: () => '' }));

import { DRAFT_STORAGE_PREFIX } from '@/components/chat/editor/draft-storage';
import { useForkChat } from './use-fork-chat';

const file = { fileName: 'a.txt', originalName: 'notes.txt', mimeType: 'text/plain', size: 4, uploadedAt: '2026-01-01T00:00:00Z' };
const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Try it in blue' }] }] };
const message = { text: 'Try it in blue [[file:a.txt]]', attachments: [file], draft: { doc } };
const open = vi.fn();

function forkChat() {
  const read = vi.fn<(hook: ReturnType<typeof useForkChat>) => void>();
  function Uses() { read(useForkChat('chat', open)); return null; }
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Uses)));
  return read.mock.lastCall![0];
}

beforeEach(() => {
  vi.clearAllMocks();
  api.storage.clear();
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => api.storage.get(key) ?? null, setItem: (key: string, value: string) => api.storage.set(key, value), removeItem: (key: string) => api.storage.delete(key) } });
  api.newChat.mockResolvedValue({ session: { id: 'fork', label: null } });
  api.sendMessage.mockResolvedValue({ id: 'sent' });
});

it('goes on from before the message, sends the changed one there, and only then shows the tab', async () => {
  const show = await forkChat().resend('two', message);
  expect(api.newChat).toHaveBeenCalledWith('chat', { fork: { eventId: 'two', edit: true } });
  expect(api.sendMessage).toHaveBeenCalledWith('fork', message.text, expect.objectContaining({ attachments: [file], eventId: expect.any(String) }));
  expect(open).not.toHaveBeenCalled();
  show!();
  expect(open).toHaveBeenCalledWith('fork');
  expect(api.storage.size).toBe(0);
  expect(api.error).not.toHaveBeenCalled();
});

it('makes no tab when the fork is refused, and says why', async () => {
  api.newChat.mockRejectedValue(new Error('This message was sent while Codex was still working.'));
  expect(await forkChat().resend('two', message)).toBeNull();
  expect(api.sendMessage).not.toHaveBeenCalled();
  expect(api.error).toHaveBeenCalledWith("Couldn't fork this chat", { description: 'This message was sent while Codex was still working.' });
});

it('leaves the message in the new tab\'s box when it can\'t be sent', async () => {
  api.sendMessage.mockRejectedValue(new Error('The computer is offline.'));
  const show = await forkChat().resend('two', message);
  expect(JSON.parse(api.storage.get(`${DRAFT_STORAGE_PREFIX}exec:fork`)!)).toEqual(doc);
  expect(api.error).toHaveBeenCalledWith("Couldn't send your message. It's in the new tab's box.", { description: 'The computer is offline.' });
  show!();
  expect(open).toHaveBeenCalledWith('fork');
});

it('forks from a reply with nothing said', async () => {
  forkChat().fork('one');
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith('fork'));
  expect(api.newChat).toHaveBeenCalledWith('chat', { fork: { eventId: 'one', edit: false } });
  expect(api.sendMessage).not.toHaveBeenCalled();
});

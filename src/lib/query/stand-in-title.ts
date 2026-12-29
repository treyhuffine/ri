import type { QueryClient } from '@tanstack/react-query';
import type { Attachment } from '@/db/types';
import { standInTitle, type TitledChat } from '@/lib/sessions/chat-title';
import { sessionKey } from './session-keys';

type ChatRow = TitledChat & { id: string; type?: string; executionId?: string | null };
type ChatRows = { sessions: ChatRow[] };

const RAIL = ['sessions', 'rail'];
const HISTORY = ['sessions', 'history'];
const tabsKey = (executionId: string) => ['execution', executionId, 'chats'];

/**
 * A message is going out: if the chat has no title, its header, its tab and
 * its row in the lists show the message in the title's place at once. The home
 * works out the same words from the saved message (`getStandInTitle`), so each
 * later read says the same until the title arrives. A chat that has a title,
 * or already shows an earlier message, is left alone.
 */
export function showStandInTitle(client: QueryClient, sessionId: string, content: string | null, attachments: readonly Attachment[] | null = []): void {
  const open = client.getQueryData<ChatRow>(sessionKey(sessionId));
  if (!open || open.label || open.standInTitle || open.type === 'coordinator') return;
  const text = standInTitle(content, attachments ?? []);
  if (text) setStandInTitle(client, open, text);
}

/** That message never reached the home, so it names nothing. An earlier one that did still does. */
export function clearStandInTitle(client: QueryClient, sessionId: string, content: string | null, attachments: readonly Attachment[] | null = []): void {
  const open = client.getQueryData<ChatRow>(sessionKey(sessionId));
  if (!open?.standInTitle || open.standInTitle !== standInTitle(content, attachments ?? [])) return;
  setStandInTitle(client, open, null);
  // The same words may have been sent before: the home knows.
  void client.invalidateQueries({ queryKey: sessionKey(sessionId), exact: true });
}

/**
 * Chats as the home just listed them, each keeping the message it shows for a
 * title here. A list asked for while the message was on its way comes back
 * without it, and would put "Untitled" there until the next read.
 */
export function keepStandInTitles<T extends ChatRow>(client: QueryClient, chats: T[]): T[] {
  return chats.map((chat) => {
    if (chat.label || chat.standInTitle) return chat;
    const shown = client.getQueryData<ChatRow>(sessionKey(chat.id))?.standInTitle;
    return shown ? { ...chat, standInTitle: shown } : chat;
  });
}

function setStandInTitle(client: QueryClient, chat: ChatRow, text: string | null): void {
  const patch = (row: ChatRow): ChatRow => (row.id === chat.id && !row.label ? { ...row, standInTitle: text } : row);
  const patchRows = (data: ChatRows | undefined) => data && { ...data, sessions: data.sessions.map(patch) };
  client.setQueryData<ChatRow>(sessionKey(chat.id), (row) => row && patch(row));
  client.setQueryData<ChatRows>(RAIL, patchRows);
  client.setQueriesData<ChatRows>({ queryKey: HISTORY }, patchRows);
  if (chat.executionId) client.setQueryData<ChatRows>(tabsKey(chat.executionId), patchRows);
}

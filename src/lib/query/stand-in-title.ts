import type { QueryClient } from '@tanstack/react-query';
import type { Attachment } from '@/db/types';
import type { SentMessage } from '@/lib/sessions/chat-message';
import { standInTitle, type TitledChat } from '@/lib/sessions/chat-title';
import { mapHistoryRows, type HistoryFeed } from './history-feed';
import { sessionKey } from './session-keys';

type ChatRow = TitledChat & { id: string; type?: string; executionId?: string | null; labelSource?: string | null };
type ChatRows = { sessions: ChatRow[] };
type StandIn = Pick<ChatRow, 'standInTitle' | 'titleOnItsWay'>;

const RAIL = ['sessions', 'rail'];
const HISTORY = ['sessions', 'history'];
const tabsKey = (executionId: string) => ['execution', executionId, 'chats'];

/**
 * A message is going out: if the chat has no title, its header, its tab and
 * its row in the lists show the message in the title's place at once, and
 * none of them can be renamed while Ri makes one. The home says the same from
 * the saved message (`getStandInTitle`, `title-progress.ts`), so each later
 * read agrees until the title arrives. An earlier message keeps its place,
 * and a chat that has a title is left alone. Says whether anything changed.
 */
export function showStandInTitle(client: QueryClient, sessionId: string, message: SentMessage, attachments: readonly Attachment[] | null = []): boolean {
  const open = client.getQueryData<ChatRow>(sessionKey(sessionId));
  if (!open || open.label || open.type === 'coordinator') return false;
  const text = open.standInTitle || standInTitle(message, attachments ?? []);
  // A name the person cleared is still theirs: Ri won't make another.
  const titleOnItsWay = open.labelSource !== 'manual';
  if (!text || (text === open.standInTitle && titleOnItsWay === (open.titleOnItsWay ?? false))) return false;
  patchStandIn(client, open, { standInTitle: text, titleOnItsWay });
  return true;
}

/** That message never reached the home, so it names nothing. An earlier one that did still does. */
export function clearStandInTitle(client: QueryClient, sessionId: string, message: SentMessage, attachments: readonly Attachment[] | null = []): void {
  const open = client.getQueryData<ChatRow>(sessionKey(sessionId));
  if (!open?.standInTitle) return;
  const mine = open.standInTitle === standInTitle(message, attachments ?? []);
  patchStandIn(client, open, { standInTitle: mine ? null : open.standInTitle, titleOnItsWay: false });
  // The same words may have been sent before, or an earlier message's title still be coming: the home knows.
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
    const shown = client.getQueryData<ChatRow>(sessionKey(chat.id));
    return shown?.standInTitle ? { ...chat, standInTitle: shown.standInTitle, titleOnItsWay: shown.titleOnItsWay } : chat;
  });
}

function patchStandIn(client: QueryClient, chat: ChatRow, standIn: StandIn): void {
  const patch = (row: ChatRow): ChatRow => (row.id === chat.id && !row.label ? { ...row, ...standIn } : row);
  const patchRows = (data: ChatRows | undefined) => data && { ...data, sessions: data.sessions.map(patch) };
  client.setQueryData<ChatRow>(sessionKey(chat.id), (row) => row && patch(row));
  client.setQueryData<ChatRows>(RAIL, patchRows);
  client.setQueriesData<HistoryFeed<ChatRows>>({ queryKey: HISTORY }, (feed) => feed && mapHistoryRows(feed, (rows: ChatRow[]) => rows.map(patch)));
  if (chat.executionId) client.setQueryData<ChatRows>(tabsKey(chat.executionId), patchRows);
}

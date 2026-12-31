/** The chats waiting on the person, for the deck's planner (docs/deck-chats.md). */
import type { ChatTurnStatus } from '@/lib/sessions/turn-status';
import { askingTab } from '@/lib/sessions/asking';
import { askPulls } from '@/lib/sessions/ask-pulls';
import { chatTitle } from '@/lib/sessions/chat-title';
import { listRailChats } from '@/lib/sessions/rail-chats';

export interface DeckAsk extends Pick<ChatTurnStatus, 'line' | 'effort' | 'unblocks'> {
  chatId: string;
  askedAt: string;
  agent: string | null;
  title: string;
}

/**
 * The asks Board's Needs you shows, by the same rule, newest first. One whose
 * pull requests are all merged or closed may have nothing left to do, so it's
 * left for the person to clear on Board. A chat stopped mid-turn on a question
 * has written no line yet, and Board has those first.
 */
export async function openAsks(): Promise<DeckAsk[]> {
  const { chats } = listRailChats(null, () => true, false);
  const asks = chats.flatMap((chat) => {
    const tab = askingTab(chat, chat.id, 'waiting');
    if (!tab?.turnStatus) return [];
    const { line, effort, unblocks, at } = tab.turnStatus;
    return [{ chatId: tab.id, askedAt: at, line, effort, unblocks, agent: chat.workspaceName ?? null, title: chatTitle(chat, { untitled: 'Untitled chat' }).text }];
  });
  const over = await Promise.all(asks.map((ask) => askPulls(ask.chatId).then((pulls) => pulls.over, () => false)));
  return asks.filter((_, at) => !over[at]).sort((a, b) => b.askedAt.localeCompare(a.askedAt));
}

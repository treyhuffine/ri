/**
 * Which chats have a title on its way, so nobody is offered to rename one
 * that's about to be named (docs/background-ai.md, "Until the title
 * arrives"). Naming runs beside the turn: a quick answer can finish first,
 * and a slow setup holds both, so whether the chat is working says nothing
 * about its title.
 *
 * In memory on purpose. A restart stops the work, so it must also end the
 * wait: a chat whose title never comes is the person's to name.
 */
import type { ChatSessionRecord } from '@/db/types';
import { isImportMirror } from '@/lib/import/mirror';
import { processState } from '@/lib/process-state';
import { publishSessionTitle } from '@/lib/realtime/bus';

/** The runner gives up at 70 seconds. The rest is a connected computer's round trip. */
export const TITLE_WAIT_MS = 90_000;

interface Wait {
  /** Its other tabs show this title too, so they hear when it's settled. */
  executionId: string | null;
  timer?: ReturnType<typeof setTimeout>;
}
type NamedChat = Pick<ChatSessionRecord, 'id' | 'executionId'>;
type Chat = NamedChat & Pick<ChatSessionRecord, 'label' | 'labelSource' | 'type' | 'surfaceKind' | 'externalSessionId' | 'rewoundTo'>;

const waiting = () => processState('titles-on-their-way', () => new Map<string, Wait>());

export function isTitleOnItsWay(sessionId: string): boolean {
  return waiting().has(sessionId);
}

/** Whether a message names this chat. Main chats stay unnamed, and a name a person gave or cleared is theirs. */
export function isNamedByMessage(chat: Omit<Chat, 'id' | 'executionId'>): boolean {
  return chat.label === null && chat.labelSource !== 'manual' && chat.type !== 'coordinator' && !isImportMirror(chat);
}

/**
 * A message to this chat was saved, so its title is on its way if a message
 * names it. Says whether this one started the wait: whoever did ends it
 * (`titleSettled`) if the message goes nowhere. No limit yet, since its
 * worktree may still be being made.
 */
export function titleOnItsWay(chat: Chat): boolean {
  if (!isNamedByMessage(chat) || waiting().has(chat.id)) return false;
  waiting().set(chat.id, { executionId: chat.executionId });
  return true;
}

/** Naming started, so the title comes within `TITLE_WAIT_MS` or not at all. */
export function titleStarted(chat: NamedChat): void {
  clearTimeout(waiting().get(chat.id)?.timer);
  const timer = setTimeout(() => titleSettled(chat.id), TITLE_WAIT_MS);
  timer.unref?.();
  waiting().set(chat.id, { executionId: chat.executionId, timer });
}

/** Its title came, or won't. Screens showing the chat read it again, unless the caller tells them. */
export function titleSettled(sessionId: string, { tell = true }: { tell?: boolean } = {}): void {
  const wait = waiting().get(sessionId);
  if (!wait) return;
  clearTimeout(wait.timer);
  waiting().delete(sessionId);
  if (tell) publishSessionTitle(sessionId, wait.executionId);
}

/**
 * The chat side of sharing a browser: the card that asks the person in, the
 * line that says they handed it back, and the note that wakes the agent.
 */
import { APP_NAME } from '@/constants/app';
import { getChatEventById, getChatSession, getWorkspace, insertChatEvent } from '@/lib/db/queries';
import { deliverableChat, wakeChat } from '@/lib/sessions/wake';
import type { BrowserRequest, HandBack, TabRef } from './control';
import { addressOf, openPages, openSessionOf, tabOf } from './runtime';
import { BROWSER_HANDED_BACK_EVENT, BROWSER_REQUEST_EVENT, browserRequestView, type BrowserHandedBackView, type BrowserRequestView } from './request-events';

/** What the person calls whoever is in this chat: its agent, or Ri for the main chat. */
export function agentName(chat: string): string {
  const workspaceId = getChatSession(chat)?.workspaceId;
  return (workspaceId && getWorkspace(workspaceId)?.name) || APP_NAME;
}

/** Put the card in the asking chat. Returns the request's id, or null when the chat can't show one. */
export function showBrowserRequest(chat: string, view: BrowserRequestView): string | null {
  if (!deliverableChat(chat)) return null;
  return insertChatEvent({
    sessionId: chat, role: 'system', source: 'system', content: BROWSER_REQUEST_EVENT,
    raw: { subtype: BROWSER_REQUEST_EVENT, ...view }, createdAt: new Date().toISOString(),
  })?.id ?? null;
}

/** The request a card stands for, so opening it after a restart still offers to hand back. */
export function readBrowserRequest(eventId: string): { chat: string; view: BrowserRequestView } | null {
  const row = getChatEventById(eventId);
  if (row?.source !== 'system' || row.content !== BROWSER_REQUEST_EVENT) return null;
  const view = browserRequestView(row.raw);
  return view ? { chat: row.sessionId, view } : null;
}

/** A chat that was told to leave a tab alone goes on in another, and a plain read shows it that one. */
function whichTab(chat: string, tab: TabRef): string {
  const session = openSessionOf(tab.profile);
  const pages = session ? openPages(session) : [];
  const index = pages.findIndex(page => tabOf(page).id === tab.id);
  if (!session || index < 0 || session.works.get(chat)?.page === pages[index]) return '';
  return ` It's tab ${index} in browser_tabs (${addressOf(session, pages[index])}). You've gone on in another one since, so select it first.`;
}

export function handBackNote(chat: string, how: HandBack, request: BrowserRequest | null, tab: TabRef): string {
  return noteOn(how, request) + whichTab(chat, tab);
}

function noteOn(how: HandBack, request: BrowserRequest | null): string {
  if (how === 'idle') {
    return 'The person was using your tab and has been away from it for a few minutes without handing it back. Read the page before you do anything: what they were doing, such as signing in, may not be finished. If it isn\'t finished, leave the page as it is and tell them what is still needed.';
  }
  return request
    ? `The person handed the tab back after you asked: "${request.reason}". Read the page again, check that it's done, and carry on.`
    : 'The person handed the tab back. The page may have changed, so read it again before you carry on.';
}

export function browserIsBack(chat: string, how: HandBack, request: BrowserRequest | null, tab: TabRef): void {
  if (!deliverableChat(chat)) return;
  const view: BrowserHandedBackView = { requestId: request?.id ?? null, how };
  insertChatEvent({
    sessionId: chat, role: 'system', source: 'system', content: BROWSER_HANDED_BACK_EVENT,
    raw: { subtype: BROWSER_HANDED_BACK_EVENT, ...view }, createdAt: new Date().toISOString(),
  });
  wakeChat(chat, handBackNote(chat, how, request, tab));
}

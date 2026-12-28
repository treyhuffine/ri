/**
 * The page a chat's agent is on, in pictures, wherever the chat goes. It only
 * looks: it never starts a browser, changes a page's size or brings a tab
 * forward, so an agent can't tell and neither can anyone using the Browser.
 */
import type { CDPSession, Page } from 'playwright-core';
import { isBlankPage } from './address';
import { isOpen, watchWork, workOf } from './runtime';
import type { BrowserPeek } from './viewer-contract';

/** An agent that did something this lately is still at it, for a chat that's opened in the middle. */
const RECENT_MS = 2 * 60_000;

interface Pictures { /** At least this long between two. */ everyMs: number; quality: number; maxWidth: number; maxHeight: number }
/** For a corner of the chat: enough to follow along, twice the size it's shown at. */
const SMALL: Pictures = { everyMs: 250, quality: 60, maxWidth: 576, maxHeight: 400 };

export interface ChatPicture extends BrowserPeek { /** Of the page, in its own pixels. */ width: number }
interface Look { page: Page; cdp: CDPSession; next: { data: string; width: number } | null; sent: number | null }

export const peekAtChat = (chat: string, authorize: () => void, signal?: AbortSignal) => picturesOf(chat, SMALL, authorize, signal);

/** Null when there's nothing to see: the agent hasn't browsed, or the browser closed. */
export async function* picturesOf(chat: string, { everyMs, ...size }: Pictures, authorize: () => void, signal?: AbortSignal): AsyncGenerator<ChatPicture | null> {
  let wake = () => {};
  const changed = () => wake();
  const stopWatching = watchWork(chat, changed);
  signal?.addEventListener('abort', changed, { once: true });
  let look: Look | null = null;
  let seen = false;
  let showing = false;

  const leave = () => {
    if (!look) return;
    look.page.off('close', changed);
    void look.cdp.detach().catch(() => {});
    look = null;
  };
  const start = async (page: Page): Promise<Look | null> => {
    const cdp = await page.context().newCDPSession(page).catch(() => null);
    if (!cdp) return null;
    const own: Look = { page, cdp, next: null, sent: null };
    cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => { own.next = { data, width: metadata.deviceWidth }; own.sent = sessionId; wake(); });
    page.on('close', changed);
    await cdp.send('Page.startScreencast', { format: 'jpeg', ...size }).catch(() => {});
    return own;
  };

  try {
    while (!signal?.aborted) {
      authorize();
      const idle = new Promise<void>(resolve => { wake = resolve; });
      const work = workOf(chat);
      const here = work && isOpen(work.session) && !work.page.isClosed() && (seen || work.step || Date.now() - work.at < RECENT_MS) ? work.page : null;
      if (look?.page !== here) leave();
      if (here) { seen = true; look ??= await start(here); }
      else if (showing) { showing = false; yield null; continue; }
      if (look?.next) {
        const { next, sent, cdp } = look;
        look.next = null;
        const { targetInfo } = await cdp.send('Target.getTargetInfo').catch(() => ({ targetInfo: null }));
        if (targetInfo && !isBlankPage(targetInfo.url)) { showing = true; yield { url: targetInfo.url, title: targetInfo.title, ...next }; }
        // Chromium sends the next one once this is answered.
        await new Promise(resolve => setTimeout(resolve, everyMs));
        if (sent !== null) void cdp.send('Page.screencastFrameAck', { sessionId: sent }).catch(() => {});
        continue;
      }
      await idle;
    }
  } finally {
    stopWatching();
    signal?.removeEventListener('abort', changed);
    leave();
  }
}

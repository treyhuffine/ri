/**
 * Sites that ask for a name and password in a box of the browser's own, such
 * as a staging site or a router. A browser without a window has no such box:
 * the page stays empty and nobody could say who they are. So Ri asks instead.
 */
import { randomUUID } from 'node:crypto';
import type { BrowserContext, Page, Response } from 'playwright-core';
import { processState } from '@/lib/process-state';

export interface PasswordBox { id: string; url: string; site: string; realm: string }
export interface SitePassword { username: string; password: string }

const boxes = processState('browser.password-boxes', () => new WeakMap<Page, PasswordBox>());

/** The box a page waits behind. */
export const passwordBoxOf = (page: Page): PasswordBox | null => boxes.get(page) ?? null;
export const closePasswordBox = (page: Page): void => { boxes.delete(page); };

/** The site's answer to being opened. Whether it asks who they are, or did until now. */
export function noticePasswordBox(page: Page, response: Response): boolean {
  const had = boxes.delete(page);
  const asks = response.status() === 401 ? response.headers()['www-authenticate'] ?? '' : '';
  if (!/\b(basic|digest)\b/i.test(asks)) return had;
  const url = response.url();
  boxes.set(page, { id: randomUUID(), url, site: new URL(url).host.replace(/^www\./, ''), realm: /realm="([^"]*)"/i.exec(asks)?.[1].trim() ?? '' });
  return true;
}

/** As it was typed. A lone % in a password isn't an escape, and what's around it still is. */
const plain = (part: string) => part.replace(/(%[\da-f]{2})+/gi, (escaped) => {
  try { return decodeURIComponent(escaped); } catch { return escaped; }
});

/** An address, and the name and password written in it. Left there, they'd show wherever the address does. */
export function withoutPassword(address: string): { url: string; as: SitePassword | null } {
  const url = new URL(address);
  if (!url.username && !url.password) return { url: address, as: null };
  const as = { username: plain(url.username), password: plain(url.password) };
  url.username = url.password = '';
  return { url: url.href, as };
}

/** Say who they are if the site at `url` asks while `open` opens it. The browser remembers that for the site until it closes. */
export async function signedInto<T>(context: BrowserContext, page: Page, url: string, { username, password }: SitePassword, open: () => Promise<T>): Promise<T> {
  const cdp = await context.newCDPSession(page);
  let said = false;
  cdp.on('Fetch.requestPaused', ({ requestId }) => void cdp.send('Fetch.continueRequest', { requestId }).catch(() => {}));
  cdp.on('Fetch.authRequired', ({ requestId, authChallenge }) => {
    // Once, and to nobody else. Asked again, it was wrong.
    const say = !said && authChallenge.source !== 'Proxy' && authChallenge.origin === new URL(url).origin;
    said ||= say;
    void cdp.send('Fetch.continueWithAuth', { requestId, authChallengeResponse: say ? { response: 'ProvideCredentials', username, password } : { response: 'CancelAuth' } }).catch(() => {});
  });
  try {
    await cdp.send('Fetch.enable', { handleAuthRequests: true, patterns: [{ urlPattern: '*', resourceType: 'Document' }] });
    return await open();
  } finally { void cdp.detach().catch(() => {}); }
}

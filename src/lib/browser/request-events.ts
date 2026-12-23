/**
 * What a chat shows when its agent needs the person in the browser, and when
 * they hand it back. System rows, so they survive a restart, with the few
 * fields the card needs. Client-safe: no server imports.
 */
export const BROWSER_REQUEST_EVENT = 'browser_request';
export const BROWSER_HANDED_BACK_EVENT = 'browser_handed_back';

export interface BrowserRequestView {
  profile: string;
  /** The agent whose browser it is, when it isn't the person's own. */
  workspaceId: string | null;
  reason: string;
  /** The site it's for, when a page was open: "northwind.com". */
  site: string | null;
  /** The tab it was asked about. It's gone once the browser has been closed, and then the site finds it. */
  tabId: string | null;
  /** It's to sign in, and that signs in every agent and the person's own browser. */
  everywhere: boolean;
}

export interface BrowserHandedBackView {
  requestId: string | null;
  how: 'done' | 'idle';
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);

export function browserRequestView(raw: unknown): BrowserRequestView | null {
  const value = raw as Partial<BrowserRequestView> | null;
  const profile = text(value?.profile);
  const reason = text(value?.reason);
  return profile && reason ? { profile, reason, workspaceId: text(value?.workspaceId), site: text(value?.site), tabId: text(value?.tabId), everywhere: value?.everywhere === true } : null;
}

export function browserHandedBackView(raw: unknown): BrowserHandedBackView {
  const value = raw as Partial<BrowserHandedBackView> | null;
  return { requestId: text(value?.requestId), how: value?.how === 'idle' ? 'idle' : 'done' };
}

export const asksToSignIn = (reason: string): boolean => /^(please\s+)?(sign|log)[\s-]?in(to)?\b/i.test(reason.trim());

/** "Planning needs you to sign in to Northwind", from a reason that starts with a verb as asked, or the reason as it is. */
export function needsYou(reason: string): string {
  const text = reason.trim().replace(/[.\s]+$/, '');
  return /^(accept|allow|approve|check|choose|complete|confirm|enter|fill|finish|log|pass|pay|pick|review|scan|select|sign|solve|type|verify)\b/i.test(text)
    ? `needs you to ${text[0].toLowerCase()}${text.slice(1)}`
    : `needs you: ${text}`;
}

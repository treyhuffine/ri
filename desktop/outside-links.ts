/**
 * What other apps ask Ri to open once it's the computer's browser: a link
 * clicked in Mail, or a page double-clicked in Finder. They open in the
 * person's own browser here, as new tabs, and never start anything else.
 *
 * Sign-in callbacks (`ri://`) are a separate path (`handleDeepLink`), and a
 * web link never takes it.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Chrome's own limit on a link is 2 MB, and nothing real comes close to this one. */
const MAX_LINK = 128 * 1024;
/** Kept while Ri starts or is away from its Home. */
const MAX_WAITING = 20;

/**
 * A web address, or null for anything else. One with a name and password in
 * it opens without them, as `https://your-bank.com@elsewhere.com` is how a link
 * hides where it goes.
 */
export function outsideLink(raw: string): string | null {
  if (raw.length > MAX_LINK || !/^https?:\/\//i.test(raw)) return null;
  try {
    const url = new URL(raw);
    url.username = '';
    url.password = '';
    return url.href;
  } catch { return null; }
}

/** A web page saved on this computer. macOS only lists a browser that opens them. */
export function outsidePage(file: string): string | null {
  return path.isAbsolute(file) && /\.(html?|xhtml)$/i.test(file) ? pathToFileURL(file).href : null;
}

export function createOutsideLinks({ open }: { /** False while there's nowhere to open one yet. */ open: (url: string) => boolean }) {
  let waiting: string[] = [];
  return {
    /** True when it was a link of this kind, opened or not. */
    receive(raw: string): boolean {
      const url = outsideLink(raw) ?? outsidePage(raw);
      if (!url) return false;
      if (!open(url)) waiting = [...waiting, url].slice(-MAX_WAITING);
      return true;
    },
    /** There's somewhere to open them now. */
    flush(): void {
      const links = waiting;
      waiting = links.filter(url => !open(url));
    },
  };
}

/** Links in what a second launch was given. Windows and Linux start Ri again for each one. */
export const linksIn = (argv: readonly string[]): string[] => argv.slice(1).filter(arg => /^(ri|https?):\/\//i.test(arg));

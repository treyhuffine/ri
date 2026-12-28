/** What a person typed in the address bar, as somewhere to go. Client-safe. */
import { ActionError } from '@/lib/actions/types';
import { isBlockedHost } from './confine';

/** New tabs, in the words of each browser. There's nothing to show or remember about them. */
export function isBlankPage(url: string): boolean {
  return url === '' || url.startsWith('about:blank') || /^(chrome|brave|edge|vivaldi):\/\/(newtab|new-tab-page)/.test(url);
}

/** Look for these words, even when they'd pass for an address. */
export const searchAddress = (words: string) => `https://www.google.com/search?q=${encodeURIComponent(words)}`;

/**
 * A web address, or a search for anything else. A person may open what runs on
 * their own computer or network. An agent may not (confine.ts).
 */
export function browserAddress(input: string): string {
  const value = input.trim();
  const scheme = /^([a-z][a-z\d+.-]*):(\/\/)?/i.exec(value);
  if (scheme && (scheme[2] || !/^[^/]*:\d+(\/|$)/.test(value))) {
    const name = scheme[1].toLowerCase();
    if (name === 'http' || name === 'https') {
      if (URL.canParse(value)) return new URL(value).href;
      throw new ActionError('invalid_params', 'That address isn\'t complete.');
    }
    if (scheme[2] || ['javascript', 'data', 'file', 'about', 'blob', 'view-source'].includes(name)) {
      throw new ActionError('unsupported', 'Only web addresses open here.');
    }
    return searchAddress(value);
  }
  if (/\s/.test(value)) return searchAddress(value);
  const host = value.split(/[/?#]/)[0].replace(/:\d+$/, '');
  const local = isBlockedHost(host);
  if (!local && !/^[^.]+(\.[^.]+)+\.?$/.test(host)) return searchAddress(value);
  const address = `${local ? 'http' : 'https'}://${value}`;
  return URL.canParse(address) ? new URL(address).href : searchAddress(value);
}

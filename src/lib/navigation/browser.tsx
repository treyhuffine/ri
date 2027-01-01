'use client';
/**
 * The Vite interface's side of `@/lib/navigation`: the address, its history
 * and links, on the browser's own History API.
 *
 * It keeps what Next's router does wherever the interface relies on it:
 *
 *   - `router.push`, `router.replace` and `<Link>` change the address and the page.
 *   - `history.pushState(null, '', url)` changes the address `usePathname` and
 *     `useSearchParams` answer with, and leaves the page on screen mounted.
 *     The dashboard moves between chats, notes and apps this way.
 *   - `history.replaceState(window.history.state, '', url)` changes the address
 *     quietly: no component hears about it.
 *   - Changes render as transitions, so typing is never held up by one.
 *
 * An address this interface has no page for is an ordinary page load, which
 * the Home answers with whatever serves it.
 */
import {
  createContext, startTransition, useContext, useLayoutEffect, useMemo, useState,
  type AnchorHTMLAttributes, type ReactNode, type Ref,
} from 'react';

/** Where an address leads: the address itself, a different one, or null when it's an ordinary page load. */
export type ResolveAddress = (url: URL) => string | null;

interface Place {
  /** Path, search and hash, as the components last heard them. */
  href: string;
  /** The path whose page is on screen. It stays when only the address changes. */
  page: string;
}

/** Marks history entries this module wrote, with the path whose page was on screen. */
const PAGE_KEY = '__riPage';

let place: Place = { href: '/', page: '/' };
let resolveAddress: ResolveAddress = url => url.pathname + url.search + url.hash;
let scrollAfter: string | null = null;
const listeners = new Set<() => void>();
let nativePush: History['pushState'];
let nativeReplace: History['replaceState'];

const addressBar = () => window.location.pathname + window.location.search + window.location.hash;

function show(next: Place) {
  if (next.href === place.href && next.page === place.page) return;
  place = next;
  for (const listener of listeners) listener();
}

/** Take over the page's history. Called once, before anything renders, so no change is missed. */
export function startNavigation(resolve: ResolveAddress) {
  resolveAddress = resolve;
  nativePush = window.history.pushState.bind(window.history);
  nativeReplace = window.history.replaceState.bind(window.history);
  place = { href: addressBar(), page: window.location.pathname };
  nativeReplace({ ...window.history.state, [PAGE_KEY]: place.page }, '', addressBar());

  const observed = (native: History['pushState']): History['pushState'] => (data, unused, url) => {
    // The entry's own state handed back is a quiet change.
    if (data?.[PAGE_KEY] !== undefined) return native(data, unused, url);
    native({ ...data, [PAGE_KEY]: place.page }, unused, url);
    if (url != null) show({ href: addressBar(), page: place.page });
  };
  window.history.pushState = observed(nativePush);
  window.history.replaceState = observed(nativeReplace);
  window.addEventListener('popstate', event => {
    // A plain `#section` link makes an entry with no state, on the same page. One with
    // state and no mark is from before this browser changed to this interface.
    show({ href: addressBar(), page: event.state ? event.state[PAGE_KEY] ?? window.location.pathname : place.page });
  });
}

function navigate(href: string, mode: 'push' | 'replace', scroll = true) {
  const url = new URL(href, window.location.href);
  const target = url.origin === window.location.origin ? resolveAddress(url) : null;
  if (target === null) {
    if (mode === 'replace') window.location.replace(url.href);
    else window.location.assign(url.href);
    return;
  }
  const page = new URL(target, window.location.href).pathname;
  // Opening the address already shown doesn't add a step to Back.
  const write = mode === 'replace' || target === addressBar() ? nativeReplace : nativePush;
  write({ [PAGE_KEY]: page }, '', target);
  if (scroll) scrollAfter = url.hash;
  show({ href: target, page });
}

export interface Router {
  push: (href: string, options?: { scroll?: boolean }) => void;
  replace: (href: string, options?: { scroll?: boolean }) => void;
  back: () => void;
  forward: () => void;
  refresh: () => void;
  prefetch: (href: string) => void;
}

const router: Router = {
  push: (href: string, options?: { scroll?: boolean }) => navigate(href, 'push', options?.scroll),
  replace: (href: string, options?: { scroll?: boolean }) => navigate(href, 'replace', options?.scroll),
  back: () => window.history.back(),
  forward: () => window.history.forward(),
  /** Pages hold nothing the server rendered, so there's only the document itself to read again. */
  refresh: () => window.location.reload(),
  /** Every page is on the Home already. */
  prefetch: () => {},
};

const PathnameContext = createContext('/');
const SearchContext = createContext(new URLSearchParams());
const ParamsContext = createContext<Record<string, string | string[]>>({});

/**
 * Gives everything under it the address. `children` draws the page for a path
 * and names its parameters. `at` is the address where there's no address bar,
 * when the build draws a page's outline.
 */
export function NavigationProvider({ params, children, at }: {
  at?: string;
  params: (page: string) => Record<string, string | string[]>;
  children: (page: string) => ReactNode;
}) {
  const [shown, setShown] = useState<Place>(() => at ? { href: at, page: new URL(at, 'http://ri').pathname } : place);
  useLayoutEffect(() => {
    const listener = () => startTransition(() => setShown(place));
    listeners.add(listener);
    // Anything that changed the address while the first render was under way.
    listener();
    return () => { listeners.delete(listener); };
  }, []);
  useLayoutEffect(() => {
    if (scrollAfter === null) return;
    const hash = scrollAfter;
    scrollAfter = null;
    const target = hash ? document.getElementById(decodeURIComponent(hash.slice(1))) : null;
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [shown]);
  const { pathname, search } = new URL(shown.href, 'http://ri');
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);
  const pageParams = useMemo(() => params(shown.page), [params, shown.page]);
  return <PathnameContext value={pathname}>
    <SearchContext value={searchParams}>
      <ParamsContext value={pageParams}>{children(shown.page)}</ParamsContext>
    </SearchContext>
  </PathnameContext>;
}

export const useRouter = () => router;
export const usePathname = () => useContext(PathnameContext);
export const useSearchParams = () => useContext(SearchContext);
export function useParams<T extends Record<string, string | string[]> = Record<string, string | string[]>>() {
  return useContext(ParamsContext) as T;
}

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  href: string;
  replace?: boolean;
  scroll?: boolean;
  /** Next loads the page ahead of a click. Here there is nothing to load ahead. */
  prefetch?: boolean | null;
  /** Called when a click changes the page here, and not for one that opens a tab, a file or another site. */
  onNavigate?: (event: { preventDefault: () => void }) => void;
  ref?: Ref<HTMLAnchorElement>;
}

// Taken out of what reaches the element, and not used.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export default function Link({ href, replace, scroll, prefetch, onNavigate, onClick, ...props }: LinkProps) {
  return <a {...props} href={href} onClick={event => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    const { target, origin, href: destination } = event.currentTarget;
    // The browser's own: a new tab or window, a download, another site, and any address without a page here.
    if ((target && target !== '_self') || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (event.currentTarget.hasAttribute('download') || origin !== window.location.origin) return;
    if (resolveAddress(new URL(destination)) === null) return;
    event.preventDefault();
    let stopped = false;
    onNavigate?.({ preventDefault: () => { stopped = true; } });
    if (!stopped) navigate(destination, replace ? 'replace' : 'push', scroll);
  }} />;
}

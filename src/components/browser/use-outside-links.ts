import { useEffect, useRef } from 'react';

/**
 * A link from another app opened in the person's own browser in this window
 * (desktop/outside-links.ts), or a page in one of their profiles needs them,
 * so the Browser should come up. The app says so once, to whoever asks first,
 * since the click may be what started it.
 *
 * `settled` is false when this was asked as the page loaded.
 */
export function useOutsideLinks(show: ((settled: boolean, profile: string | null) => void) | null): void {
  const latest = useRef(show);
  useEffect(() => { latest.current = show; });
  const on = show !== null;
  useEffect(() => {
    const browser = on ? window.riDesktop?.browser : undefined;
    if (!browser) return;
    const take = (settled: boolean, profile: string | null = null) => {
      void browser.act({ type: 'take-link' }, profile).then(waits => { if (waits === true) latest.current?.(settled, profile); }, () => { /* an app from before it could */ });
    };
    take(false);
    return browser.onEvent(event => { if (event.type === 'show') take(true, event.profile); });
  }, [on]);
}

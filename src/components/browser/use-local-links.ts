import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { browsersOptions } from '@/hooks/use-browser-profiles';
import { localPortOptions } from '@/hooks/use-local-apps';
import { TOUCH_FIRST_QUERY } from '@/hooks/use-touch-first';
import { apiErrorText } from '@/lib/api/client';
import { isLocalAddress } from '@/lib/local-apps/local-address';
import { openBrowser } from './show-browser';

/**
 * "It's running at localhost:3000", said on the Home and read on another
 * device, where that address is nothing. Clicked there, it opens in the
 * person's browser on the Home, when something is running there. Otherwise it
 * may be on the computer they're at, so it opens the usual way. A phone runs
 * nothing, so there it says what's wrong instead of opening an error page.
 */
export function useLocalLinks(enabled: boolean): void {
  const client = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const follow = (event: MouseEvent) => {
      const link = event.button === 0 && event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link || !/^https?:$/.test(link.protocol) || link.origin === window.location.origin || !isLocalAddress(link.href)) return;
      const phone = window.matchMedia(TOUCH_FIRST_QUERY).matches;
      // A chat on another computer means that one, whatever the Home has at the same port.
      const elsewhere = link.closest<HTMLElement>('[data-runs-on]')?.dataset.runsOn;
      if (elsewhere && !phone) return;
      event.preventDefault();
      event.stopPropagation();
      const { href, host } = link;
      if (elsewhere) { toast(`${host} is on ${elsewhere}. Open it there.`); return; }
      void Promise.all([client.fetchQuery(localPortOptions(href)), client.fetchQuery({ ...browsersOptions(), staleTime: 60_000 })]).then(([{ computer, running }, browsers]) => {
        const theirs = browsers.find(({ kind }) => kind === 'default');
        if (theirs && running) openBrowser(theirs.profile, href);
        else if (phone) toast(`Nothing is running at ${host} on ${computer} right now.`);
        else window.open(href, '_blank', 'noopener,noreferrer');
      }).catch((error: unknown) => {
        if (phone) toast.error(apiErrorText(error));
        else window.open(href, '_blank', 'noopener,noreferrer');
      });
    };
    document.addEventListener('click', follow, true);
    return () => document.removeEventListener('click', follow, true);
  }, [client, enabled]);
}

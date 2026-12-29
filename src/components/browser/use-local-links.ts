import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { browsersOptions } from '@/hooks/use-browser-profiles';
import { localAppsOptions } from '@/hooks/use-local-apps';
import { isLocalAddress } from '@/lib/local-apps/local-address';
import { openBrowser } from './show-browser';

/**
 * "It's running at localhost:3000", said on the Home and read on another
 * device, where that address is nothing. Clicked there, it opens in the
 * person's browser on the Home, when it's running there. One that isn't may be
 * on the device they're at, so it opens the usual way.
 */
export function useLocalLinks(enabled: boolean): void {
  const client = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const follow = (event: MouseEvent) => {
      const link = event.button === 0 && event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link || !/^https?:$/.test(link.protocol) || link.origin === window.location.origin || !isLocalAddress(link.href)) return;
      event.preventDefault();
      event.stopPropagation();
      const { href } = link;
      const port = Number(link.port) || (link.protocol === 'https:' ? 443 : 80);
      void Promise.all([client.fetchQuery({ ...localAppsOptions(), staleTime: 2_000 }), client.fetchQuery({ ...browsersOptions(), staleTime: 60_000 })]).then(([{ apps }, browsers]) => {
        const theirs = browsers.find(({ kind }) => kind === 'default');
        if (theirs && apps.some(app => app.port === port)) openBrowser(theirs.profile, href);
        else window.open(href, '_blank', 'noopener,noreferrer');
      }, () => { window.open(href, '_blank', 'noopener,noreferrer'); });
    };
    document.addEventListener('click', follow, true);
    return () => document.removeEventListener('click', follow, true);
  }, [client, enabled]);
}

'use client';

import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiErrorText } from '@/lib/api/client';
import type { DesktopBrowserAction, DesktopBrowserSharing } from '@/lib/client/desktop-browser';

const KEY = ['browser-sign-in-sharing'];

async function ask(action: DesktopBrowserAction): Promise<DesktopBrowserSharing> {
  const answer = await window.riDesktop!.browser!.act(action) as DesktopBrowserSharing | { error: string };
  if ('error' in answer) throw new Error(answer.error);
  return answer;
}

/** Only the desktop app has a browser of its own to share with, and only from the version that can. */
const canShare = () => typeof window !== 'undefined' && !!window.riDesktop?.browser?.sharing;

/**
 * Whether this computer and a Home on another one are one set of sign-ins,
 * which the person says once (docs/shared-home-browser.md, "Between two
 * computers"). `state` is null where there's nothing to say.
 */
export function useSignInSharing() {
  const client = useQueryClient();
  const { data } = useQuery({ queryKey: KEY, queryFn: () => ask({ type: 'sharing' }), enabled: canShare, staleTime: 0 });
  useEffect(() => (canShare() ? window.riDesktop!.browser!.onEvent(event => { if (event.type === 'sharing') client.setQueryData(KEY, event.sharing); }) : undefined), [client]);
  const share = useMutation({
    mutationFn: (on: boolean) => ask({ type: 'share', on }),
    onSuccess: now => client.setQueryData(KEY, now),
    onError: error => { toast.error(apiErrorText(error)); },
  });
  return {
    state: data && data.state !== 'unknown' && data.state !== 'here' ? data.state : null,
    newKey: !!data?.newKey,
    share: share.mutate,
    isSaving: share.isPending,
  };
}

/** What they call the computer in front of them. */
export const thisComputer = () => (window.riDesktop?.platform === 'darwin' ? 'this Mac' : 'this computer');

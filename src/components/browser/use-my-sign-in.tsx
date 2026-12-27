'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button, type ButtonSize } from '@/components/system/button';
import { apiErrorText } from '@/lib/api/client';
import { trpc } from '@/lib/trpc/client';

/** They might be signing in in their own browser right now, with this still on screen. */
const LOOK_AGAIN_MS = 10_000;

/**
 * An agent asked for a sign-in the person already has. One press gives it
 * that, and the agent carries on. It names the site, since that can be more
 * than the page it asked about. Null where they aren't signed in themselves.
 */
export function useMySignIn(eventId: string | null, size?: ButtonSize): React.ReactNode {
  const client = useQueryClient();
  const lendable = trpc.browserView.lendable.queryOptions({ eventId: eventId ?? '' }, {
    enabled: !!eventId, retry: false, refetchInterval: query => (query.state.data?.site ? false : LOOK_AGAIN_MS),
  });
  const { data } = useQuery(lendable);
  const lend = useMutation(trpc.browserView.lend.mutationOptions({
    onError: error => {
      toast.error(apiErrorText(error));
      // What it said may not be so any more.
      void client.invalidateQueries({ queryKey: lendable.queryKey });
    },
  }));
  if (!eventId || !data?.site) return null;
  // A long site wraps rather than being cut: the end of its name is what says whose it is.
  return <Button variant="primary" size={size} className="h-auto min-h-[var(--control-size)] min-w-0 shrink py-1 leading-tight wrap-break-word whitespace-normal" disabled={lend.isPending || lend.isSuccess} onClick={() => lend.mutate({ eventId, site: data.site! })}><span className="min-w-0">Use my {data.site} sign-in</span></Button>;
}

'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button, type ButtonSize } from '@/components/system/button';
import { apiErrorText } from '@/lib/api/client';
import { trpc } from '@/lib/trpc/client';

/** They might be signing in in their own browser right now, with this still on screen. */
const LOOK_AGAIN_MS = 10_000;

/**
 * An agent asked for a sign-in the person already has. One press gives it
 * that, and the agent carries on. Null where they aren't signed in themselves.
 */
export function useMySignIn(eventId: string | null, size?: ButtonSize): React.ReactNode {
  const { data } = useQuery(trpc.browserView.lendable.queryOptions({ eventId: eventId ?? '' }, {
    enabled: !!eventId, retry: false, refetchInterval: query => (query.state.data?.site ? false : LOOK_AGAIN_MS),
  }));
  const lend = useMutation(trpc.browserView.lend.mutationOptions({ onError: error => { toast.error(apiErrorText(error)); } }));
  if (!eventId || !data?.site) return null;
  return <Button variant="primary" size={size} disabled={lend.isPending || lend.isSuccess} onClick={() => lend.mutate({ eventId })}>Use my sign-in</Button>;
}

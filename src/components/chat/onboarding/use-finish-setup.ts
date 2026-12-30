'use client';

import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { UserStateRecord } from '@/db/types';
import { apiErrorText } from '@/lib/api/client';
import { trpc, trpcClient } from '@/lib/trpc/client';
import { setSetup } from './setup-store';

const USER_STATE_KEY = trpc.userState.list.queryKey({});

/**
 * Record that this home is set up. It shows at once in the cached user
 * state, then settles with what the server stored. Only these two fields are
 * taken from its answer, so a setting saved alongside (a name, a look) is
 * never written over by an older copy.
 */
export function useFinishSetup() {
  const qc = useQueryClient();
  return async (): Promise<void> => {
    const patch = (from: Pick<UserStateRecord, 'coordinatorIntroducedAt' | 'onboardedAt'>) =>
      qc.setQueryData<UserStateRecord>(USER_STATE_KEY, (state) => state && {
        ...state, coordinatorIntroducedAt: from.coordinatorIntroducedAt, onboardedAt: from.onboardedAt,
      });
    const at = new Date().toISOString();
    const before = qc.getQueryData<UserStateRecord>(USER_STATE_KEY);
    patch({ coordinatorIntroducedAt: before?.coordinatorIntroducedAt ?? at, onboardedAt: before?.onboardedAt ?? at });
    try {
      patch(await trpcClient.onboarding.finish.mutate());
    } catch (err) {
      // What the server has is the truth to go on from, so the card comes back.
      setSetup({ startedIn: null });
      void qc.invalidateQueries({ queryKey: USER_STATE_KEY });
      toast.error('Couldn’t finish setting up', { description: apiErrorText(err) });
    }
  };
}

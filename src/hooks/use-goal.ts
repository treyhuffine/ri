'use client';
/** Clear a chat's goal (docs/goals.md). It leaves the strip on the click, and comes back with a toast if the home refuses. */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiErrorText } from '@/lib/api/client';
import type { sessionsApi } from '@/lib/api/sessions';
import { sessionKey } from '@/lib/query/session-keys';
import { trpcClient } from '@/lib/trpc/client';

type Session = Awaited<ReturnType<typeof sessionsApi.get>>;

export function useClearGoal(sessionId: string) {
  const qc = useQueryClient();
  const queryKey = sessionKey(sessionId);
  return useMutation({
    mutationFn: () => trpcClient.goals.clear.mutate({ sessionId }),
    onMutate: async () => {
      await qc.cancelQueries({ queryKey, exact: true });
      const goal = qc.getQueryData<Session>(queryKey)?.goal;
      qc.setQueryData<Session>(queryKey, (session) => session && { ...session, goal: null });
      return goal;
    },
    onError: (error, _input, goal) => {
      qc.setQueryData<Session>(queryKey, (session) => session && { ...session, goal: goal ?? null });
      toast.error("Couldn't clear the goal", { description: apiErrorText(error) });
    },
    onSettled: () => qc.invalidateQueries({ queryKey, exact: true }),
  });
}

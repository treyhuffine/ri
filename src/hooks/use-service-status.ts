'use client';

import { queryOptions, useMutation, useMutationState, useQuery, useQueryClient, type Query } from '@tanstack/react-query';
import { useMemo } from 'react';
import { toast } from 'sonner';
import { usePersonalServices } from '@/components/home/use-personal-services';
import { apiErrorText } from '@/lib/api/client';
import { documentSaves } from '@/lib/client/document-saves';
import { answeredUpdate, countsRunningWork, gettingReady } from '@/lib/service/update-presentation';
import type { UpdateAction, UpdatePreferences } from '@/lib/service/update-settings';
import { trpcClient } from '@/lib/trpc/client';
import { rpcOptions } from '@/lib/trpc/request-options';

/**
 * The Home's service status (`service.list`): its phase, version and update.
 * One cache entry every reader shares. `ServiceConnection` already asks every
 * 5 seconds in each window and writes its answer here, so a reader's own
 * interval is only a fallback, and Settings asks faster while it's open.
 */
export const SERVICE_STATUS_KEY = ['local-service'] as const;
const CHANGE_KEY = ['local-service', 'change'] as const;

type ServiceStatus = Awaited<ReturnType<typeof trpcClient.service.list.query>>;
type Every = number | false | ((query: Query<ServiceStatus, Error, ServiceStatus, typeof SERVICE_STATUS_KEY>) => number | false);

export function serviceStatusQuery(refetchInterval: Every) {
  return queryOptions({ queryKey: SERVICE_STATUS_KEY, queryFn: () => trpcClient.service.list.query({}, rpcOptions({ timeoutMs: 10_000 })), refetchInterval, retry: false });
}
/** For whoever just asked for an update: what it waits for is known a moment
 * later, and shouldn't be left to the next 5-second check. */
export const whileGettingReady: Every = query => {
  const status = query.state.data;
  return status && 'update' in status && status.update && gettingReady(status.update) ? 1000 : false;
};

/** What someone just asked for: an answer to the update, or a changed preference. */
type UpdateChange = { action: UpdateAction } | { preferences: UpdatePreferences };

function withChange(status: ServiceStatus, change: UpdateChange): ServiceStatus {
  const update = 'update' in status ? status.update : undefined;
  if (!update) return status;
  if ('action' in change) return { ...status, update: answeredUpdate(update, change.action) } as ServiceStatus;
  return update.policy ? { ...status, update: { ...update, policy: { ...update.policy, ...change.preferences } } } as ServiceStatus : status;
}

/**
 * The status as the person should see it: what the Home last said, with whatever
 * they pressed since already in it. The update card, the rail's row and Settings
 * all read this, so one press changes all three at once.
 */
export function useServiceStatus(refetchInterval: Every) {
  const { data, error } = useQuery(serviceStatusQuery(refetchInterval));
  const changes = useMutationState({ filters: { mutationKey: CHANGE_KEY, status: 'pending' }, select: mutation => mutation.state.variables as UpdateChange });
  return { data: useMemo(() => data && changes.reduce(withChange, data), [data, changes]), error };
}

/**
 * What's running right now, which Update now would end, and its chats by name.
 * Asked for ahead of the press, so the question can come up on the click. A team
 * isn't told more than what its update waits for.
 */
export function useRunningWork(reason: string | undefined, enabled: boolean) {
  const personal = usePersonalServices();
  const { data } = useQuery({ queryKey: [...SERVICE_STATUS_KEY, 'holding'], queryFn: () => trpcClient.service.holdingGet.query({}), refetchInterval: 5_000, retry: false, enabled: enabled && personal });
  if (personal && data) return { ...data, resumes: true };
  // A team's chats are left for whoever is in them.
  return { work: countsRunningWork(reason) ? reason!.split(', ') : [], chats: [], resumes: personal };
}

/**
 * Update now, Update when idle and the update settings. The press shows at once through
 * `useServiceStatus`, and one the Home refuses goes back with the reason.
 */
export function useUpdateChange() {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationKey: CHANGE_KEY,
    // Ri can be on this computer with no internet, and a press never waits for it.
    networkMode: 'always',
    mutationFn: async (change: UpdateChange) => {
      if ('preferences' in change) return trpcClient.service.updatePolicyPatch.mutate({ body: change.preferences });
      if (['apply', 'apply-now', 'when-idle'].includes(change.action.action)) await saveDrafts();
      return trpcClient.service.updatePost.mutate({ body: change.action });
    },
    onSuccess: async answer => {
      // A status asked for before this would put the old one back.
      await client.cancelQueries({ queryKey: SERVICE_STATUS_KEY, exact: true });
      client.setQueryData<ServiceStatus>(SERVICE_STATUS_KEY, status => {
        if (!status || !('update' in status) || !status.update) return status;
        return { ...status, update: 'update' in answer ? answer.update : { ...status.update, policy: answer.policy } } as ServiceStatus;
      });
    },
    onError: error => { toast.error(apiErrorText(error)); },
    onSettled: () => { void client.invalidateQueries({ queryKey: SERVICE_STATUS_KEY }); },
  });
  return {
    working: mutation.isPending,
    /** Resolves to whether the Home took it. */
    answer: (action: UpdateAction) => mutation.mutateAsync({ action }).then(() => true, () => false),
    prefer: (preferences: UpdatePreferences) => mutation.mutateAsync({ preferences }).then(() => true, () => false),
  };
}

/** One document that can't be saved, such as a note deleted elsewhere, mustn't
 * keep Ri from updating. Its draft stays on this device, as with a refresh. */
async function saveDrafts() {
  try { await documentSaves.flushAll(); }
  catch { documentSaves.retainAll(); }
}

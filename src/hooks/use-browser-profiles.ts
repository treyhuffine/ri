'use client';

import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { isNamedProfile } from '@/lib/browser/agent-profile';
import { apiErrorText } from '@/lib/api/client';
import { trpc, trpcClient } from '@/lib/trpc/client';
import { profileHere } from './use-native-browser';
import { WORKSPACES_KEY } from './use-workspaces';

export const browsersOptions = () => trpc.browserView.browsers.queryOptions();
/**
 * Everyone's browsers, by the names the person knows: their own, the profiles
 * they made, Incognito, then their agents'. Asked for again by each view that
 * opens, since an agent's setup or another device may have changed it.
 */
export const useBrowsers = ({ enabled = true } = {}) => useQuery({ ...browsersOptions(), enabled, staleTime: 0 });

/** Whether a view is on a profile that was deleted since, here or on another device. */
export function useIsDeleted(profile: string | null | undefined): boolean {
  const id = profile ? profileHere(profile) ?? profile : null;
  const named = !!id && isNamedProfile(id);
  const { data } = useBrowsers({ enabled: named });
  return named && !!data && !data.some(browser => browser.profile === id);
}

/** One that closed may have been deleted, on another device or by an older window. */
export function useCheckDeleted(closed: boolean): void {
  const client = useQueryClient();
  useEffect(() => { if (closed) void client.invalidateQueries({ queryKey: browsersOptions().queryKey }); }, [client, closed]);
}

const failed = (error: unknown) => { toast.error(apiErrorText(error)); };

export function useBrowserProfiles() {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: browsersOptions().queryKey });
  const create = useMutation({
    mutationFn: (name: string) => trpcClient.browserView.createProfile.mutate({ name }),
    meta: { carriesInput: true },
    onSuccess: made => {
      // There before the list is asked for again, so a view that goes to it right away finds it.
      client.setQueryData(browsersOptions().queryKey, known => known?.flatMap(browser => (browser.kind === 'incognito' ? [{ ...made, kind: 'profile' as const, chats: false }, browser] : [browser])));
      void refresh();
    },
  });
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => trpcClient.browserView.renameProfile.mutate({ id, name }),
    meta: { carriesInput: true },
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => trpcClient.browserView.deleteProfile.mutate({ id }),
    // Its agents are on another one now.
    onSettled: () => Promise.all([refresh(), client.invalidateQueries({ queryKey: WORKSPACES_KEY })]),
    onError: failed,
  });
  return { create, rename, remove };
}

'use client';

import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { ManagedSpeechStatus } from '@/lib/stt/managed/manager';
import { trpc, trpcClient } from '@/lib/trpc/client';

export const VOICE_PROVIDERS_KEY = trpc.transcribe.status.queryKey({});
export const isDownloading = (speech?: Pick<ManagedSpeechStatus, 'phase'>) => speech?.phase === 'downloading' || speech?.phase === 'verifying';

/**
 * What can be spoken to, and how the download of a model is going. It's one
 * answer for every microphone on the page, the card that sets one up and
 * Settings, so they never disagree about whether voice is ready. `watch`:
 * someone is looking at it. A download is followed either way.
 */
export function useVoiceProviders({ enabled = true, watch = false }: { enabled?: boolean; watch?: boolean } = {}) {
  return useQuery({
    queryKey: VOICE_PROVIDERS_KEY, queryFn: () => trpcClient.transcribe.status.query({}), enabled, staleTime: 60_000,
    refetchInterval: ({ state }) => isDownloading(state.data?.providers.local.setup) ? 1000 : watch ? 2000 : false,
  });
}

/** What the person chose, which may have changed on another device. */
export const checkVoiceChoice = (client: QueryClient) => void client.refetchQueries({ queryKey: trpc.userState.list.queryKey({}) }, { cancelRefetch: false });
/** Looks again now, for someone who has nothing to speak to yet. */
export function checkVoice(client: QueryClient) {
  void client.refetchQueries({ queryKey: VOICE_PROVIDERS_KEY }, { cancelRefetch: false });
  checkVoiceChoice(client);
}

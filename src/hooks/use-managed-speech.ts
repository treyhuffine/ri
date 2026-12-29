'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { trpcClient } from '@/lib/trpc/client';
import type { RouterInputs } from '@/lib/trpc/router';
import { isDownloading, VOICE_PROVIDERS_KEY } from './use-voice-providers';

export type SpeechAction = RouterInputs['service']['speechPost']['body'];

const KEY = ['managed-speech'];

/** Changes speech on the computer that runs Ri. */
export function useSpeechAction() {
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  /** Resolves to whether it worked. The person is told when it didn't. */
  async function run(action: SpeechAction): Promise<boolean> {
    setPending(true);
    try { client.setQueryData(KEY, await trpcClient.service.speechPost.mutate({ body: action })); return true; }
    catch (cause) { toast.error(cause instanceof Error ? cause.message : 'Local speech could not be changed'); return false; }
    // Refused or not, show what's there now: another device may be downloading a model.
    finally { void client.invalidateQueries({ queryKey: VOICE_PROVIDERS_KEY }).finally(() => setPending(false)); }
  }
  return { pending, run };
}

/** All there is to know about speech on the computer that runs Ri, for the page that manages it. */
export function useManagedSpeech() {
  const { data, error } = useQuery({
    queryKey: KEY, queryFn: () => trpcClient.service.speechGet.query({}), retry: false,
    refetchInterval: ({ state }) => isDownloading(state.data) ? 1000 : 2000,
  });
  return { data, error, ...useSpeechAction() };
}

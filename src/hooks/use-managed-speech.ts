'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { ManagedSpeechStatus } from '@/lib/stt/managed/manager';
import { trpc, trpcClient } from '@/lib/trpc/client';
import type { RouterInputs } from '@/lib/trpc/router';

export type SpeechAction = RouterInputs['service']['speechPost']['body'];

const KEY = ['managed-speech'];
export const isDownloading = (status?: ManagedSpeechStatus) => status?.phase === 'downloading' || status?.phase === 'verifying';
/** What the microphone was last told about. Every message box on the page would tell it otherwise. */
let told = '';

/** Speech on the computer that runs Ri. `watch`: someone is looking at it. A download is followed either way. */
export function useManagedSpeech({ watch = false }: { watch?: boolean } = {}) {
  const client = useQueryClient();
  const { data, error } = useQuery({
    queryKey: KEY, queryFn: () => trpcClient.service.speechGet.query({}), retry: false,
    refetchInterval: (query) => isDownloading(query.state.data) ? 1000 : watch ? 2000 : false,
  });
  const [pending, setPending] = useState(false);

  // What can be spoken to changed, so every microphone on the page looks again.
  const usable = data ? [data.models.map((model) => `${model.installed}${model.error ?? ''}`), data.enabled, data.helperAvailable, data.cloudFallback].join(':') : '';
  useEffect(() => {
    if (!usable || usable === told) return;
    told = usable;
    window.dispatchEvent(new Event('ri:voice-providers-changed'));
  }, [usable]);

  /** Looks again now. A model can come, and be chosen, from another device. */
  const refresh = useCallback(() => {
    for (const queryKey of [KEY, trpc.userState.list.queryKey({})]) void client.refetchQueries({ queryKey }, { cancelRefetch: false });
  }, [client]);

  /** Resolves to whether it worked. The person is told when it didn't. */
  async function run(action: SpeechAction): Promise<boolean> {
    setPending(true);
    try { client.setQueryData(KEY, await trpcClient.service.speechPost.mutate({ body: action })); return true; }
    catch (cause) { toast.error(cause instanceof Error ? cause.message : 'Local speech could not be changed'); return false; }
    finally { setPending(false); }
  }
  return { data, error, pending, refresh, run };
}

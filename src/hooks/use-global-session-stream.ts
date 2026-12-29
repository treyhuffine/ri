'use client';

import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { invalidateDevices } from '@/lib/query/invalidate-devices';
import { invalidateRailSoon } from '@/lib/query/invalidate-rail';
import { entityUpdated, everythingMayHaveChanged } from '@/lib/query/entity-live';
import { invalidateTaskListsSoon } from '@/lib/query/invalidate-tasks';
import type { LiveEntity } from '@/lib/realtime/bus';
import { invalidateChatRows } from '@/lib/query/session-keys';
import { pageStream } from '@/lib/realtime/page-stream';
import { trpc } from '@/lib/trpc/client';
import { isKnownHarnessId } from '@/lib/harness/registry';

/**
 * Refresh rail-facing state when any session changes lifecycle, including
 * sessions whose detailed chat view is no longer mounted. Carried by the
 * page's one stream (P3 review).
 */
export function useGlobalSessionStream(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    // Coalesced with every other stream's refresh (invalidateRailSoon).
    // Chat-tab strips too: any open strip refreshes whichever chat changed.
    const refresh = () => invalidateRailSoon(queryClient, { includeChatStrips: true });
    return pageStream().subscribeGlobal((event, data) => {
      if (event === 'ready' || event === 'model_favorites_updated') void queryClient.invalidateQueries({ queryKey: trpc.harness.modelFavoritesGet.pathKey() });
      if (event === 'ready') void queryClient.invalidateQueries({ queryKey: trpc.harness.modelsGet.pathKey() });
      if (event === 'harness_models_updated') {
        const harness = (data as { harness?: unknown } | null)?.harness;
        if (isKnownHarnessId(harness)) void queryClient.invalidateQueries({
          queryKey: trpc.harness.modelsGet.queryKey({ query: { provider: harness } }),
        });
      }
      if (event === 'session_updated' || event === 'ready') refresh();
      // A turn starting or ending, or a reconnect that may have missed some:
      // tasks the agent moved and its Working badge (invalidate-tasks.ts).
      const reason = (data as { reason?: string } | null)?.reason;
      // A chat renamed, or archived or reopened from anywhere (a returned
      // result's card shows which). Sibling chats share the execution's
      // header and its archive, even when their own names differ.
      if (event === 'session_updated' && (reason === 'title' || reason === 'lifecycle')) {
        const changed = data as { sessionId: string; executionId?: string | null };
        invalidateChatRows(queryClient, changed.sessionId, changed.executionId);
      }
      // Open results and recent chats aren't on the rail's live record, and a
      // search never asks again by itself.
      if (event === 'session_updated' && reason === 'title') {
        void queryClient.invalidateQueries({ queryKey: ['sessions', 'history'] });
        void queryClient.invalidateQueries({ queryKey: ['sessions', 'search'] });
      }
      if (event === 'ready' || (event === 'session_updated' && (reason === 'runtime' || reason === 'outcome'))) {
        invalidateTaskListsSoon(queryClient);
      }
      // A task, note or scratchpad written anywhere: another window, an agent,
      // the CLI. These aren't replayed either, so a reconnect reads them all.
      if (event === 'entity_updated') {
        const { entity, id } = data as { entity: LiveEntity; id: string };
        entityUpdated(queryClient, entity, id);
      }
      if (event === 'ready') everythingMayHaveChanged(queryClient);
      // A device connected, dropped, or reported sleep (P3.2). Device events
      // aren't replayed, so a reconnect reads them again: a computer that went
      // offline while this page was cut off must not keep a green dot, or
      // look ready in an open Run on.
      if (event === 'device_updated' || event === 'ready') invalidateDevices(queryClient);
    });
  }, [queryClient]);
}

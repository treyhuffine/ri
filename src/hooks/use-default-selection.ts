'use client';

import { trpc } from '@/lib/trpc/client';



import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useUserState } from '@/hooks/use-user-state';
import { setDefaultSelection } from '@/lib/client/default-selection';
import type { DefaultEffortLevel } from '@/db/types';
import type { HarnessId } from '@/lib/harness/registry';

/**
 * The global default model (user state): the harness, model, variant,
 * effort and Ultracode new chats and executions start on. Null until one is chosen.
 */
export function useDefaultSelection(): {
  harness: HarnessId;
  model: string | null;
  variant: string | null;
  effort: DefaultEffortLevel | null;
  serviceTier?: string | null;
  ultracode: boolean;
} | null {
  const { data } = useUserState();
  if (!data?.defaultHarness) return null;
  return {
    harness: data.defaultHarness as HarnessId,
    model: data.defaultModel ?? null,
    variant: data.defaultVariant ?? null,
    serviceTier: data.defaultServiceTier ?? null,
    ultracode: data.defaultUltracode ?? false,
    effort: (data.defaultEffort ?? null) as DefaultEffortLevel | null,
  };
}

/** Make a selection the global default model, the way Settings does. */
export function useSetDefaultSelection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: setDefaultSelection,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: trpc.userState.list.queryKey({}) });
      void qc.invalidateQueries({ queryKey: trpc.harness.modelsGet.pathKey() });
      void qc.invalidateQueries({ queryKey: trpc.harness.harnessesGet.pathKey() });
    },
  });
}

'use client';

import { useCallback, useMemo, useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { PickerRow } from '@/components/chat-ui/model-picker/picker-sections';
import { useExecutionRuntimeScope } from '@/components/home/execution-runtime-context';
import { useHarnessConnections } from '@/hooks/use-harness-connection';
import { harnessModelsQueryOptions } from '@/hooks/use-harness-models';
import { useSaveHarnessModels } from '@/hooks/use-harnesses';
import { useModelFavorites } from '@/hooks/use-model-favorites';
import { useRecentModels } from '@/hooks/use-recent-models';
import { apiErrorText } from '@/lib/api/client';
import { modelsForProvider, PROVIDERS, type ModelOption, type ProviderId } from '@/lib/harness/options';

const PROVIDER_IDS = PROVIDERS.map(provider => provider.id);

/**
 * Every model the open menu can show, from one catalog per connected provider.
 * `current` is what the chat or launch runs on now.
 */
export function usePickerRows({ current, currentProviderOnly = false, disabled = false }: {
  current: { harness: ProviderId; model: string };
  currentProviderOnly?: boolean;
  disabled?: boolean;
}) {
  const connections = useHarnessConnections(PROVIDER_IDS);
  const { canConfigureModels } = useExecutionRuntimeScope();
  const offered = connections.filter(({ harness }) => harness === current.harness || !currentProviderOnly);
  const shown = offered.filter(({ harness, connection }) => harness === current.harness || connection.connected);
  const catalogs = useQueries({ queries: shown.map(({ harness }) => harnessModelsQueryOptions(harness, { catalog: true })) });
  const { favorites, isLoading: favoritesLoading, setFavorite } = useModelFavorites();

  // The list keeps the order it opened with, so it never moves under the pointer.
  const recent = useRecentModels();
  const [opened, setOpened] = useState(recent.data);
  if (!opened && recent.data) setOpened(recent.data);
  const usedAt = useMemo(() => new Map(opened?.models.map(item => [`${item.harness}:${item.model}`, item.usedAt])), [opened]);

  const rows: PickerRow[] = offered.flatMap(({ harness, connection, checking }) => {
    const data = catalogs[shown.findIndex(item => item.harness === harness)]?.data;
    const models = [...new Map((data?.models ?? []).map(option => [option.id, option])).values()];
    const own = favorites.filter(item => item.harness === harness);
    const listed = models.flatMap((model): PickerRow[] => {
      const enabled = Boolean(data?.enabledModelIds?.includes(model.id));
      const isCurrent = harness === current.harness && model.id === current.model;
      const allowed = canConfigureModels || enabled || isCurrent;
      if (!allowed && !own.some(item => item.modelId === model.id)) return [];
      const usable = connection.connected && allowed;
      return [{
        harness, listed: enabled, disabled,
        model: usable ? model : { ...model, availability: 'unavailable', availabilityReason: connection.connected
          ? 'The owner has not enabled this model.' : 'Connect this provider to use this model.' },
        // The model you're on stays in Recent even before it's done any work.
        usedAt: usedAt.get(`${harness}:${model.id}`) ?? (isCurrent ? Number.MAX_SAFE_INTEGER : null),
      }];
    });
    // A favorite stays when its provider dropped it or is signed out, and says why it can't be picked.
    const known = data || (!connection.connected && !checking);
    const gone = known ? own.filter(item => !models.some(model => model.id === item.modelId)) : [];
    return [...listed, ...gone.map((item): PickerRow => ({
      harness, listed: false, usedAt: null,
      model: { id: item.modelId, label: modelsForProvider(harness).find(model => model.id === item.modelId)?.label ?? item.modelId, availability: 'unavailable', availabilityReason: connection.connected
        ? 'This model is no longer listed by this provider.' : 'Connect this provider to use this model.' },
    }))];
  });

  return {
    rows,
    favorites,
    onFavorite: useCallback((row: PickerRow, favorite: boolean) => setFavorite({ harness: row.harness, modelId: row.model.id, favorite }), [setFavorite]),
    providers: shown.map(({ harness }) => harness),
    /** Enough has loaded to choose where the menu starts. */
    ready: !favoritesLoading && !recent.isLoading && !catalogs[shown.findIndex(item => item.harness === current.harness)]?.isPending,
    loading: catalogs.some(catalog => catalog.isPending),
  };
}

/**
 * A picked model that Settings keeps out of the menu joins Visible models, so
 * it's there next time. The pick never waits for this, since the Home runs any
 * model its provider offers.
 */
export function useShowModel() {
  const client = useQueryClient();
  const save = useSaveHarnessModels();
  return async (harness: ProviderId, model: ModelOption) => {
    // The button that opened the menu reads the model's name and effort levels from this list.
    client.setQueryData(harnessModelsQueryOptions(harness).queryKey, data => !data || data.models.some(item => item.id === model.id)
      ? data : { ...data, models: [...data.models, model] });
    try {
      // Read fresh: the save sends the whole list, and an old copy would undo a change made elsewhere.
      const data = await client.fetchQuery({ ...harnessModelsQueryOptions(harness, { catalog: true }), staleTime: 0 });
      if (data.enabledModelIds?.includes(model.id)) return;
      await save.mutateAsync({ harness, enabledModelIds: [...(data.enabledModelIds ?? []), model.id],
        defaultModel: data.defaultModel, defaultVariant: data.defaultVariant, defaultEffort: data.defaultEffort });
    } catch (error) {
      toast.error(`Could not add ${model.label} to your visible models`, { description: apiErrorText(error) });
    }
  };
}

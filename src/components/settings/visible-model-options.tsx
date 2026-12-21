'use client';

import { useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ModelMenuRows, type ModelMenuRow } from '@/components/chat-ui/model-menu/model-menu-rows';
import { trpc } from '@/lib/trpc/client';
import { useExecutionRuntimeScope } from '@/components/home/execution-runtime-context';
import { useHarnessConnections } from '@/hooks/use-harness-connection';
import { harnessModelsQueryOptions } from '@/hooks/use-harness-models';
import { useSaveHarnessModels } from '@/hooks/use-harnesses';
import { useModelFavorites } from '@/hooks/use-model-favorites';
import { PROVIDERS, type ModelOption, type ProviderId } from '@/lib/harness/options';

const PROVIDER_IDS = PROVIDERS.map(provider => provider.id);

export function useVisibleModelProviders(currentProvider: ProviderId, currentProviderOnly = false): ProviderId[] {
  return useHarnessConnections(PROVIDER_IDS).filter(({ harness, connection }) => currentProviderOnly
    ? harness === currentProvider : connection.connected || harness === currentProvider).map(({ harness }) => harness);
}

/** One catalog per connected harness supplies All, search and Favorites. */
export function VisibleModelOptions({ currentProvider, model, onPick, defaultSelection,
  currentProviderOnly = false, markProviderSwitches = true, disabled,
}: {
  currentProvider: ProviderId; model: string;
  onPick: (harness: ProviderId, model: ModelOption) => void;
  defaultSelection?: { harness: ProviderId; model: string | null } | null;
  currentProviderOnly?: boolean; markProviderSwitches?: boolean; disabled?: boolean;
}) {
  const connections = useHarnessConnections(PROVIDER_IDS);
  const { canConfigureModels } = useExecutionRuntimeScope();
  const catalogs = useQueries({ queries: connections.map(({ harness, connection }) => harnessModelsQueryOptions(harness, {
    catalog: true, enabled: (connection.connected || harness === currentProvider) && (!currentProviderOnly || harness === currentProvider),
  })) });
  const { favorites, setFavorite, saving } = useModelFavorites();
  const save = useSaveHarnessModels();
  const client = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const rows: ModelMenuRow[] = [];
  connections.forEach(({ harness, connection }, index) => {
    if (currentProviderOnly && harness !== currentProvider) return;
    const data = catalogs[index].data;
    const connected = connection.connected || harness === currentProvider;
    const models = [...new Map((connected ? data?.models ?? [] : []).map(option => [option.id, option])).values()];
    for (const option of models) {
      const favorite = favorites.some(item => item.harness === harness && item.modelId === option.id);
      if (!canConfigureModels && !data?.enabledModelIds?.includes(option.id) && option.id !== model && !favorite) continue;
      const allowed = canConfigureModels || data?.enabledModelIds?.includes(option.id) || (harness === currentProvider && option.id === model);
      const usable = connection.connected && allowed;
      rows.push({ harness, model: usable ? option : { ...option, availability: 'unavailable', availabilityReason: connection.connected
        ? 'The owner has not enabled this model.' : 'Connect this provider to use this model.' }, selected: harness === currentProvider && option.id === model,
        isDefault: defaultSelection?.harness === harness && defaultSelection.model === option.id,
        startsNewChat: markProviderSwitches && harness !== currentProvider,
        disabled: disabled || !usable || pending !== null, pending: pending === `${harness}:${option.id}` });
    }
    for (const favorite of favorites.filter(item => item.harness === harness && !models.some(option => option.id === item.modelId))) {
      rows.push({ harness, model: { id: favorite.modelId, label: favorite.modelId, availability: 'unavailable',
        availabilityReason: connection.connected ? 'This model is no longer listed by this provider.' : 'Connect this provider to use this model.' }, disabled: true });
    }
  });
  const pick = async (row: ModelMenuRow) => {
    if (row.disabled || row.model.availability === 'unavailable') return;
    const data = catalogs[connections.findIndex(item => item.harness === row.harness)].data;
    if (data?.enabledModelIds?.includes(row.model.id) || (row.harness === currentProvider && row.model.id === model)) { onPick(row.harness, row.model); return; }
    if (!canConfigureModels || !data) return;
    setPending(`${row.harness}:${row.model.id}`);
    try {
      await save.mutateAsync({ harness: row.harness, enabledModelIds: [...new Set([...(data.enabledModelIds ?? []), row.model.id])],
        defaultModel: data.defaultModel, defaultVariant: data.defaultVariant, defaultEffort: data.defaultEffort });
      await client.refetchQueries({ queryKey: trpc.harness.modelsGet.queryKey({ query: { provider: row.harness } }), exact: true }, { throwOnError: true });
      onPick(row.harness, row.model);
    } catch (error) { toast.error(`Could not select ${row.model.label}`, { description: error instanceof Error ? error.message : String(error) }); }
    finally { setPending(null); }
  };
  const loading = connections.some(({ harness, connection }, index) => (connection.connected || harness === currentProvider)
    && (!currentProviderOnly || harness === currentProvider) && catalogs[index].isPending);
  return <>{loading && <p data-model-loading role="status" className="px-4 py-3 text-sm text-muted-foreground">Loading models...</p>}<ModelMenuRows rows={rows} favorites={favorites}
    onFavorite={(row, favorite) => { if (!saving) setFavorite({ harness: row.harness, modelId: row.model.id, favorite }); }}
    onSelect={row => { void pick(row); }} /></>;
}

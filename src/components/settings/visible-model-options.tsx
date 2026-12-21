'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ModelMenuProvider } from '@/components/chat-ui/model-menu/model-menu-provider';
import { useModelMenuProviderFilter } from '@/components/chat-ui/model-menu/model-menu';
import { compactModels } from '@/components/chat-ui/model-menu/compact-models';
import { trpc } from '@/lib/trpc/client';
import { useExecutionRuntimeScope } from '@/components/home/execution-runtime-context';
import { useHarnessConnection, useHarnessConnections } from '@/hooks/use-harness-connection';
import { useHarnessModels } from '@/hooks/use-harness-models';
import { useSaveHarnessModels } from '@/hooks/use-harnesses';
import {
  PROVIDERS,
  type ModelOption,
  type ProviderId,
} from '@/lib/harness/options';

const PROVIDER_IDS = PROVIDERS.map((provider) => provider.id);

/**
 * The providers the menu lists, in the menu's order: every connected one,
 * plus the current one even when it's signed out.
 */
export function useVisibleModelProviders(
  currentProvider: ProviderId,
  currentProviderOnly = false,
): ProviderId[] {
  const connections = useHarnessConnections(PROVIDER_IDS);
  return connections
    .filter(({ harness, connection }) =>
      currentProviderOnly
        ? harness === currentProvider
        : connection.connected || harness === currentProvider,
    )
    .map(({ harness }) => harness);
}

/**
 * Recent choices up front, with each provider's remaining models in its
 * expander. Narrowed to one provider, the list shows all of its visible models.
 */
export function VisibleModelOptions({
  currentProvider,
  model,
  onPick,
  defaultSelection,
  currentProviderOnly = false,
  markProviderSwitches = true,
  disabled,
}: {
  currentProvider: ProviderId;
  model: string;
  onPick: (harness: ProviderId, model: ModelOption) => void;
  defaultSelection?: { harness: ProviderId; model: string | null } | null;
  currentProviderOnly?: boolean;
  markProviderSwitches?: boolean;
  disabled?: boolean;
}) {
  const filter = useModelMenuProviderFilter();
  return PROVIDERS.filter(
    (provider) =>
      (!currentProviderOnly || provider.id === currentProvider) &&
      (!filter || provider.id === filter),
  ).map((provider) => (
    <ProviderModels
      key={provider.id}
      harness={provider.id}
      focused={filter === provider.id}
      currentProvider={currentProvider}
      selectedModel={model}
      onPick={onPick}
      defaultSelection={defaultSelection}
      disabled={disabled}
      markProviderSwitches={markProviderSwitches}
    />
  ));
}

function ProviderModels({
  harness,
  focused,
  currentProvider,
  selectedModel,
  onPick,
  defaultSelection,
  disabled,
  markProviderSwitches,
}: {
  harness: ProviderId;
  focused: boolean;
  currentProvider: ProviderId;
  selectedModel: string;
  onPick: (harness: ProviderId, model: ModelOption) => void;
  defaultSelection?: { harness: ProviderId; model: string | null } | null;
  disabled?: boolean;
  markProviderSwitches: boolean;
}) {
  const { connection } = useHarnessConnection(harness);
  const loadModels = connection.connected || harness === currentProvider;
  const enabled = useHarnessModels(harness, { enabled: loadModels });
  const { models } = enabled;
  const { canConfigureModels } = useExecutionRuntimeScope();
  const catalog = useHarnessModels(harness, { catalog: true, enabled: loadModels });
  const save = useSaveHarnessModels();
  const queryClient = useQueryClient();
  const [pendingModel, setPendingModel] = useState<string | null>(null);
  if (!connection.connected && harness !== currentProvider) return null;
  const currentModel = harness === currentProvider ? selectedModel : null;
  const currentOption = catalog.models.find(model => model.id === currentModel);
  const candidates = currentOption && !models.some(model => model.id === currentOption.id) ? [...models, currentOption] : models;
  const rows = focused
    ? candidates.filter((model) => model.availability !== 'unavailable' || model.id === currentModel)
    : compactModels(candidates, enabled.data?.recentModelIds ?? [], currentModel,
      defaultSelection?.harness === harness ? defaultSelection.model : enabled.data?.defaultModel ?? null);
  const enabledIds = new Set(models.map((model) => model.id));
  const visibleIds = new Set(rows.map(model => model.id));
  const remaining = new Map([...models, ...(canConfigureModels ? catalog.models : [])].map(model => [model.id, model]));
  const additionalModels = [...remaining.values()].filter(
    (model) =>
      !visibleIds.has(model.id) && model.availability !== 'unavailable',
  );
  const pick = async (model: ModelOption) => {
    if (disabled || pendingModel || !connection.connected) return;
    if (enabledIds.has(model.id)) {
      onPick(harness, model);
      return;
    }
    if (!canConfigureModels) return;
    const settings = catalog.data;
    if (!settings) return;
    setPendingModel(model.id);
    try {
      await save.mutateAsync({
        harness,
        enabledModelIds: [
          ...new Set([
            ...(settings.enabledModelIds ?? models.map((row) => row.id)),
            model.id,
          ]),
        ],
        defaultModel: settings.defaultModel ?? model.id,
        defaultVariant: settings.defaultVariant ?? null,
        defaultEffort: settings.defaultEffort ?? null,
      });
      // The composer resolves a pick against the enabled list immediately.
      // Refresh it before handing off so it never falls back to another model.
      await queryClient.refetchQueries(
        { queryKey: trpc.harness.modelsGet.queryKey({ query: { provider: harness } }), exact: true },
        { throwOnError: true },
      );
      onPick(harness, model);
    } catch (error) {
      toast.error(`Could not select ${model.label}`, {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setPendingModel(null);
    }
  };
  return (
    <ModelMenuProvider
      harness={harness}
      models={rows}
      additionalModels={additionalModels}
      selectedModel={harness === currentProvider ? selectedModel : null}
      defaultModel={
        defaultSelection?.harness === harness ? defaultSelection.model : null
      }
      startsNewChat={markProviderSwitches && harness !== currentProvider}
      disabled={disabled || !connection.connected || pendingModel != null}
      pendingModel={pendingModel}
      loading={catalog.isLoading}
      error={catalog.isError}
      onRetry={() => {
        void catalog.refresh().catch(() => toast.error('Could not refresh models'));
      }}
      onSelect={(model) => {
        void pick(model);
      }}
    />
  );
}

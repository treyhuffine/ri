'use client';

import { toast } from 'sonner';
import { useExecutionRuntimeScope } from '@/components/home/execution-runtime-context';
import type { ModelChoice } from '@/components/chat-ui/model-picker/use-model-draft';
import { useDefaultSelection, useSetDefaultSelection } from '@/hooks/use-default-selection';
import { useHarnessModels } from '@/hooks/use-harness-models';
import { apiErrorText } from '@/lib/api/client';
import { findProvider, lastingEffort } from '@/lib/harness/options';

/**
 * Makes a model the one new chats start on. Picking a model for one chat never
 * changes the default on its own (docs/default-selection.md), so the picker
 * offers it, and only while the two differ.
 */
export function useMakeDefault({ harness, model, variant, effort, serviceTier, ultracode }: ModelChoice): { hint: string; onMake: () => void } | undefined {
  const { canConfigureModels } = useExecutionRuntimeScope();
  const saved = useDefaultSelection();
  const setDefault = useSetDefaultSelection();
  const { models } = useHarnessModels(saved?.harness);

  if (!canConfigureModels || !model.id) return undefined;
  if (saved?.harness === harness && saved.model === model.id && (saved.serviceTier ?? null) === serviceTier && saved.ultracode === ultracode) return undefined;

  const savedLabel = saved?.model ? models.find(option => option.id === saved.model)?.label ?? saved.model : null;
  // Name the provider only when the two differ: "Codex GPT-5.5" against a Claude chat.
  const now = [saved && saved.harness !== harness && findProvider(saved.harness)?.name, savedLabel].filter(Boolean).join(' ');
  return {
    hint: now ? `New chats start on ${now} now` : 'New chats start on your default',
    onMake: () => {
      if (setDefault.isPending) return;
      // Persistent stays with this chat, so new ones start at the model's own effort.
      setDefault.mutate({ harness, model: model.id, variant, effort: lastingEffort(effort), serviceTier, ultracode }, {
        onSuccess: () => toast.success(`${model.label} is now your default`, { description: 'New chats start on it.' }),
        onError: error => toast.error('Couldn’t change the default', { description: apiErrorText(error) }),
      });
    },
  };
}

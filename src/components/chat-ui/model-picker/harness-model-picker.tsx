'use client';

import { useDefaultSelection } from '@/hooks/use-default-selection';
import { useMakeDefault } from '@/hooks/use-make-default';
import { useRefreshHarnessModels } from '@/hooks/use-harness-models';
import { usePickerRows } from '@/hooks/use-picker-rows';
import { useSettingsLink } from '@/components/settings/settings-destination';
import { defaultEffortOptionsForModel, effortOptionsForModel } from '@/lib/harness/options';
import { serviceTierOptions } from '@/lib/harness/service-tiers';
import { offersUltracode } from '@/lib/harness/ultracode';
import { ModelPicker } from './model-picker';
import type { ModelChoice, ModelDraft } from './use-model-draft';

/** The picker on this Home's providers, models, favorites and history. Mounted only while the menu is open. */
export function HarnessModelPicker({ saved, draft, currentProviderOnly, offerPersistent, disabled, locked, starting, onAddProvider }: {
  /** What the chat or launch runs on now. */
  saved: ModelChoice;
  draft: ModelDraft;
  currentProviderOnly?: boolean;
  /** One chat is being set up, so Persistent is on offer (docs/persistent-mode.md). */
  offerPersistent?: boolean;
  /** Nothing can be picked right now, and there's no new chat to pick it for. */
  disabled?: boolean;
  /** Why the current model's settings can't change right now. */
  locked?: string;
  /** A new chat is being made. */
  starting?: boolean;
  onAddProvider: () => void;
}) {
  const { choice, reason } = draft;
  const { rows, favorites, onFavorite, providers, ready, loading } = usePickerRows({
    current: { harness: saved.harness, model: saved.model.id }, currentProviderOnly, disabled,
  });
  const defaultSelection = useDefaultSelection();
  const makeDefault = useMakeDefault(choice);
  const refresh = useRefreshHarnessModels();
  const manage = useSettingsLink('models');
  const isChoice = (harness: string, id: string) => harness === choice.harness && id === choice.model.id;
  // The chat only knows its model's id until the catalog arrives with what it can do.
  const model = rows.find(row => isChoice(row.harness, row.model.id))?.model ?? choice.model;
  const onSaved = isChoice(saved.harness, saved.model.id);

  return (
    <ModelPicker
      rows={rows.map(row => ({
        ...row, current: isChoice(row.harness, row.model.id),
        isDefault: defaultSelection?.harness === row.harness && defaultSelection.model === row.model.id,
        startsNewChat: draft.startsNewChat(row),
      }))}
      favorites={favorites}
      onFavorite={onFavorite}
      providers={providers}
      selection={{
        harness: choice.harness, label: choice.model.label,
        efforts: (offerPersistent ? effortOptionsForModel : defaultEffortOptionsForModel)(choice.harness, model), effort: choice.effort,
        variants: model.variants?.map(({ id, name, description, disabled }) => ({ id, label: name, hint: description, disabled })), variant: choice.variant,
      }}
      onPick={draft.onPick}
      onEffort={draft.onEffort}
      onVariant={draft.onVariant}
      speed={{ value: choice.serviceTier, options: serviceTierOptions(model), onChange: draft.onSpeed }}
      ultracode={offersUltracode(choice.harness, model, choice.ultracode) ? { on: choice.ultracode, onChange: draft.onUltracode } : undefined}
      locked={onSaved ? locked : undefined}
      newChat={reason ? { reason, pending: starting, onStart: draft.startNewChat, onCancel: draft.cancelNewChat } : undefined}
      onClose={() => draft.setOpen(false)}
      changed={draft.changed}
      ready={ready}
      loading={loading}
      refreshing={refresh.isPending}
      onRefresh={refresh.mutate}
      onManage={manage ? () => { draft.setOpen(false); manage(); } : undefined}
      onAddProvider={manage ? onAddProvider : undefined}
      makeDefault={makeDefault}
    />
  );
}

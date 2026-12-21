'use client';

import { ModelProviderSetup } from '@/components/chat-ui/model-menu/model-provider-setup';
import { ChipButton } from '@/components/system/chip-button';
import { useState } from 'react';
import { HarnessMark } from '@/components/settings/harness-connection-ui';
import { MakeDefaultRow } from '@/components/settings/make-default-row';
import type { ModelSelection } from '@/components/settings/model-list';
import { useVisibleModelProviders, VisibleModelOptions } from '@/components/settings/visible-model-options';
import { focusModelMenuOnOpen, ModelMenuContent, ModelMenuLabel, type ModelMenuPick } from '@/components/chat-ui/model-menu/model-menu';
import { useSettingsLink } from '@/components/settings/settings-destination';
import { useHomeStorageScope } from '@/components/home/home-context';
import { Tip } from '@/components/ui/tip';
import type { EffortLevel } from '@/db/types';
import { useDefaultSelection } from '@/hooks/use-default-selection';
import { useHarnessModels, useRefreshHarnessModels } from '@/hooks/use-harness-models';
import { effortForModel, effortOptionsForModel, explicitVariantForModel, type ModelOption, type ProviderId } from '@/lib/harness/options';
import { serviceTierForModel, serviceTierOptions, serviceTierLabel } from '@/lib/harness/service-tiers';
import { readProviderSpeed } from '@/lib/executions/provider-speed';
import { LauncherPicker } from './launcher-picker';



export interface LaunchHarnessSelection {
  harness: ProviderId;
  model: string;
  variant: string | null;
  effort: EffortLevel | null;
  serviceTier?: string | null;
}

/**
 * Model picker. Simpler than the composer's equivalent: there's no session
 * to take over yet, so every provider is a plain pick with no "this starts
 * a new chat" confirm. Picking a model shows its effort levels in place of
 * the list on a phone. Choosing one or Use applies both. Dismissing or Back
 * leaves the selection unchanged.
 */
export function ModelControl({
  size = "compact",
  className,
  selection,
  label,
  rememberedEfforts,
  onChange,
  disabled,
  variant,
  effort,
  serviceTier,
  onEffortChange,
}: {
  size?: "compact" | "touch";
  className?: string;
  selection: ModelSelection;
  label: string;
  /** The launch's variant and effort, carried along if it's made the default. */
  variant?: string | null;
  effort?: EffortLevel | null;
  serviceTier?: string | null;
  onEffortChange: (effort: EffortLevel) => void;
  /** Per-provider effort the user last chose, applied when switching to it. */
  rememberedEfforts?: Record<string, EffortLevel>;
  onChange: (next: LaunchHarnessSelection) => void;
  disabled?: boolean;
}) {
  const manageModels = useSettingsLink('models');
  const [addingProvider, setAddingProvider] = useState(false);
  const storageScope = useHomeStorageScope();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<{ harness: ProviderId; model: ModelOption } | null>(null);
  const defaultSelection = useDefaultSelection();
  const providers = useVisibleModelProviders(selection.harness);
  const refreshModels = useRefreshHarnessModels();
  const { models } = useHarnessModels(selection.harness);
  const currentModel = models.find(model => model.id === selection.model) ?? null;
  const effortOptions = effortOptionsForModel(selection.harness, currentModel);
  const currentEffort = effortOptions.find(option => option.id === effort);
  const variantLabel = variant ? currentModel?.variants?.find(option => option.id === variant)?.name ?? variant : undefined;
  const speedOptions = serviceTierOptions(currentModel);
  // An omitted value initializes a new draft. Explicit NULL is a saved
  // legacy selection that still inherits the native provider setting.
  const speed = serviceTier === undefined ? serviceTierForModel(currentModel) : serviceTier;

  const close = () => {
    setPending(null);
    setOpen(false);
  };

  // Resolved here rather than in the caller because this is the only place
  // holding the picked ModelOption — `effortForModel` needs it to check the
  // remembered value against what this model actually supports, falling back
  // to the model's own default, or to none for a model without effort levels.
  const markedEffort = (harness: ProviderId, model: ModelOption) =>
    effortForModel(harness, model, rememberedEfforts?.[harness] ?? (harness === selection.harness ? effort : null) ?? null);
  const speedFor = (harness: ProviderId, model: ModelOption) =>
    serviceTierForModel(model, harness === selection.harness ? speed : readProviderSpeed(harness, storageScope));

  const apply = (harness: ProviderId, model: ModelOption, chosen: EffortLevel | null) => {
    if (harness === selection.harness && model.id === selection.model) {
      if (chosen && chosen !== effort) onEffortChange(chosen);
      return;
    }
    onChange({
      harness,
      model: model.id,
      variant: explicitVariantForModel(model, null),
      serviceTier: speedFor(harness, model),
      effort: chosen ?? markedEffort(harness, model),
    });
  };

  const handlePick = (harness: ProviderId, model: ModelOption) => {
    const current = harness === selection.harness && model.id === selection.model;
    const hasEfforts = effortOptionsForModel(harness, model).length > 0;
    if (hasEfforts && !disabled) {
      setPending({ harness, model });
      return;
    }
    if (!current) apply(harness, model, null);
    close();
  };

  // Dismissing leaves the staged model and effort unchanged.
  const handleOpenChange = (next: boolean) => {
    if (!next) setPending(null);
    setOpen(next);
  };

  const pendingSpeed = pending ? speedFor(pending.harness, pending.model) : null;
  const pick: ModelMenuPick | null = pending ? {
    harness: pending.harness,
    label: pending.model.label,
    efforts: effortOptionsForModel(pending.harness, pending.model),
    effort: pending.harness === selection.harness && pending.model.id === selection.model
      ? effort ?? markedEffort(pending.harness, pending.model)
      : markedEffort(pending.harness, pending.model),
    // A same-provider switch keeps a speed only where the new model offers it.
    note: pending.harness === selection.harness && speed && speed !== 'default' && pendingSpeed !== speed
      ? `${pending.model.label} doesn't offer ${serviceTierLabel(speed)} speed, so it runs at ${pendingSpeed ? serviceTierLabel(pendingSpeed) : 'its provider default'}.`
      : undefined,
    onChoose: (level) => {
      apply(pending.harness, pending.model, level);
      close();
    },
    onBack: () => setPending(null),
  } : null;

  // The model list owns scrolling. Its desktop popover must not add another
  // scroll container or cap the whole menu, leaving settings out of reach.
  return (
    <><ModelProviderSetup open={addingProvider} onOpenChange={setAddingProvider} onChoose={close} /><LauncherPicker
      open={open}
      onOpenChange={handleOpenChange}
      title="Models"
      hideHeader
      align="end"
      className="w-[min(680px,calc(100vw-1rem))] overflow-hidden p-0"
      style={{ maxHeight: 'none' }}
      onOpenAutoFocus={focusModelMenuOnOpen}
      trigger={
        <Tip label="Choose a model and adjust its settings">
          <ChipButton
            type="button"
            aria-label={`Model and settings: ${label}${currentEffort ? `, ${currentEffort.label} effort` : ''}${variantLabel ? `, ${variantLabel} variant` : ''}${speed ? `, ${serviceTierLabel(speed)}` : ''}`}
            disabled={disabled}
            variant="secondary"
            size={size}
            className={className}
          >
            <HarnessMark id={selection.harness} />
            <ModelMenuLabel model={label} effort={size === 'touch' ? currentEffort?.shortLabel : currentEffort?.label} variant={size === 'touch' ? undefined : variantLabel} speed={size === 'touch' ? undefined : speed ?? undefined} />
          </ChipButton>
        </Tip>
      }
    >
        <ModelMenuContent
          key={open ? 'open' : 'closed'}
          current={{ harness: selection.harness, label }}
          providers={providers}
          onClose={close}
          onAddProvider={manageModels ? () => setAddingProvider(true) : undefined}
          onRefreshModels={refreshModels.mutate}
          refreshingModels={refreshModels.isPending}
          pick={pick}
          effort={effort}
          speed={{
            value: speed,
            modes: speedOptions.map(option => option.id),
            options: speedOptions,
            onChange: tier => {
              onChange({ harness: selection.harness, model: selection.model, variant: variant ?? null, effort: effort ?? null, serviceTier: tier });
              close();
            },
          }}
          efforts={effortOptions}
          onEffortChange={(level) => {
            onEffortChange(level);
            close();
          }}
          variant={currentModel?.variants?.length ? {
            value: variant ?? null,
            options: currentModel.variants,
            onChange: (id) => {
              onChange({ harness: selection.harness, model: selection.model, variant: id, effort: effort ?? null, serviceTier: speed });
              close();
            },
          } : undefined}
          disabled={disabled}
          onManageModels={manageModels ? () => {
            close();
            manageModels();
          } : undefined}
          footer={defaultSelection?.harness === selection.harness && defaultSelection.model === selection.model && (defaultSelection.serviceTier ?? null) === (speed ?? null)
            ? undefined
            : <MakeDefaultRow current={{ harness: selection.harness, model: selection.model, variant, effort, serviceTier: speed }} />}
        >
          <VisibleModelOptions
            currentProvider={selection.harness}
            model={pending?.harness === selection.harness ? pending.model.id : selection.model}
            onPick={handlePick}
            defaultSelection={defaultSelection}
            markProviderSwitches={false}
            disabled={disabled}
          />
        </ModelMenuContent>
    </LauncherPicker></>
  );
}

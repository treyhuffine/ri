'use client';

import { ModelProviderSetup } from '@/components/chat-ui/model-menu/model-provider-setup';
import { ChipButton } from '@/components/system/chip-button';
import { useHomeStorageScope } from '@/components/home/home-context';

import { useState } from 'react';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/system/popover';
import {
  effortForModel,
  effortOptionsForModel,
  explicitVariantForModel,
  findProvider,
  type ModelOption,
  type ProviderId,
} from '@/lib/harness/options';
import type { EffortLevel } from '@/db/types';
import { useHarnessModels, useRefreshHarnessModels } from '@/hooks/use-harness-models';
import {
  focusModelMenuOnOpen,
  ModelMenuContent,
  ModelMenuLabel,
  type ModelMenuPick,
} from '@/components/chat-ui/model-menu/model-menu';
import { useVisibleModelProviders, VisibleModelOptions } from '@/components/settings/visible-model-options';
import { MakeDefaultRow } from '@/components/settings/make-default-row';
import { useDefaultSelection } from '@/hooks/use-default-selection';
import { HarnessMark } from '@/components/settings/harness-connection-ui';
import { useSettingsLink } from '@/components/settings/settings-destination';
import { readProviderEffort, writeProviderEffort } from '@/lib/executions/provider-effort';
import { readProviderSpeed } from '@/lib/executions/provider-speed';
import { serviceTierForModel, serviceTierOptions, serviceTierLabel } from '@/lib/harness/service-tiers';

import { Tip } from '@/components/ui/tip';

interface ComposerProviderMenuProps {
  size?: "compact" | "touch";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** This session's provider (composer harness, mapped to provider vocab). */
  currentProvider: ProviderId;
  /** This session's explicit model id. */
  model: string;
  fallbackLabel: string;
  /** Pick a model within the *current* provider, with the effort chosen for it. Updates this session. */
  onSelectModel: (id: string, effort?: EffortLevel) => void;
  /** Switch to a *different* provider — starts a fresh chat on it. */
  onSwitchProvider?: (next: {
    harness: ProviderId;
    model: string;
    variant?: string;
    effort?: EffortLevel;
    serviceTier?: string;
  }) => void;
  /** False when this harness requires a fresh chat for model changes, or a turn is running. */
  canChangeModel?: boolean;
  /** False when this harness requires a fresh chat for effort changes. */
  canChangeEffort?: boolean;
  /** A turn is running, so a model change can only start a fresh chat. */
  running?: boolean;
  /** True only after the transcript loads empty and no turn is in flight. */
  isEmpty?: boolean;
  /** A provider switch (new chat) is in flight. */
  switching?: boolean;
  disabled?: boolean;
  /** This session's variant and effort, carried along if it's made the default. */
  variant?: string | null;
  effort?: EffortLevel | null;
  serviceTier?: string | null;
  onSelectSpeed?: (tier: string) => void;
  onSelectEffort: (effort: EffortLevel) => void;
  onSelectVariant: (variant: string) => void;
  /** Changing these controls is paused while a turn or selection save runs. */
  selectionDisabled?: boolean;
  /** Surfaces without a provider-switch action only offer the current harness. */
  currentProviderOnly?: boolean;
}

/**
 * The composer's searchable menu uses the saved visible models from connected
 * harnesses, with effort and variants in the same panel. Picking a model shows
 * it with its effort levels in place of the list. Choosing one applies both,
 * Use accepts the marked effort. Closing or Back returns
 * to the list with nothing changed. A model in a *different* provider can't
 * change this session mid-stream (the agents can't resume each other), so
 * unless the chat is empty its screen adds Start new chat, and closing it
 * changes nothing. Other-provider groups are flagged "new chat" in the list so
 * the switch is expected before the click. Settings owns the full catalog,
 * visibility controls and connection setup.
 */
export function ComposerProviderMenu({
  size = "compact",
  open,
  onOpenChange,
  currentProvider,
  model,
  fallbackLabel,
  onSelectModel,
  onSwitchProvider,
  canChangeModel = true,
  canChangeEffort = true,
  running = false,
  isEmpty = false,
  switching,
  disabled,
  variant,
  effort,
  serviceTier,
  onSelectSpeed,
  onSelectEffort,
  onSelectVariant,
  selectionDisabled,
  currentProviderOnly,
}: ComposerProviderMenuProps) {
  const manageModels = useSettingsLink('models');
  const [addingProvider, setAddingProvider] = useState(false);
  const [pending, setPending] = useState<PendingPick | null>(null);
  const defaultSelection = useDefaultSelection();
  const storageScope = useHomeStorageScope();
  const providers = useVisibleModelProviders(currentProvider, currentProviderOnly);
  const refreshModels = useRefreshHarnessModels();
  const { models: currentModels } = useHarnessModels(currentProvider);
  const currentModel =
    currentModels.find((option) => option.id === model) ?? null;
  const efforts = effortOptionsForModel(currentProvider, currentModel);
  const speedOptions = serviceTierOptions(currentModel);
  const currentEffort = efforts.find((option) => option.id === effort);
  const variantLabel = variant
    ? currentModel?.variants?.find((option) => option.id === variant)?.name ?? variant
    : undefined;
  const modelSelectionDisabled = disabled || switching || (selectionDisabled && !onSwitchProvider);
  // An empty chat is replaced without asking. One with history asks first,
  // exactly as a model change that needs a new chat does.
  const effortNeedsNewChat = !canChangeEffort && Boolean(onSwitchProvider) && !isEmpty;
  const selectedModel: ModelOption = currentModel ?? { id: model, label: fallbackLabel };
  const currentVariant = variant ?? null;
  const currentSpeed = serviceTier ?? null;

  const close = () => {
    setPending(null);
    onOpenChange(false);
  };

  /** The effort a pick gets unless another is chosen, checked against the picked model. */
  const markedEffort = (harness: ProviderId, modelOption: ModelOption) => {
    // The same provider keeps this chat's effort. Another restores its own.
    const preferred = harness === currentProvider ? effort ?? null : readProviderEffort(harness, storageScope);
    return effortForModel(harness, modelOption, preferred);
  };

  const switchProvider = (harness: ProviderId, modelOption: ModelOption, chosen?: EffortLevel | null) => {
    const marked = markedEffort(harness, modelOption);
    const effort = chosen ?? marked;
    // A choice made on the effort screen is remembered for that provider, like any explicit effort.
    if (chosen && chosen !== marked) writeProviderEffort(harness, chosen, storageScope);
    // A fresh chat on the same model keeps this chat's variant and speed.
    const sameModel = harness === currentProvider && modelOption.id === model;
    const variant = sameModel ? currentVariant ?? explicitVariantForModel(modelOption, null) : explicitVariantForModel(modelOption, null);
    const serviceTier = serviceTierForModel(modelOption, sameModel ? currentSpeed : readProviderSpeed(harness, storageScope));
    onSwitchProvider?.({
      harness,
      model: modelOption.id,
      ...(variant ? { variant } : {}),
      ...(effort ? { effort } : {}),
      ...(serviceTier ? { serviceTier } : {}),
    });
  };

  const apply = (pick: PendingPick, chosen: EffortLevel | null) => {
    if (pick.mode === 'switch' || pick.mode === 'confirm') switchProvider(pick.harness, pick.model, chosen);
    else if (pick.model.id === model) {
      if (chosen) onSelectEffort(chosen);
    } else onSelectModel(pick.model.id, chosen ?? undefined);
  };

  // Dismissing leaves every unfinished model choice unapplied.
  const handleOpenChange = (next: boolean) => {
    if (!next) setPending(null);
    onOpenChange(next);
  };

  const handlePick = (harness: ProviderId, modelOption: ModelOption) => {
    if (modelSelectionDisabled) return;
    const same = harness === currentProvider;
    const hasEfforts = effortOptionsForModel(harness, modelOption).length > 0;
    if (same && (canChangeModel || !onSwitchProvider)) {
      if (modelOption.id === model) {
        // The current model opens its effort levels, the quick way to change effort.
        if (!hasEfforts || selectionDisabled) close();
        else if (effortNeedsNewChat) setPending({ harness, model: modelOption, mode: 'confirm', reason: 'effort' });
        else setPending({ harness, model: modelOption, mode: 'apply' });
      } else if (hasEfforts) setPending({ harness, model: modelOption, mode: 'apply' });
      else {
        onSelectModel(modelOption.id);
        close();
      }
    } else if (isEmpty && onSwitchProvider) {
      // An empty chat has nothing to lose, so it's replaced without asking,
      // on another provider or on a harness that can't switch models in place.
      if (hasEfforts) setPending({ harness, model: modelOption, mode: 'switch' });
      else {
        switchProvider(harness, modelOption);
        close();
      }
    } else {
      // A new chat: its screen says why and confirms before anything changes.
      const reason = !same ? 'provider' : running ? 'running' : modelOption.id === model ? 'effort' : 'model';
      setPending({ harness, model: modelOption, mode: 'confirm', reason });
    }
  };

  const pendingProvider = pending ? findProvider(pending.harness) : null;
  const pick: ModelMenuPick | null = pending ? {
    harness: pending.harness,
    label: pending.model.label,
    efforts: effortOptionsForModel(pending.harness, pending.model),
    effort: markedEffort(pending.harness, pending.model),
    newChat: pending.mode === 'confirm' ? {
      title: pending.reason === 'provider' ? `Switch to ${pendingProvider?.name ?? pending.harness}?` : 'Start a new chat?',
      description: newChatReason(pending, pendingProvider?.name ?? pending.harness),
      requireChange: pending.reason === 'effort',
      pending: switching,
      onStart: (level) => {
        apply(pending, level);
        close();
      },
    } : undefined,
    onChoose: (level) => {
      apply(pending, level);
      close();
    },
    onBack: () => setPending(null),
  } : null;

  return (
    <><ModelProviderSetup open={addingProvider} onOpenChange={setAddingProvider} onChoose={close} /><Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Tip label="Choose a model and adjust its settings">
          <ChipButton
            type="button"
            data-composer-model
            aria-label={`Model and settings: ${fallbackLabel}${currentEffort ? `, ${currentEffort.label} effort` : effort ? `, ${effort} effort` : ''}${variantLabel ? `, ${variantLabel} variant` : ''}${serviceTier ? `, ${serviceTierLabel(serviceTier)}` : ''}`}
            disabled={disabled || switching}
            variant="secondary"
            size={size}
            className="inline-flex min-w-0 shrink items-center gap-1.5"
          >
            <HarnessMark id={currentProvider} />
            {/* A phone has room for the short effort word, so you can see how hard the chat thinks without opening the menu. */}
            <ModelMenuLabel model={fallbackLabel} effort={size === 'touch' ? currentEffort?.shortLabel ?? effort : currentEffort?.label ?? effort} variant={size === 'touch' ? undefined : variantLabel} speed={size === 'touch' ? undefined : serviceTier ?? undefined} />
          </ChipButton>
        </Tip>
      </PopoverTrigger>
      <PopoverContent padding="none"
        align="end"
        sideOffset={6}
        className="w-[min(680px,calc(100vw-1rem))] overflow-hidden"
        onOpenAutoFocus={focusModelMenuOnOpen}
      >
        <ModelMenuContent
          key={open ? 'open' : 'closed'}
          current={{ harness: currentProvider, label: fallbackLabel }}
          providers={providers}
          onClose={close}
          onAddProvider={manageModels ? () => setAddingProvider(true) : undefined}
          onRefreshModels={refreshModels.mutate}
          refreshingModels={refreshModels.isPending}
          pick={pick}
          effort={effort}
          speed={onSelectSpeed ? {
            value: serviceTier ?? null,
            modes: speedOptions.map(option => option.id),
            options: speedOptions,
            onChange: tier => { onSelectSpeed(tier); close(); },
          } : undefined}
          efforts={efforts}
          onEffortChange={(level) => {
            onSelectEffort(level);
            close();
          }}
          variant={
            currentModel?.variants?.length
              ? {
                  value: variant ?? null,
                  options: currentModel.variants,
                  onChange: (id) => {
                    onSelectVariant(id);
                    close();
                  },
                }
              : undefined
          }
          disabled={selectionDisabled}
          onManageModels={manageModels ? () => {
            close();
            manageModels();
          } : undefined}
          onOpenEffort={effortNeedsNewChat ? () => {
            setPending({ harness: currentProvider, model: selectedModel, mode: 'confirm', reason: 'effort' });
          } : undefined}
          footer={
            defaultSelection?.harness === currentProvider &&
            defaultSelection.model === model && (defaultSelection.serviceTier ?? null) === (serviceTier ?? null) ? undefined : (
              <MakeDefaultRow
                current={{ harness: currentProvider, model, variant, effort, serviceTier }}
              />
            )
          }
        >
          <VisibleModelOptions
            currentProvider={currentProvider}
            model={pending?.harness === currentProvider ? pending.model.id : model}
            onPick={handlePick}
            defaultSelection={defaultSelection}
            currentProviderOnly={currentProviderOnly}
            disabled={modelSelectionDisabled}
          />
        </ModelMenuContent>
      </PopoverContent>
    </Popover></>
  );
}

/**
 * A model picked from the list, shown with its effort levels until it's
 * applied. `apply` changes this chat in place, `switch` replaces an empty chat
 * on another provider, and `confirm` starts a new chat only from its button.
 */
interface PendingPick {
  harness: ProviderId;
  model: ModelOption;
  mode: 'apply' | 'switch' | 'confirm';
  /** Why a `confirm` pick needs a new chat, said on its screen. */
  reason?: 'provider' | 'running' | 'model' | 'effort';
}

function newChatReason(pick: PendingPick, harnessName: string): string {
  const keep = 'Your current chat stays in history.';
  switch (pick.reason) {
    case 'running':
      return `This chat is working, so the change starts a fresh chat with ${pick.model.label}. ${keep}`;
    case 'model':
      return `${harnessName} can't switch models once a chat has started, so this starts a fresh chat with ${pick.model.label}. ${keep}`;
    case 'effort':
      return `${harnessName} can't change effort once a chat has started, so this starts a fresh chat with the effort you choose. ${keep}`;
    default:
      return `Starts a fresh chat on ${harnessName} with ${pick.model.label}. ${keep}`;
  }
}

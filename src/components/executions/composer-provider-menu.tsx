'use client';

import { useState, type RefObject } from 'react';
import { focusModelPickerOnOpen, ModelChipLabel } from '@/components/chat-ui/model-picker/model-chip';
import { HarnessModelPicker } from '@/components/chat-ui/model-picker/harness-model-picker';
import { ModelProviderSetup } from '@/components/chat-ui/model-picker/model-provider-setup';
import { useModelDraft, type ModelChoice, type PickedSettings } from '@/components/chat-ui/model-picker/use-model-draft';
import { useHomeStorageScope } from '@/components/home/home-context';
import { HarnessMark } from '@/components/settings/harness-connection-ui';
import { ChipButton } from '@/components/system/chip-button';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { Tip } from '@/components/ui/tip';
import type { EffortLevel } from '@/db/types';
import { useHarnessModels } from '@/hooks/use-harness-models';
import { useShowModel } from '@/hooks/use-picker-rows';
import { useRecentModels } from '@/hooks/use-recent-models';
import { readProviderEffort, writeProviderEffort } from '@/lib/executions/provider-effort';
import { readProviderSpeed, writeProviderSpeed } from '@/lib/executions/provider-speed';
import { effortForModel, effortOptionsForModel, explicitVariantForModel, findProvider, type ModelOption, type ProviderId } from '@/lib/harness/options';
import { serviceTierForModel, serviceTierLabel } from '@/lib/harness/service-tiers';
import { ultracodeForModel } from '@/lib/harness/ultracode';

/** What to change on this chat. Only the fields that differ from it now. */
export interface ChatModelChange {
  model?: string;
  modelVariant?: string;
  effort?: EffortLevel;
  serviceTier?: string;
  ultracode?: boolean;
}

interface ComposerProviderMenuProps {
  /**
   * The composer's control row. The menu centers on it, so it stays over the
   * chat when a side panel leaves the chat narrower than the menu.
   */
  rowRef: RefObject<HTMLElement | null>;
  size?: 'compact' | 'touch';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** This chat's provider and model. */
  currentProvider: ProviderId;
  model: string;
  fallbackLabel: string;
  variant?: string | null;
  effort?: EffortLevel | null;
  serviceTier?: string | null;
  ultracode?: boolean | null;
  /** Change this chat in place. */
  onChange: (change: ChatModelChange) => void;
  /** Start a fresh chat on this selection. Absent where there's no other chat to start, which offers this chat's provider only. */
  onSwitchProvider?: (next: {
    harness: ProviderId;
    model: string;
    variant?: string;
    effort?: EffortLevel;
    serviceTier?: string;
    ultracode?: boolean;
  }) => void;
  /** False when this harness takes a new model, effort or variant only in a fresh chat. */
  canChangeModel?: boolean;
  canChangeEffort?: boolean;
  canChangeVariant?: boolean;
  /** A turn is running, which holds this chat's model and settings. */
  running?: boolean;
  /** True only after the transcript loads empty and no turn is in flight. */
  isEmpty?: boolean;
  /** A fresh chat is being made. */
  switching?: boolean;
  /** The last change is still saving, or there's no chat yet. */
  disabled?: boolean;
}

/**
 * The composer's model button and its picker. What's picked applies once, when
 * the menu closes. A chat can't move to another provider, since the agents
 * can't resume each other, and some harnesses hold their model for a whole
 * chat, so those picks ask to start a new one first. An empty chat has nothing
 * to lose and is replaced without asking.
 */
export function ComposerProviderMenu({
  rowRef, size = 'compact', open, onOpenChange, currentProvider, model, fallbackLabel, variant = null, effort = null, serviceTier = null, ultracode: savedUltracode = false,
  onChange, onSwitchProvider, canChangeModel = true, canChangeEffort = true, canChangeVariant = true,
  running = false, isEmpty = false, switching, disabled,
}: ComposerProviderMenuProps) {
  const [addingProvider, setAddingProvider] = useState(false);
  const ultracode = savedUltracode === true;
  const storageScope = useHomeStorageScope();
  useRecentModels();
  const { models } = useHarnessModels(currentProvider);
  const currentModel = models.find(option => option.id === model) ?? { id: model, label: fallbackLabel };
  const currentEffort = effortOptionsForModel(currentProvider, currentModel).find(option => option.id === effort);
  const variantLabel = variant ? currentModel.variants?.find(option => option.id === variant)?.name ?? variant : undefined;
  const saved: ModelChoice = { harness: currentProvider, model: { ...currentModel, label: fallbackLabel }, variant, effort, serviceTier, ultracode };

  /** Which part of a choice this chat can't take as it is. */
  const blockedBy = (next: ModelChoice) => {
    if (next.harness !== currentProvider) return 'provider';
    if (next.model.id !== model) return running ? 'running' : canChangeModel ? null : 'model';
    if ((next.effort !== effort || next.ultracode !== ultracode) && !canChangeEffort) return 'effort';
    return next.variant !== variant && !canChangeVariant ? 'variant' : null;
  };

  // The same provider keeps this chat's settings. Another brings back its own effort and speed, with Ultracode off.
  const settingsFor = (harness: ProviderId, option: ModelOption) => {
    const here = harness === currentProvider;
    return {
      variant: explicitVariantForModel(option, null),
      effort: effortForModel(harness, option, here ? effort : readProviderEffort(harness, storageScope)),
      serviceTier: serviceTierForModel(harness, option, here ? serviceTier : readProviderSpeed(harness, storageScope)),
      ultracode: ultracodeForModel(harness, option, here && ultracode),
    };
  };

  const apply = (next: ModelChoice, picked: PickedSettings) => {
    // Choosing the level a model came with says nothing new about how you like this provider.
    if (picked.effort && picked.effort !== settingsFor(next.harness, next.model).effort) writeProviderEffort(next.harness, picked.effort, storageScope);
    if (picked.serviceTier) writeProviderSpeed(next.harness, picked.serviceTier, storageScope);
    if (blockedBy(next) && onSwitchProvider) {
      onSwitchProvider({
        harness: next.harness, model: next.model.id,
        ...(next.variant ? { variant: next.variant } : {}),
        ...(next.effort ? { effort: next.effort } : {}),
        ...(next.serviceTier ? { serviceTier: next.serviceTier } : {}),
        ultracode: next.ultracode,
      });
      return;
    }
    const newModel = next.model.id !== model;
    onChange({
      ...(newModel ? { model: next.model.id } : {}),
      ...(next.variant && next.variant !== variant ? { modelVariant: next.variant } : {}),
      // A new model carries its effort even when the level is the same, since each model has its own ladder.
      ...(next.effort && (newModel || next.effort !== effort) ? { effort: next.effort } : {}),
      ...(next.serviceTier && next.serviceTier !== serviceTier ? { serviceTier: next.serviceTier } : {}),
      ...(next.ultracode !== ultracode ? { ultracode: next.ultracode } : {}),
    });
  };

  const draft = useModelDraft({
    saved, settingsFor, showModel: useShowModel(), onApply: apply, open, onOpenChange,
    newChatReason: next => {
      const blocked = blockedBy(next);
      return blocked && onSwitchProvider && !isEmpty ? newChatReason(blocked, next, findProvider(next.harness)?.name ?? next.harness) : null;
    },
  });

  return <>
    <ModelProviderSetup open={addingProvider} onOpenChange={setAddingProvider} onChoose={() => draft.setOpen(false)} />
    <Popover open={open} onOpenChange={draft.setOpen}>
      <PopoverTrigger asChild>
        <Tip label="Choose a model and adjust its settings">
          <ChipButton
            type="button"
            data-composer-model
            aria-label={`Model and settings: ${fallbackLabel}${currentEffort ? `, ${currentEffort.label} effort` : effort ? `, ${effort} effort` : ''}${ultracode ? ', Ultracode' : ''}${variantLabel ? `, ${variantLabel} variant` : ''}${serviceTier ? `, ${serviceTierLabel(serviceTier)}` : ''}`}
            disabled={disabled || switching}
            variant="secondary"
            size={size}
            className="inline-flex min-w-0 shrink items-center gap-1.5"
          >
            <HarnessMark id={currentProvider} />
            {/* A phone has room for the short effort word and a mark for Ultracode, so you can see how hard the chat works without opening the menu. */}
            <ModelChipLabel model={fallbackLabel} effort={size === 'touch' ? currentEffort?.shortLabel ?? effort : currentEffort?.label ?? effort} variant={size === 'touch' ? undefined : variantLabel} speed={size === 'touch' ? undefined : serviceTier} ultracode={ultracode} short={size === 'touch'} />
          </ChipButton>
        </Tip>
      </PopoverTrigger>
      <PopoverAnchor virtualRef={rowRef as RefObject<HTMLElement>} />
      <PopoverContent padding="none" sideOffset={6} collisionPadding={8} className="w-[min(640px,calc(100vw-1rem))] overflow-hidden" onOpenAutoFocus={focusModelPickerOnOpen}>
        <HarnessModelPicker
          saved={saved}
          draft={draft}
          currentProviderOnly={!onSwitchProvider}
          offerPersistent
          disabled={disabled || switching || (running && !onSwitchProvider)}
          locked={running ? 'You can change this when the current turn finishes.' : undefined}
          starting={switching}
          onAddProvider={() => setAddingProvider(true)}
        />
      </PopoverContent>
    </Popover>
  </>;
}

/** Said beside Start new chat. Nothing has changed yet. */
function newChatReason(blocked: 'provider' | 'running' | 'model' | 'effort' | 'variant', next: ModelChoice, provider: string): string {
  const keep = 'Your current chat stays in history.';
  switch (blocked) {
    case 'provider': return `Starts a fresh chat on ${provider} with ${next.model.label}. ${keep}`;
    case 'running': return `This chat is working, so the change starts a fresh chat with ${next.model.label}. ${keep}`;
    case 'model': return `${provider} can't switch models once a chat has started, so this starts a fresh chat with ${next.model.label}. ${keep}`;
    case 'effort': return `${provider} can't change effort once a chat has started, so this starts a fresh chat with the effort you choose. ${keep}`;
    case 'variant': return `${provider} can't change variants once a chat has started, so this starts a fresh chat with the one you choose. ${keep}`;
  }
}

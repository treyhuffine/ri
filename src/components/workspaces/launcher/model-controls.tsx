'use client';

import { useState, type RefObject } from 'react';
import { focusModelPickerOnOpen, ModelChipLabel } from '@/components/chat-ui/model-picker/model-chip';
import { HarnessModelPicker } from '@/components/chat-ui/model-picker/harness-model-picker';
import { ModelProviderSetup } from '@/components/chat-ui/model-picker/model-provider-setup';
import { useModelDraft, type ModelChoice } from '@/components/chat-ui/model-picker/use-model-draft';
import { useHomeStorageScope } from '@/components/home/home-context';
import { HarnessMark } from '@/components/settings/harness-connection-ui';
import type { ModelSelection } from '@/components/settings/model-list';
import { ChipButton } from '@/components/system/chip-button';
import { Tip } from '@/components/ui/tip';
import type { DefaultEffortLevel, EffortLevel } from '@/db/types';
import { useHarnessModels } from '@/hooks/use-harness-models';
import { useShowModel } from '@/hooks/use-picker-rows';
import { useRecentModels } from '@/hooks/use-recent-models';
import { readProviderSpeed } from '@/lib/executions/provider-speed';
import { effortForModel, effortOptionsForModel, explicitVariantForModel, type ProviderId } from '@/lib/harness/options';
import { serviceTierForModel, serviceTierLabel } from '@/lib/harness/service-tiers';
import { ultracodeForModel } from '@/lib/harness/ultracode';
import { LauncherPicker } from './launcher-picker';

export interface LaunchHarnessSelection {
  harness: ProviderId;
  model: string;
  variant: string | null;
  effort: EffortLevel | null;
  serviceTier?: string | null;
  /** Absent when nothing has said yet, so the default's applies. */
  ultracode?: boolean;
}

/**
 * The model button for something that hasn't started: a new chat, a schedule,
 * the heartbeat, a message sent to a new chat. There's no chat to take over
 * yet, so any provider is a plain pick.
 */
export function ModelControl({
  rowRef, size = 'compact', className, selection, label, variant = null, effort = null, serviceTier, ultracode: savedUltracode = false,
  rememberedEfforts, offerPersistent, onChange, onEffortChange, disabled,
}: {
  /**
   * The full-width row this button sits in. The menu centers on it, so it stays
   * with the window it belongs to whichever side of the row the button is on.
   */
  rowRef: RefObject<HTMLElement | null>;
  size?: 'compact' | 'touch';
  className?: string;
  selection: ModelSelection;
  label: string;
  variant?: string | null;
  effort?: EffortLevel | null;
  serviceTier?: string | null;
  ultracode?: boolean | null;
  /** The effort last chosen on each provider, used when switching to it. */
  rememberedEfforts?: Record<string, DefaultEffortLevel>;
  /** For one new chat a person is starting. Anything that starts chats by itself leaves it off. */
  offerPersistent?: boolean;
  onChange: (next: LaunchHarnessSelection) => void;
  /** Only the effort changed, so a model left at its default stays that way. */
  onEffortChange: (effort: EffortLevel) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [addingProvider, setAddingProvider] = useState(false);
  const ultracode = savedUltracode === true;
  const storageScope = useHomeStorageScope();
  useRecentModels();
  const { models } = useHarnessModels(selection.harness);
  const currentModel = models.find(option => option.id === selection.model) ?? null;
  const currentEffort = effortOptionsForModel(selection.harness, currentModel).find(option => option.id === effort);
  const variantLabel = variant ? currentModel?.variants?.find(option => option.id === variant)?.name ?? variant : undefined;
  // An omitted value initializes a new draft. Explicit NULL is a saved
  // legacy selection that still inherits the native provider setting.
  const speed = serviceTier === undefined ? serviceTierForModel(selection.harness, currentModel) : serviceTier;
  const saved: ModelChoice = {
    harness: selection.harness, model: { ...(currentModel ?? { id: selection.model }), label }, variant, effort, serviceTier: speed, ultracode,
  };

  const draft = useModelDraft({
    saved, open, onOpenChange: setOpen, showModel: useShowModel(),
    settingsFor: (harness, model) => {
      const here = harness === selection.harness;
      return {
        variant: explicitVariantForModel(model, null),
        effort: effortForModel(harness, model, rememberedEfforts?.[harness] ?? (here ? effort : null)),
        serviceTier: serviceTierForModel(harness, model, here ? speed : readProviderSpeed(harness, storageScope)),
        ultracode: ultracodeForModel(harness, model, here && ultracode),
      };
    },
    onApply: next => {
      const onlyEffort = next.harness === selection.harness && next.model.id === selection.model
        && next.variant === variant && next.serviceTier === speed && next.ultracode === ultracode;
      if (onlyEffort) { if (next.effort) onEffortChange(next.effort); return; }
      onChange({ harness: next.harness, model: next.model.id, variant: next.variant, effort: next.effort, serviceTier: next.serviceTier, ultracode: next.ultracode });
    },
  });

  return <>
    <ModelProviderSetup open={addingProvider} onOpenChange={setAddingProvider} onChoose={() => draft.setOpen(false)} />
    <LauncherPicker
      open={open}
      onOpenChange={draft.setOpen}
      title="Models"
      hideHeader
      anchorRef={rowRef}
      className="w-[min(640px,calc(100vw-1rem))] overflow-hidden p-0"
      // The picker scrolls its own lists. A second scroller here would leave its footer out of reach.
      style={{ maxHeight: 'none' }}
      onOpenAutoFocus={focusModelPickerOnOpen}
      trigger={
        <Tip label="Choose a model and adjust its settings">
          <ChipButton
            type="button"
            aria-label={`Model and settings: ${label}${currentEffort ? `, ${currentEffort.label} effort` : ''}${ultracode ? ', Ultracode' : ''}${variantLabel ? `, ${variantLabel} variant` : ''}${speed ? `, ${serviceTierLabel(speed)}` : ''}`}
            disabled={disabled}
            variant="secondary"
            size={size}
            className={className}
          >
            <HarnessMark id={selection.harness} />
            <ModelChipLabel model={label} effort={size === 'touch' ? currentEffort?.shortLabel : currentEffort?.label} variant={size === 'touch' ? undefined : variantLabel} speed={size === 'touch' ? undefined : speed} ultracode={ultracode} short={size === 'touch'} />
          </ChipButton>
        </Tip>
      }
    >
      <HarnessModelPicker saved={saved} draft={draft} offerPersistent={offerPersistent} disabled={disabled} onAddProvider={() => setAddingProvider(true)} />
    </LauncherPicker>
  </>;
}

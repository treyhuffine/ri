'use client';

/**
 * "Runs on": provider, model and effort for something that runs on a
 * schedule. A controlled picker built from the launcher's controls, so it
 * offers exactly the models and effort ladder a new execution would. Used by
 * the schedule form (`TriggerForm`) and by the heartbeat settings.
 *
 * Changing the model can switch provider, and that change always sends the
 * whole tuple (the picked model plus the effort resolved for it): the server
 * resets model and effort on a provider switch that doesn't restate them.
 */

import { useState, type RefObject } from 'react';
import { useHarnessModels } from '@/hooks/use-harness-models';
import {
  effortForModel,
  findProvider,
  lastingEffort,
} from '@/lib/harness/options';
import { readProviderEfforts } from '@/lib/executions/provider-effort';
import { ProviderIcon } from '@/components/settings/harness-connection-ui';
import { ModelControl } from '@/components/workspaces/launcher/launch-controls';
import type { DefaultEffortLevel } from '@/db/types';
import type { HarnessId } from '@/lib/harness/registry';

export interface RunsOnValue {
  provider: HarnessId | null;
  /** Null means the provider's default model. */
  model: string | null;
  /** Null means the model's default effort. */
  effort: DefaultEffortLevel | null;
  serviceTier?: string | null;
  ultracode?: boolean | null;
}

export interface RunsOnChange {
  provider?: HarnessId;
  model?: string | null;
  effort?: DefaultEffortLevel | null;
  serviceTier?: string | null;
  ultracode?: boolean;
}

export function RunsOnPicker({
  rowRef,
  value,
  onChange,
  disabled,
  error,
}: {
  /** The full-width row this sits in, which the model menu centers on. */
  rowRef: RefObject<HTMLElement | null>;
  value: RunsOnValue;
  onChange: (change: RunsOnChange) => void;
  disabled?: boolean;
  error?: string | null;
}) {
  // Lazy init is safe: this only renders on the client after data loads, so
  // there is no server render for localStorage to disagree with.
  const [efforts] = useState<Record<string, DefaultEffortLevel>>(readProviderEfforts);
  const { provider, model, effort: savedEffort } = value;
  const { models } = useHarnessModels(provider ?? undefined);

  if (!provider) {
    return (
      <p className="text-sm text-muted-foreground">
        Runs on a provider this version doesn&apos;t recognize.
      </p>
    );
  }

  const selectedModelOption = model ? models.find((m) => m.id === model) ?? null : null;
  // A null effort means "the model's default", so show that rather than an
  // empty control.
  const effort: DefaultEffortLevel | null =
    savedEffort
    ?? effortForModel(provider, selectedModelOption, null);

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-2 text-sm">
          <ProviderIcon id={provider} size={13} />
          {findProvider(provider)?.name ?? provider}
        </span>
        <ModelControl
          rowRef={rowRef}
          selection={{ harness: provider, model: model ?? '' }}
          label={selectedModelOption?.label ?? model ?? 'Default model'}
          rememberedEfforts={efforts}
          effort={effort}
          serviceTier={value.serviceTier ?? null}
          ultracode={value.ultracode}
          onEffortChange={(next) => onChange({ effort: lastingEffort(next) })}
          onChange={(next) => onChange({ provider: next.harness, model: next.model, effort: lastingEffort(next.effort), serviceTier: next.serviceTier, ultracode: next.ultracode })}
          disabled={disabled}
        />
      </div>
      {error && <p className="text-[12px] text-destructive">{error}</p>}
    </div>
  );
}

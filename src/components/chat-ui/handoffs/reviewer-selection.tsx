'use client';
import { NativeSelect } from '@/components/system/native-select';

import { Button } from '@/components/system/button';
import { useState } from 'react';
import { toast } from 'sonner';
import { HarnessMark } from '@/components/settings/harness-connection-ui';
import { ModelList } from '@/components/settings/model-list';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { useUserState } from '@/hooks/use-user-state';
import { useUpdateWorkspace } from '@/hooks/use-workspaces';
import { useHarnessModels } from '@/hooks/use-harness-models';
import { defaultEffortOptionsForModel, explicitEffortForModel, explicitVariantForModel, findProvider, type ModelOption } from '@/lib/harness/options';
import { ultracodeForModel } from '@/lib/harness/ultracode';
import { preferredWorkResultReviewerSelection, reviewerPreferenceHarness } from '@/lib/work-results/reviewer-selection-defaults';
import type { ReviewerOverrides } from '@/lib/api/results';
import type { DefaultEffortLevel, WorkspaceRecord, WorkspaceReviewDefaults } from '@/db/types';

type AssociatedWorkspace = Pick<WorkspaceRecord, 'id' | 'name' | 'reviewDefaults' | 'reviewBeforeHandoff'>;

export function ReviewerSelection({ value, onChange, associatedWorkspace, inheritedDefaults }: {
  value: ReviewerOverrides;
  onChange: (value: ReviewerOverrides) => void;
  associatedWorkspace?: AssociatedWorkspace | null;
  /** The settings form edits the preference itself, so it inherits normal defaults. */
  inheritedDefaults?: WorkspaceReviewDefaults | null;
}) {
  const { data: defaults } = useUserState();
  const update = useUpdateWorkspace();
  const agentDefaults = inheritedDefaults !== undefined ? inheritedDefaults : associatedWorkspace?.reviewDefaults;
  const harness = reviewerPreferenceHarness(value, agentDefaults, defaults);
  const catalog = useHarnessModels(harness, { catalog: true });
  const preferred = preferredWorkResultReviewerSelection(value, agentDefaults, defaults, {
    defaultModel: catalog.data?.defaultModel ?? null,
    defaultVariant: catalog.data?.defaultVariant ?? null,
    defaultEffort: catalog.data?.defaultEffort ?? null,
    defaultUltracode: catalog.data?.defaultUltracode ?? null,
  });
  const modelId = preferred.model ?? '';
  const model = catalog.models.find((option) => option.id === modelId) ?? null;
  const effortOptions = defaultEffortOptionsForModel(harness, model);
  const effort = preferred.effort ?? (model && effortOptions.length ? explicitEffortForModel(harness, model, null) : null);
  const variant = preferred.variant;
  const variants = model?.variants?.filter((option) => !option.disabled) ?? [];
  const [open, setOpen] = useState(false);
  const unavailable = model?.availability === 'unavailable' || (!!modelId && !!catalog.data && !model);
  const effortUnavailable = !!effort && !!catalog.data && !effortOptions.some((option) => option.id === effort);
  const variantUnavailable = !!variant && !!catalog.data && !variants.some((option) => option.id === variant);

  const pick = (nextHarness: typeof harness, option: ModelOption) => {
    const nextEffort = defaultEffortOptionsForModel(nextHarness, option).length ? explicitEffortForModel(nextHarness, option, nextHarness === harness ? effort : null) : null;
    const nextVariant = explicitVariantForModel(option, null);
    onChange({ harness: nextHarness, model: option.id, variant: nextVariant, effort: nextEffort });
    setOpen(false);
  };

  const saveForAgent = () => {
    if (!associatedWorkspace || !modelId || unavailable || effortUnavailable || variantUnavailable) return;
    update.mutate({ id: associatedWorkspace.id, reviewDefaults: { harness, model: modelId, variant: variant ?? null, effort: effort ?? null } }, {
      onSuccess: () => toast.success(`Reviewer saved for ${associatedWorkspace.name}`),
    });
  };
  const resetAgent = () => {
    if (!associatedWorkspace) return;
    update.mutate({ id: associatedWorkspace.id, reviewDefaults: null }, {
      onSuccess: () => { onChange({}); toast.success(`${associatedWorkspace.name} now inherits normal reviewer settings`); },
    });
  };

  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
        <HarnessMark id={harness} />
        <span>{modelId ? `${findProvider(harness)?.name ?? harness} · ${model?.label ?? modelId}${effort ? ` · ${effort}` : ''}${ultracodeForModel(harness, model, preferred.ultracode) ? ' · Ultracode' : ''}` : 'Your normal reviewer settings'}</span>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild><Button
            type="button"
            variant="link"
            size="xs"
          >Change</Button></PopoverTrigger>
          <PopoverContent align="start" className="w-80 max-h-[65vh] overflow-y-auto">
            <ModelList selectionOnly selected={{ harness, model: modelId }} onPick={pick} />
          </PopoverContent>
        </Popover>
        {Object.keys(value).length > 0 && <Button
          type="button"
          onClick={() => onChange({})}
          variant="link"
          size="xs"
        >Use inherited settings</Button>}
      </div>
      {unavailable && <p role="alert" className="text-destructive">{model?.availabilityReason ?? 'This reviewer choice is unavailable. Choose a supported model.'}</p>}
      {effortUnavailable && <p role="alert" className="text-destructive">Saved effort {effort} is unavailable for this reviewer. Choose a compatible effort.</p>}
      {variantUnavailable && <p role="alert" className="text-destructive">Saved variant {variant} is unavailable for this reviewer. Choose a compatible variant.</p>}
      {effortOptions.length > 0 && (
        <NativeSelect
          aria-label="Reviewer reasoning effort"
          disabled={!modelId}
          value={effort ?? ''}
          onChange={(event) =>
            onChange({
              ...value,
              harness,
              model: modelId,
              effort: event.target.value as DefaultEffortLevel,
            })
          }
          controlClassName="w-auto"
          label="Reasoning effort"
          orientation="horizontal"
          className="inline-flex w-auto"
        >
          {effort && !effortOptions.some((option) => option.id === effort) && (
            <option value={effort} disabled>
              {effort} (unavailable)
            </option>
          )}
          {effortOptions.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
      )}
      {variants.length > 0 && (
        <NativeSelect
          aria-label="Reviewer model variant"
          value={variant ?? ''}
          onChange={(event) =>
            onChange({ ...value, harness, model: modelId, variant: event.target.value || null })
          }
          controlClassName="w-auto"
          label="Variant"
          orientation="horizontal"
          className="ml-3 inline-flex w-auto"
        >
          <option value="">Default</option>
          {variant && !variants.some((option) => option.id === variant) && (
            <option value={variant} disabled>
              {variant} (unavailable)
            </option>
          )}
          {variants.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </NativeSelect>
      )}
      {associatedWorkspace && <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
        <span>{Object.keys(value).length ? 'This review uses your current choice.' : associatedWorkspace.reviewDefaults ? `Inherited from ${associatedWorkspace.name}.` : 'Inherited from your normal reviewer settings.'}</span>
        <Button
          type="button"
          onClick={saveForAgent}
          disabled={update.isPending || !modelId || unavailable || effortUnavailable || variantUnavailable}
          variant="link"
          size="xs"
        >Use for this agent</Button>
        {associatedWorkspace.reviewDefaults && <Button
          type="button"
          onClick={resetAgent}
          disabled={update.isPending}
          variant="link"
          size="xs"
        >Reset agent reviewer</Button>}
      </div>}
    </div>
  );
}

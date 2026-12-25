'use client';
import { StatusBadge } from '@/components/system/status-badge';


import { Field } from '@/components/system/field';
import { SelectField } from '@/components/system/select-field';

import { IconButton } from '@/components/system/icon-button';
import { HarnessPermissionNotice } from './harness-permission-notice';

import { SettingsSkeleton } from '@/components/settings/settings-skeleton';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/system/button';
import { Checkbox } from '@/components/ui/checkbox';

import { Select, SelectContent, SelectItem, SelectValue } from '@/components/system/select';
import type { DefaultEffortLevel } from '@/db/types';
import { useHarnessModels } from '@/hooks/use-harness-models';
import {
	useHarnesses,
	useRemoveCustomModel,
	useSaveHarnessModels,
	type HarnessSettingsView,
} from '@/hooks/use-harnesses';
import { useUserState } from '@/hooks/use-user-state';
import {
	effortForModel,
	defaultEffortOptionsForModel,
	type ModelOption,
} from '@/lib/harness/options';
import { harnessServerSnapshot, reconcileHarnessPaneDraft, type HarnessPaneDraft } from './harness-draft';
import { cn } from '@/lib/utils';
import { serviceTierForModel, serviceTierOptions } from '@/lib/harness/service-tiers';
import { offersUltracode, ultracodeForModel, ULTRACODE_HINT } from '@/lib/harness/ultracode';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Loader2, RefreshCw, Search, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CursorCredentialPanel } from './cursor-credential-panel';
import { ConnectionBadge, ConnectionPanel, ProviderIcon } from './harness-connection-ui';
import { OpenCodeProviderPanel } from './opencode-provider-panel';
import { PinModelInput } from './pin-model-input';
import { Switch } from '@/components/ui/switch';
import { Tip } from '@/components/ui/tip';
import { useSettingsStore } from './settings-store';

/**
 * Every harness as one row that opens in place: its sign-in, the models it
 * shows and its own default. The global default model is its own section
 * above (`DefaultModelSection`).
 */
export function HarnessSettingsPanel() {
  const { anchor, requestId } = useSettingsStore();
  const { data: userState } = useUserState();
  const { data, isLoading } = useHarnesses();
  const target = useRef<HTMLDivElement>(null);
  const focusedRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!anchor || isLoading || !target.current || focusedRequest.current === requestId) return;
    const frame = requestAnimationFrame(() => {
      target.current?.querySelector<HTMLButtonElement>('[data-slot="accordion-trigger"]')?.focus({ preventScroll: true });
      target.current?.scrollIntoView({ block: 'nearest' });
      focusedRequest.current = requestId;
    });
    return () => cancelAnimationFrame(frame);
  }, [anchor, isLoading, requestId]);

  return (
    <section className="@container space-y-3 text-[12px]">
      <header className="space-y-0.5">
        <h3 className="text-[13px] font-semibold text-foreground">Harnesses and models</h3>
        <p className="text-[11px] text-muted-foreground/85">
          Connect each harness, choose the models it shows, and set its own default.
        </p>
      </header>

      {isLoading || !data ? <SettingsSkeleton rows={5} /> : (
        <Accordion key={`${anchor}:${requestId}`} type="multiple" defaultValue={anchor ? [anchor] : []} className="rounded-lg">
          {data.harnesses.map((harness) => (
            <AccordionItem ref={anchor === harness.id ? target : undefined} key={harness.id} value={harness.id} data-harness-row={harness.id}>
              <AccordionTrigger className="items-center gap-3 p-3 hover:no-underline">
                <span className="flex min-w-0 flex-1 items-center gap-2.5">
                  <ProviderIcon id={harness.id} />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-[12.5px] font-semibold text-foreground">{harness.name}</span>
                      <ConnectionBadge harness={harness.id} />
                    </span>
                    <span className="block truncate text-[11px] font-normal text-muted-foreground">
                      {harness.description}
                    </span>
                  </span>
                </span>
              </AccordionTrigger>
              <AccordionContent className="h-auto pb-3 [&_p:not(:last-child)]:mb-0 [&_a]:no-underline">
                <HarnessPane
                  key={`${harness.id}:${harness.settings.updatedAt}`}
                  harness={harness}
                  globalDefaultModel={userState?.defaultHarness === harness.id ? userState.defaultModel ?? null : null}
                />
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      )}
    </section>
  );
}

/**
 * One harness, opened: its sign-in, the models it shows, and its own default,
 * used when something picks this harness without a model. Separate from the
 * global default model, even on the global default's harness.
 */
function HarnessPane({
  harness,
  globalDefaultModel,
}: {
  harness: HarnessSettingsView;
  /** The global default model, when it's on this harness. It stays visible. */
  globalDefaultModel: string | null;
}) {
  const catalog = useHarnessModels(harness.id, { catalog: true });
  const save = useSaveHarnessModels();
  const removeCustom = useRemoveCustomModel();
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [draft, setDraft] = useState<HarnessPaneDraft | null>(null);
  const ultracodeId = useId();

  const serverSnapshot = useMemo<HarnessPaneDraft>(
    () => harnessServerSnapshot(catalog.data, harness.settings),
    [catalog.data, harness.settings],
  );

  const currentDraft = useMemo<HarnessPaneDraft>(
    () => (draft
      ? reconcileHarnessPaneDraft(harness.id, draft, serverSnapshot, catalog.models, true)
      : serverSnapshot),
    [catalog.models, draft, harness.id, serverSnapshot],
  );
  const { enabled, defaultModel, defaultVariant, defaultEffort, defaultServiceTier, defaultUltracode } = currentDraft;
  const updateDraft = (updater: (prev: HarnessPaneDraft) => HarnessPaneDraft) =>
    setDraft((prev) => updater(prev
      ? reconcileHarnessPaneDraft(harness.id, prev, serverSnapshot, catalog.models, true)
      : serverSnapshot));

  const selectedDefault = catalog.models.find((model) => model.id === defaultModel) ?? null;
  const variants = selectedDefault?.variants?.filter((variant) => !variant.disabled) ?? [];
  const efforts = defaultEffortOptionsForModel(harness.id, selectedDefault);
  const speeds = serviceTierOptions(selectedDefault);
  const effectiveDefaultEffort = selectedDefault
    ? effortForModel(harness.id, selectedDefault, defaultEffort)
    : defaultEffort;
  const offersUltra = offersUltracode(harness.id, selectedDefault, defaultUltracode);
  const effectiveUltracode = selectedDefault ? ultracodeForModel(harness.id, selectedDefault, defaultUltracode) : defaultUltracode;
  const dirty =
    [...serverSnapshot.enabled].sort().join('\n') !== [...enabled].sort().join('\n')
    || defaultModel !== serverSnapshot.defaultModel
    || defaultVariant !== serverSnapshot.defaultVariant
    || effectiveDefaultEffort !== serverSnapshot.defaultEffort
    || defaultServiceTier !== serverSnapshot.defaultServiceTier
    || effectiveUltracode !== serverSnapshot.defaultUltracode;

  const persist = async () => {
    try {
      await save.mutateAsync({
        harness: harness.id,
        enabledModelIds: enabled,
        defaultModel,
        defaultVariant,
        defaultEffort: effectiveDefaultEffort,
        defaultServiceTier,
        defaultUltracode: effectiveUltracode,
      });
      setDraft(null);
      toast.success(`${harness.name} models saved`);
    } catch (error) {
      toast.error('Could not save harness settings', {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <div className="space-y-4 text-[12px]">
      <p className="text-[10.5px] text-muted-foreground/75">
        {harness.runtime.binary.status === 'supported'
          ? `Runtime ${harness.runtime.binary.version ?? 'detected'}`
          : harness.runtime.binary.reason ?? `Runtime status: ${harness.runtime.binary.status}`}
      </p>

      <HarnessPermissionNotice harness={harness.id} />
      <ConnectionPanel harness={harness.id} showSignedIn />
      {harness.id === 'cursor' && <CursorCredentialPanel />}
      {harness.id === 'opencode' && <OpenCodeProviderPanel />}

      <div className="space-y-2 border-t border-border pt-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="font-medium text-foreground">Visible models</p>
            <p className="text-[10.5px] text-muted-foreground">
              {enabled.length} selected. The model menu lists these under All. Search there finds the rest.
            </p>
          </div>
          <Button
            type="button"
            disabled={refreshing}
            onClick={() => {
              setRefreshing(true);
              void catalog.refresh().catch((error) => {
                toast.error('Could not refresh models', { description: error instanceof Error ? error.message : String(error) });
              }).finally(() => setRefreshing(false));
            }}
            variant="secondary"
            size="xs"
          >
            {refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            Refresh
          </Button>
        </div>
        <Field
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search models"
          leading={<Search />}
          className="relative"
          aria-label={'Search models'}
        />
        {/* Pinning saves on its own (the id has to exist before anything can
            validate against it), so the pending local edits mirror it rather
            than overwrite it on the next Save. */}
        <PinModelInput
          providerId={harness.id}
          onPinned={(model) => {
            setDraft((prev) => (prev
              ? {
                  ...prev,
                  enabled: [...new Set([...prev.enabled, model.id])],
                  defaultModel: prev.defaultModel ?? model.id,
                }
              : null));
            setQuery('');
          }}
        />
        <VirtualModelChecklist
          models={catalog.models}
          query={query}
          enabled={enabled}
          globalDefaultModel={globalDefaultModel}
          removing={removeCustom.isPending ? removeCustom.variables?.modelId ?? null : null}
          onRemove={(id) => {
            void removeCustom.mutateAsync({ harness: harness.id, modelId: id })
              .then(() => {
                setDraft((prev) => (prev
                  ? {
                      ...prev,
                      enabled: prev.enabled.filter((entry) => entry !== id),
                      defaultModel: prev.defaultModel === id ? null : prev.defaultModel,
                    }
                  : null));
              })
              .catch((error: unknown) => {
                toast.error(`Could not remove ${id}`, {
                  description: error instanceof Error ? error.message : String(error),
                });
              });
          }}
          onToggle={(id, checked) => {
            updateDraft((prev) => {
              const next = checked ? [...new Set([...prev.enabled, id])] : prev.enabled.filter((modelId) => modelId !== id);
              if (!checked && prev.defaultModel === id) {
                const fallbackId = next[0] ?? null;
                const fallbackModel = fallbackId ? catalog.models.find((entry) => entry.id === fallbackId) ?? null : null;
                return {
                  ...prev,
                  enabled: next,
                  defaultModel: fallbackId,
                  defaultVariant: fallbackModel?.variants?.find((variant) => variant.isDefault)?.id ?? null,
                  defaultEffort: effortForModel(harness.id, fallbackModel, prev.defaultEffort),
                  defaultServiceTier: serviceTierForModel(fallbackModel ?? undefined, prev.defaultServiceTier),
                };
              }
              if (checked && !prev.defaultModel) {
                const model = catalog.models.find((entry) => entry.id === id) ?? null;
                return {
                  ...prev,
                  enabled: next,
                  defaultModel: id,
                  defaultVariant: model?.variants?.find((variant) => variant.isDefault)?.id ?? null,
                  defaultEffort: effortForModel(harness.id, model, prev.defaultEffort),
                  defaultServiceTier: serviceTierForModel(model ?? undefined, prev.defaultServiceTier),
                };
              }
              return { ...prev, enabled: next };
            });
          }}
        />
        {!catalog.isLoading && catalog.models.length === 0 && (
          <p className="rounded-md border border-dashed border-border p-4 text-center text-[11px] text-muted-foreground">
            No models were discovered. Connect the provider and refresh the catalog.
          </p>
        )}
      </div>

      {enabled.length > 0 && (
        <div className="space-y-2 border-t border-border pt-3">
          <div>
            <p className="font-medium text-foreground">When something picks {harness.name} without a model</p>
            <p className="text-[10.5px] text-muted-foreground">
              {harness.name}’s own default, separate from the global default model above.
            </p>
          </div>
          <div className="grid gap-2 @min-[400px]:grid-cols-3">
            <LabeledSelect
              label="Model"
              value={defaultModel ?? enabled[0] ?? ''}
              options={enabled.map((id) => {
                const model = catalog.models.find((entry) => entry.id === id);
                const unavailable = model?.availability === 'unavailable';
                return {
                  id,
                  label: `${model?.label ?? id}${unavailable ? ' (Unavailable)' : ''}`,
                  disabled: unavailable,
                };
              })}
              onValue={(value) => {
                const model = catalog.models.find((entry) => entry.id === value) ?? null;
                updateDraft((prev) => ({
                  ...prev,
                  defaultModel: value,
                  defaultVariant: model?.variants?.find((variant) => variant.isDefault)?.id ?? null,
                  defaultEffort: effortForModel(harness.id, model, prev.defaultEffort),
                  defaultServiceTier: serviceTierForModel(model ?? undefined, prev.defaultServiceTier),
                }));
              }}
            />
            {variants.length > 0 && (
              <LabeledSelect
                label="Variant"
                value={defaultVariant ?? '__default'}
                options={[
                  { id: '__default', label: 'Provider default' },
                  ...variants.map((variant) => ({ id: variant.id, label: variant.name })),
                ]}
                onValue={(value) => updateDraft((prev) => ({ ...prev, defaultVariant: value === '__default' ? null : value }))}
              />
            )}
            {efforts.length > 0 && (
              <LabeledSelect
                label="Reasoning"
                value={effectiveDefaultEffort ?? selectedDefault?.defaultEffort ?? 'medium'}
                options={efforts.map((effort) => ({ id: effort.id, label: effort.label }))}
                onValue={(value) => updateDraft((prev) => ({ ...prev, defaultEffort: value as DefaultEffortLevel }))}
              />
            )}
            {(speeds.some(speed => speed.id !== 'default') || (defaultServiceTier && speeds.length > 0)) && (
              <LabeledSelect label="Speed" value={defaultServiceTier ?? 'default'}
                options={speeds} onValue={(value) => updateDraft((prev) => ({ ...prev, defaultServiceTier: value }))} />
            )}
          </div>
          {offersUltra && (
            <label className="flex cursor-pointer items-center justify-between gap-3 pt-1">
              <span className="min-w-0">
                <span id={`${ultracodeId}-name`} className="block text-[11.5px] text-foreground">Ultracode</span>
                <span id={`${ultracodeId}-hint`} className="block text-[10.5px] text-muted-foreground">{ULTRACODE_HINT}</span>
              </span>
              <Switch size="sm" checked={effectiveUltracode} aria-labelledby={`${ultracodeId}-name`} aria-describedby={`${ultracodeId}-hint`}
                onCheckedChange={(on) => updateDraft((prev) => ({ ...prev, defaultUltracode: on }))} />
            </label>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
        <Button
          type="button"
          disabled={save.isPending || !dirty || !defaultModel}
          onClick={() => void persist()}
          variant="primary"
          size="md"
        >
          {save.isPending && <Loader2 className="animate-spin" />}
          Save models
        </Button>
      </div>
    </div>
  );
}

function LabeledSelect({
  label,
  value,
  options,
  onValue,
}: {
  label: string;
  value: string;
  options: Array<{ id: string; label: string; disabled?: boolean }>;
  onValue: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onValue}>
        <SelectField className="w-full" label={label}>
          <SelectValue />
        </SelectField>
        <SelectContent>
          {options.map((option) => <SelectItem key={option.id} value={option.id} disabled={option.disabled}>{option.label}</SelectItem>)}
        </SelectContent>
      </Select>
  );
}

function VirtualModelChecklist({
  models,
  query,
  enabled,
  globalDefaultModel,
  removing,
  onToggle,
  onRemove,
}: {
  models: ModelOption[];
  query: string;
  enabled: string[];
  /** The global default model, when it's on this harness. It stays visible. */
  globalDefaultModel?: string | null;
  /** Id of the pinned model whose removal is in flight. */
  removing?: string | null;
  onToggle: (id: string, checked: boolean) => void;
  onRemove: (id: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return models;
    return models.filter((model) => [model.label, model.id, model.providerName, model.hint]
      .some((value) => value?.toLowerCase().includes(needle)));
  }, [models, query]);
  // TanStack Virtual intentionally returns imperative functions that the
  // React compiler does not memoize.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 48,
    overscan: 8,
    getItemKey: (index) => rows[index]?.id ?? index,
  });

  return (
    <div ref={scrollRef} className="ri-harness-settings-panel-frame max-h-72 min-h-0 overflow-y-auto rounded-md border border-border [scrollbar-width:thin]">
      <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const model = rows[virtualRow.index]!;
          const checked = enabled.includes(model.id);
          const isGlobalDefault = model.id === globalDefaultModel && checked;
          return (
            <div
              key={virtualRow.key}
              className="absolute left-0 top-0 flex w-full items-center gap-1 border-b border-border/60 pr-1.5 hover:bg-muted/40"
              style={{ height: virtualRow.size, transform: `translateY(${virtualRow.start}px)` }}
            >
              <label
                className={cn(
                  'flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-2.5 py-1.5',
                  model.availability === 'unavailable' && 'cursor-not-allowed opacity-60',
                )}
              >
                <Checkbox
                  checked={checked}
                  disabled={model.availability === 'unavailable' || isGlobalDefault}
                  onCheckedChange={(value) => onToggle(model.id, value === true)}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-foreground">
                    <span className="truncate">{model.label}</span>
                    {model.custom && (
                      <StatusBadge >
                        pinned
                      </StatusBadge>
                    )}
                    {isGlobalDefault && (
                      <Tip label="Your global default model stays visible. Change the default model to hide this one.">
                        <StatusBadge >
                          global default
                        </StatusBadge>
                      </Tip>
                    )}
                    {model.providerName && <span className="truncate text-[10px] font-normal text-muted-foreground">{model.providerName}</span>}
                  </span>
                  <span className="block truncate text-[10px] text-muted-foreground">
                    {model.availability === 'unavailable' ? model.availabilityReason : model.hint ?? model.id}
                  </span>
                </span>
              </label>
              {model.custom && (
                  <IconButton
                    type="button"
                    disabled={removing === model.id}
                    onClick={() => onRemove(model.id)}
                    label={`Unpin ${model.id}`}
                    tooltip={`Unpin ${model.id}`}
                    variant="ghost"
                    size="sm"
                  >
                    {removing === model.id
                      ? <Loader2 size={11} className="animate-spin" />
                      : <X size={11} />}
                  </IconButton>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

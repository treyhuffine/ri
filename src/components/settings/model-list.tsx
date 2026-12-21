'use client';
import { MenuAction } from '@/components/system/menu-action';
import { StatusBadge } from '@/components/system/status-badge';

import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { trpc } from '@/lib/trpc/client';
import { useExecutionRuntimeScope } from '@/components/home/execution-runtime-context';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ChevronRight, Loader2, MessageSquarePlus, RefreshCw, Settings2, X } from 'lucide-react';
import { toast } from 'sonner';
import { PROVIDERS, findProvider, type ModelOption, type ProviderId } from '@/lib/harness/options';
import { useHarnessConnection } from '@/hooks/use-harness-connection';
import { useHarnessModels } from '@/hooks/use-harness-models';
import { useRemoveCustomModel, useSaveHarnessModels } from '@/hooks/use-harnesses';
import { ProviderIcon, ConnectionBadge, ConnectionPanel } from './harness-connection-ui';
import { PinModelInput } from './pin-model-input';
import { HarnessPermissionNotice } from './harness-permission-notice';
import { cn } from '@/lib/utils';
import { Tip } from '@/components/ui/tip';

export interface ModelSelection {
  harness: ProviderId;
  model: string;
}

/**
 * Flat, all-providers-at-once model list (Cursor-style): every provider's
 * models visible simultaneously, grouped under provider headers, rather than
 * a two-level provider→model drill-down. Each group shows its live connection
 * state; a disconnected provider surfaces the login/check panel and its rows
 * are disabled until it's connected. Pure/controlled — the parent decides what
 * a pick means (set the default, or switch the session's provider).
 */
export function ModelList({
  selected,
  onPick,
  className,
  switchHintProvider,
  onManageModels,
  defaultSelection,
  selectionOnly: requestedSelectionOnly = false,
}: {
  selected: ModelSelection;
  onPick: (harness: ProviderId, model: ModelOption) => void;
  className?: string;
  /**
   * When set, every provider OTHER than this one is flagged in its header as
   * "new chat" — picking it switches the session (a fresh thread) rather than
   * pinning a model in place. The composer passes the session's current
   * provider; settings/onboarding omit it (there a pick just sets a default).
   */
  switchHintProvider?: ProviderId;
  /** Optional composer footer that opens the model allowlist settings. */
  onManageModels?: () => void;
  /**
   * The home's default, marked "default" in the list. The menus that pick
   * for one chat or execution pass it, so the default is visible where it
   * differs. Settings omits it: there the pick is the default.
   */
  defaultSelection?: { harness: ProviderId; model: string | null } | null;
  /** One request only. Picking does not change the global model catalog. */
  selectionOnly?: boolean;
}) {
  const { canConfigureModels } = useExecutionRuntimeScope();
  const selectionOnly = requestedSelectionOnly || !canConfigureModels;
  return (
    <div className={cn('space-y-3', className)}>
      {PROVIDERS.map((p) => (
        <ProviderGroup
          key={p.id}
          providerId={p.id}
          selected={selected}
          onPick={onPick}
          isSwitch={switchHintProvider != null && p.id !== switchHintProvider}
          defaultModel={defaultSelection?.harness === p.id ? defaultSelection.model : null}
          selectionOnly={selectionOnly}
        />
      ))}
      {onManageModels && (
        <Button
          type="button"
          onClick={onManageModels}
          variant="secondary"
          size="sm"
          className="flex w-full items-center justify-center gap-1.5"
        >
          <Settings2 size={11} />
          Manage models
        </Button>
      )}
    </div>
  );
}

function ProviderGroup({
  providerId,
  selected,
  onPick,
  isSwitch,
  defaultModel,
  selectionOnly,
}: {
  providerId: ProviderId;
  selected: ModelSelection;
  onPick: (harness: ProviderId, model: ModelOption) => void;
  isSwitch?: boolean;
  /** The home's default model, when it's on this provider. */
  defaultModel?: string | null;
  selectionOnly?: boolean;
}) {
  const { connection } = useHarnessConnection(providerId);
  const loadModels = connection.connected || providerId === selected.harness;
  const { models } = useHarnessModels(providerId, { enabled: loadModels });
  // Bundled models we ship auto-join the allowlist on upgrade (see
  // reconcileEnabledModels), so a new default sits in the main list, not behind
  // this drawer. The drawer still backs everything the *provider* discovers
  // beyond our curated set — those stay one click away instead of one settings
  // trip away — plus typing in an exact model id.
  const catalog = useHarnessModels(providerId, { catalog: true, enabled: loadModels });
  const save = useSaveHarnessModels();
  const removeCustom = useRemoveCustomModel();
  const queryClient = useQueryClient();
  const [showMore, setShowMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const connected = connection.connected;
  const provider = findProvider(providerId)!;
  // Pinned ids sort above the catalog: they are the one part of this list the
  // user typed themselves, and an exact pin is meant to win over the tier
  // alias it was created to bypass.
  const rows = [...models.filter((m) => m.custom), ...models.filter((m) => !m.custom)];
  const hidden = catalog.models.filter(
    (m) => !m.enabled && m.availability !== 'unavailable',
  );

  /**
   * Reveal-and-use. Picking from the drawer also turns the model on, so a
   * narrowed allowlist repairs itself in place. Requiring a settings round trip
   * is what let a stale allowlist survive for months in the first place.
   */
  const revealAndPick = async (model: ModelOption) => {
    const settings = catalog.data;
    try {
      await save.mutateAsync({
        harness: providerId,
        enabledModelIds: [...(settings?.enabledModelIds ?? []), model.id],
        // Carry the rest of the tuple through untouched. Omitting these makes
        // the route resolve them from scratch, which silently discards the
        // user's configured default variant and effort.
        defaultModel: settings?.defaultModel ?? model.id,
        defaultVariant: settings?.defaultVariant ?? null,
        defaultEffort: settings?.defaultEffort ?? null,
      });
    } catch (error) {
      toast.error(`Could not turn on ${model.label}`, {
        description: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    // Settle the allowlist read before handing off. Consumers resolve the id
    // against the enabled list, so picking on a stale one lands on the wrong
    // model — silently, because resolution falls back rather than throwing.
    await queryClient.refetchQueries({ queryKey: trpc.harness.modelsGet.pathKey() });
    onPick(providerId, model);
  };

  /**
   * Unpin. Nothing else can resolve a hand-typed id, so removing the one in
   * use has to hand the selection somewhere — otherwise the session keeps a
   * model that no longer exists anywhere and only says so on the next send.
   */
  const unpin = async (model: ModelOption) => {
    let settings;
    try {
      ({ settings } = await removeCustom.mutateAsync({ harness: providerId, modelId: model.id }));
    } catch (error) {
      toast.error(`Could not remove ${model.id}`, {
        description: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (selected.harness !== providerId || selected.model !== model.id) return;
    // A pin that shadowed a real catalog model outlives its own removal, so
    // there is nothing to hand off — the selection still resolves.
    if (settings.enabledModels.includes(model.id)) return;
    const fallback = rows.find((m) => m.id !== model.id && m.availability !== 'unavailable');
    if (fallback) onPick(providerId, fallback);
  };

  return (
    <div>
      <div className="mb-1 flex items-center gap-2 px-1">
        <ProviderIcon id={providerId} size={13} />
        <span className="text-[12px] font-semibold text-foreground">{provider.name}</span>
        {isSwitch && (
          <Tip label="Picking this provider starts a fresh chat">
            <span
              className="inline-flex items-center gap-0.5 text-[10px] font-medium text-muted-foreground/70"
            >
              <MessageSquarePlus size={10} />
              new chat
            </span>
          </Tip>
        )}
        <ConnectionBadge harness={providerId} className="ml-auto" />
        {loadModels && <Button type="button" variant="ghost" size="xs"
          aria-label={`Refresh ${provider.name} models`} disabled={refreshing || catalog.data?.catalogRefreshing}
          onClick={() => {
            setRefreshing(true);
            void catalog.refresh().catch(error => toast.error('Could not refresh models', {
              description: error instanceof Error ? error.message : String(error),
            })).finally(() => setRefreshing(false));
          }}>
          {refreshing || catalog.data?.catalogRefreshing ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
          Refresh
        </Button>}
      </div>

      {/* Shows the login/check CTA only when the provider isn't cleanly connected. */}
      <ConnectionPanel harness={providerId} />
      <HarnessPermissionNotice harness={providerId} />

      <div className={cn('mt-1', !connected && 'opacity-50')}>
        {rows.map((m) => (
          <ModelRow
            key={m.id}
            model={m}
            selected={selected.harness === providerId && selected.model === m.id}
            isDefault={defaultModel === m.id}
            disabled={!connected || m.availability === 'unavailable'}
            title={m.availabilityReason}
            onSelect={() => onPick(providerId, m)}
            onRemove={!selectionOnly && m.custom ? () => void unpin(m) : undefined}
            removePending={removeCustom.isPending && removeCustom.variables?.modelId === m.id}
          />
        ))}

        {/* Always available, even with nothing hidden: this drawer is also
            where a model id gets typed in, and that has to stay reachable
            when the allowlist already shows everything the catalog knows. */}
        <Button
          type="button"
          onClick={() => setShowMore((open) => !open)}
          variant="ghost"
          size="sm"
          className="mt-0.5 flex w-full items-center gap-1 justify-start"
        >
          <ChevronRight
            size={10}
            className={cn('transition-transform', showMore && 'rotate-90')}
          />
          {showMore
            ? 'Show less'
            : hidden.length > 0
              ? selectionOnly ? `${hidden.length} more models` : `${hidden.length} more · pin a model ID`
              : selectionOnly ? 'More models' : 'Pin a model ID'}
        </Button>
        {showMore && (
          <>
            {!selectionOnly && <PinModelInput
              providerId={providerId}
              disabled={!connected}
              onPinned={(model) => {
                setShowMore(false);
                onPick(providerId, model);
              }}
            />}
            {hidden.map((m) => (
              <ModelRow
                key={m.id}
                model={m}
                selected={false}
                disabled={!connected || (!selectionOnly && save.isPending)}
                muted
                pending={save.isPending && save.variables?.enabledModelIds.includes(m.id)}
                title={selectionOnly ? `Use ${m.label} for this request` : `Turn on ${m.label} and use it`}
                onSelect={() => selectionOnly ? onPick(providerId, m) : void revealAndPick(m)}
                // A pin the user has since hidden still needs a way out, or
                // it can only be cleared from settings.
                onRemove={!selectionOnly && m.custom ? () => void unpin(m) : undefined}
                removePending={removeCustom.isPending && removeCustom.variables?.modelId === m.id}
              />
            ))}
          </>
        )}
      </div>
    </div>
  );
}

function ModelRow({
  model,
  selected,
  isDefault,
  disabled,
  muted,
  pending,
  title,
  onSelect,
  onRemove,
  removePending,
}: {
  model: ModelOption;
  selected: boolean;
  /** The home's default (`ModelList`'s `defaultSelection`). */
  isDefault?: boolean;
  disabled?: boolean;
  /** A row from the hidden drawer: present, but visibly not part of the set. */
  muted?: boolean;
  pending?: boolean;
  title?: string;
  onSelect: () => void;
  /** Present on pinned rows only — the catalog's own models can't be removed. */
  onRemove?: () => void;
  removePending?: boolean;
}) {
  return (
    <div
      className={cn(
        'group/row relative rounded-md transition-colors',
        selected ? 'bg-primary/10' : !disabled && 'hover:bg-muted/50',
        muted && 'opacity-60 hover:opacity-100',
      )}
    >
      <Tip label={title ?? (model.custom ? `Pinned: ${model.id}` : undefined)}>
        <MenuAction density="compact"
          type="button"
          disabled={disabled}
          onClick={onSelect}
          className="flex w-full items-start gap-2.5 text-left disabled:cursor-not-allowed"
        >
          <div className="mt-0.5 flex h-4 w-4 flex-shrink-0 items-center justify-center">
            {pending && <Loader2 size={11} className="animate-spin text-muted-foreground" />}
            {!pending && selected && <Check size={12} className="text-primary" strokeWidth={3} />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[12px] font-medium text-foreground">{model.label}</span>
              {isDefault && (
                <Tip label="New chats start on it">
                  <span className="text-[9.5px] font-medium text-muted-foreground/80">
                    default
                  </span>
                </Tip>
              )}
              {model.custom && (
                <StatusBadge >
                  pinned
                </StatusBadge>
              )}
            </div>
            {model.hint && (
              <div
                className={cn(
                  'mt-0.5 text-[10.5px] leading-snug text-muted-foreground/80',
                  model.custom && 'truncate font-mono',
                )}
              >
                {model.hint}
              </div>
            )}
          </div>
        </MenuAction>
      </Tip>
      {onRemove && (
          <IconButton
            type="button"
            disabled={removePending}
            onClick={onRemove}
            label={`Unpin ${model.id}`}
            tooltip={`Unpin ${model.id}`}
            variant="ghost"
            size="sm"
            className="absolute right-1 top-1/2 -translate-y-1/2"
          >
            {removePending ? <Loader2 size={11} className="animate-spin" /> : <X size={11} />}
          </IconButton>
      )}
    </div>
  );
}

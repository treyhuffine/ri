'use client';
import { MenuAction } from '@/components/system/menu-action';
import { Field } from '@/components/system/field';
import { Button } from '@/components/system/button';

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  Check,
  Loader2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  MessageSquarePlus,
  Settings2,
  RefreshCw,
  Zap,
  X,
  Plus,
  Star,
} from 'lucide-react';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
} from '@/components/ui/command';
import { useViewportTier } from '@/hooks/use-viewport-tier';
import { cn } from '@/lib/utils';
import { ModelMenuList } from './model-menu-list';
import { HarnessIcon } from '@/components/settings/harness-connection-ui';
import { Tip } from '@/components/ui/tip';
import { TOUCH_FIRST_QUERY, useTouchFirst } from '@/hooks/use-touch-first';
import { dismissOpenSuggestions } from '@/components/chat/editor/suggestion/escape-guard';
import type { EffortLevel } from '@/db/types';
import { serviceTierLabel, type ServiceTierOption } from '@/lib/harness/service-tiers';
import {
  findProvider,
  type EffortOption,
  type ModelOption,
  type ProviderId,
} from '@/lib/harness/options';

/** Native tier ids, including provider-advertised future tiers. */
export type SpeedMode = string;
export interface SpeedControl {
  value: SpeedMode | null;
  modes: readonly SpeedMode[];
  options?: readonly ServiceTierOption[];
  onChange: (mode: SpeedMode) => void;
  pending?: boolean;
}

/**
 * On a phone or tablet the menu opens without focusing search, so the
 * on-screen keyboard stays down until you tap it. A computer focuses search,
 * so typing filters the list at once. Suggestions close before either, so
 * their higher layer cannot cover the menu. The draft stays as typed.
 */
export function focusModelMenuOnOpen(event: Event) {
  dismissOpenSuggestions();
  if (event.currentTarget instanceof HTMLElement) {
    const target = window.matchMedia(TOUCH_FIRST_QUERY).matches
      ? event.currentTarget : event.currentTarget.querySelector<HTMLElement>('[cmdk-input]');
    if (target) { event.preventDefault(); target.focus({ preventScroll: true }); }
  }
}

/**
 * A model picked from the list, waiting on its effort. The menu shows the
 * model with its effort levels in place of the list, so a wrong pick is
 * obvious and Back undoes it.
 */
export interface ModelMenuPick {
  harness: ProviderId;
  /** The picked model's name. */
  label: string;
  efforts: readonly EffortOption[];
  /** The effort the pick gets unless another is chosen. */
  effort: EffortLevel | null;
  /** One line about another setting the pick changes. */
  note?: string;
  /**
   * The pick starts a new chat. Choosing an effort marks it, and Start new
   * chat applies both. Without this, choosing an effort applies the pick.
   */
  newChat?: {
    title: string;
    description: string;
    pending?: boolean;
    /** Only another effort is worth a new chat, so Start waits for one. */
    requireChange?: boolean;
    onStart: (effort: EffortLevel | null) => void;
  };
  onChoose?: (effort: EffortLevel | null) => void;
  /** Returns to the list without applying the pick. */
  onBack: () => void;
}

export type ModelMenuView = 'all' | 'favorites' | ProviderId;
const ProviderFilter = createContext<ModelMenuView>('all');
export function useModelMenuView() { return useContext(ProviderFilter); }

type SettingScreen = 'effort' | 'speed' | 'variant';

interface Choice {
  id: string;
  label: string;
  hint?: string;
  disabled?: boolean;
}

/** Shared presentation for chats, new chats, schedules and the gallery. */
export function ModelMenuContent({ children, current, providers = [], pick, effort, efforts = [],
  onEffortChange, variant, speed, disabled, onManageModels, onRefreshModels,
  refreshingModels, onOpenEffort, onClose, onAddProvider, footer,
}: {
  children: ReactNode;
  current?: { harness: ProviderId; label: string };
  providers?: readonly ProviderId[];
  pick?: ModelMenuPick | null;
  effort?: EffortLevel | null;
  efforts?: readonly EffortOption[];
  onEffortChange?: (effort: EffortLevel) => void;
  variant?: { value: string | null; options: NonNullable<ModelOption['variants']>; onChange: (id: string) => void };
  speed?: SpeedControl;
  disabled?: boolean;
  onManageModels?: () => void;
  onRefreshModels?: (providers: readonly ProviderId[]) => void;
  refreshingModels?: boolean;
  onOpenEffort?: () => void;
  onClose?: () => void;
  onAddProvider?: () => void;
  footer?: ReactNode;
}) {
  const touch = useTouchFirst();
  const tier = useViewportTier();
  const wide = tier === 'tablet' || tier === 'desktop';
  const root = useRef<HTMLDivElement>(null);
  const [screen, setScreen] = useState<SettingScreen | null>(null);
  const [view, setView] = useState<ModelMenuView>('all');
  const [searchMode, setSearchMode] = useState(false);
  const covered = Boolean(pick) || screen !== null;
  const title = current?.label ?? 'Model';
  const variants = variant?.options.filter(option => !option.disabled) ?? [];
  const speedChoices: readonly Choice[] = speed
    ? speed.options ?? speed.modes.map(id => ({ id, label: serviceTierLabel(id) })) : [];
  const showSpeed = speed && speedChoices.length > 1;
  const back = () => { if (pick) pick.onBack(); else setScreen(null); };
  const wasCovered = useRef(false);
  useEffect(() => {
    if (covered) { wasCovered.current = true; return; }
    if (!wasCovered.current) return;
    wasCovered.current = false;
    const target = touch ? root.current?.parentElement : root.current?.querySelector<HTMLElement>('[cmdk-input]');
    target?.focus({ preventScroll: true });
  }, [covered, touch]);
  useEffect(() => {
    if (!covered) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !root.current?.contains(document.activeElement)) return;
      event.preventDefault();
      if (pick) pick.onBack(); else setScreen(null);
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [covered, pick]);
  const settings = <>
    <div className="flex items-center gap-2 px-3 pb-1 pt-3">
      {current && <HarnessIcon id={current.harness} size={16} />}
      <span className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">{title}</span>
    </div>
    {efforts.length > 0 && onEffortChange && (onOpenEffort
      ? <SettingRow label="Effort" value={efforts.find(option => option.id === effort)?.label ?? 'Choose'} onOpen={onOpenEffort} disabled={disabled} />
      : <><div className="ri-model-effort-expanded"><ChoiceList label="Effort" value={effort ?? null} options={efforts.map(option => ({ id: option.id, label: option.label, hint: option.hint }))}
          onChoose={id => onEffortChange(id as EffortLevel)} disabled={disabled} touch={touch} /></div>
          <div className="ri-model-effort-compact"><SettingRow label="Effort" value={efforts.find(option => option.id === effort)?.label ?? 'Choose'} onOpen={() => setScreen('effort')} disabled={disabled} /></div></>)}
    {variants.length > 0 && variant && <SettingRow label="Variant" value={variants.find(option => option.id === variant.value)?.name ?? 'Default'} onOpen={() => setScreen('variant')} disabled={disabled} />}
    {showSpeed && wide && <SettingRow label="Speed" value={speed.pending ? 'Coming soon' : speed.value ? serviceTierLabel(speed.value) : 'Provider default'} onOpen={() => setScreen('speed')} disabled={disabled || speed.pending} />}
    {!efforts.length && !variants.length && !showSpeed && <p className="px-3 pb-3 text-xs text-muted-foreground">This model has no additional settings.</p>}
  </>;
  return <ProviderFilter.Provider value={view}>
    <div ref={root} data-model-picker className="flex min-h-0 max-h-[min(720px,calc(var(--radix-popover-content-available-height,100dvh)-1rem))] flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2">
        <span className="text-sm font-semibold">Models</span>
        {onClose && <Button type="button" variant="ghost" size={touch ? 'touch' : 'sm'} aria-label="Close models" onClick={onClose}><X size={16} /></Button>}
      </div>
      <div className={cn('flex min-h-0 flex-1 flex-col md:flex-row', !wide && covered && 'min-h-0')}>
        <div hidden={!wide && covered} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Command label="Search models" className="h-auto min-h-0 flex-1 rounded-none bg-transparent [&_[cmdk-input-wrapper]]:shrink-0 [&:has([data-model-loading])_[cmdk-empty]]:hidden">
            <Field asChild purpose="embedded"><CommandInput placeholder="Search all models" aria-label="Search models" onFocus={() => setSearchMode(true)} /></Field>
            <div className="shrink-0 overflow-x-auto border-b border-border px-2 py-2 [scrollbar-width:none]" onKeyDown={event => { if (event.key === 'Enter') event.stopPropagation(); }}>
              <div role="group" aria-label="Show models from" className="flex w-max gap-1">
                {([{ id: 'all', name: 'All' }, { id: 'favorites', name: 'Favorites' }, ...providers.map(id => ({ id, name: findProvider(id)?.name ?? id }))] as const).map(option => <Button key={option.id} type="button" aria-label={option.name} size={touch ? 'touch' : 'sm'} variant={view === option.id ? 'secondary' : 'ghost'} aria-pressed={view === option.id} onClick={() => setView(option.id)} className="shrink-0 gap-1.5">
                  {option.id === 'favorites' ? <Star size={13} /> : option.id !== 'all' ? <HarnessIcon id={option.id as ProviderId} size={14} /> : null}{option.name}
                </Button>)}
              </div>
            </div>
            <ModelMenuList><CommandEmpty className="px-3 py-8 text-center text-sm text-muted-foreground">{view === 'favorites' ? 'No favorites match. Find a model in All and use its star to keep it here.' : 'No models match. Try another name or provider.'}</CommandEmpty>{children}</ModelMenuList>
          </Command>
        </div>
        <div hidden={!wide && searchMode && !covered} className={cn('flex min-h-0 shrink-0 flex-col border-t border-border md:w-64 md:border-l md:border-t-0', wide && 'max-h-[520px]', !wide && covered && 'flex-1 shrink', !wide && !covered && 'max-h-[min(240px,30dvh)]')}>
          {pick ? <PickScreen key={`${pick.harness}:${pick.label}`} pick={pick} touch={touch} />
            : screen ? <MenuScreen harness={current?.harness} title={title} onBack={back} touch={touch}>
                <ChoiceList label={screen === 'effort' ? 'Effort' : screen === 'variant' ? 'Variant' : 'Speed'}
                  value={screen === 'effort' ? effort ?? null : screen === 'variant' ? variant?.value ?? null : speed?.value ?? null}
                  options={screen === 'effort' ? efforts.map(option => ({ id: option.id, label: option.label, hint: option.hint })) : screen === 'variant' ? variants.map(option => ({ id: option.id, label: option.name, hint: option.description })) : speedChoices}
                  disabled={disabled} touch={touch} onChoose={id => { if (screen === 'effort') onEffortChange?.(id as EffortLevel); else if (screen === 'variant') variant?.onChange(id); else speed?.onChange(id); setScreen(null); }} />
              </MenuScreen>
            : <div className="min-h-0 overflow-y-auto overscroll-contain p-1.5">{settings}</div>}
        </div>
      </div>
      {!wide && !pick && showSpeed && <div className="shrink-0 border-t border-border p-1"><SettingRow label="Speed" value={speed.pending ? 'Coming soon' : speed.value ? serviceTierLabel(speed.value) : 'Provider default'} onOpen={() => setScreen('speed')} disabled={disabled || speed.pending} /></div>}
      <div className="flex shrink-0 items-center gap-1 border-t border-border p-2">
        {onAddProvider && <Button type="button" variant="ghost" size={touch ? 'touch' : 'sm'} onClick={onAddProvider}><Plus size={14} />Add provider</Button>}
        {onRefreshModels && <Button type="button" aria-label="Refresh models" variant="ghost" size={touch ? 'touch' : 'sm'} onClick={() => onRefreshModels(view === 'all' || view === 'favorites' ? providers : [view])} disabled={refreshingModels}>
          {refreshingModels ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}<span className="hidden md:inline">Refresh models</span>
        </Button>}
        {onManageModels && <Button type="button" aria-label="Manage models" variant="ghost" size={touch ? 'touch' : 'sm'} onClick={onManageModels} className="ml-auto"><Settings2 size={14} /><span className="hidden md:inline">Manage models</span></Button>}
      </div>
      {footer && <div className="shrink-0 border-t border-border px-3 py-2">{footer}</div>}
    </div>
  </ProviderFilter.Provider>;
}

function SettingRow({
  label,
  value,
  onOpen,
  disabled,
}: {
  label: string;
  value: string;
  onOpen: (row: HTMLElement) => void;
  disabled?: boolean;
}) {
  return (
    <MenuAction
      type="button"
      disabled={disabled}
      aria-label={`${label}: ${value}`}
      onClick={(event) => onOpen(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowRight') return;
        event.preventDefault();
        onOpen(event.currentTarget);
      }}
      className="flex w-full items-center gap-2"
    >
      <span>{label}</span>
      <span className="ml-auto truncate text-muted-foreground">{value}</span>
      <ChevronRight size={13} className="shrink-0 text-muted-foreground/60" />
    </MenuAction>
  );
}

function PickScreen({ pick, touch }: { pick: ModelMenuPick; touch: boolean }) {
  const [marked, setMarked] = useState(pick.effort);
  const start = pick.newChat;
  return (
    <MenuScreen
      harness={pick.harness}
      title={start?.title ?? pick.label}
      description={start?.description}
      onBack={pick.onBack}
      touch={touch}
      footer={(
        <Button
          type="button"
          onClick={() => start ? start.onStart(marked) : pick.onChoose?.(pick.effort)}
          disabled={start?.pending || (start?.requireChange && marked === pick.effort)}
          variant="primary"
          size={touch ? 'touch' : 'md'}
          className="inline-flex w-full items-center justify-center gap-1.5"
        >
          {start?.pending ? (
            <Loader2 size={13} className="animate-spin" />
          ) : (
            start ? <MessageSquarePlus size={13} /> : <Check size={13} />
          )}
          <span className="min-w-0 truncate">{start ? 'Start new chat' : `Use ${pick.label}${pick.effort ? ' · ' + (pick.efforts.find(option => option.id === pick.effort)?.label ?? pick.effort) : ''}`}</span>
        </Button>
      )}
    >
      {pick.efforts.length > 0 && (
        <ChoiceList
          label="Effort"
          value={start ? marked : pick.effort}
          options={pick.efforts.map((option) => ({ id: option.id, label: option.label, hint: option.hint }))}
          disabled={start?.pending}
          touch={touch}
          onChoose={(id) => {
            if (start) setMarked(id as EffortLevel);
            else pick.onChoose?.(id as EffortLevel);
          }}
        />
      )}
      {pick.note && (
        <p className="px-2.5 pt-2 text-[11px] leading-snug text-muted-foreground pointer-coarse:text-[13px]">
          {pick.note}
        </p>
      )}
    </MenuScreen>
  );
}

/** One step in from the list: Back, the model it's about, and its choices. */
function MenuScreen({
  harness,
  title,
  description,
  onBack,
  touch,
  footer,
  children,
}: {
  harness?: ProviderId;
  title: string;
  description?: string;
  onBack: () => void;
  touch: boolean;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const screen = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = screen.current;
    const target =
      element?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not(:disabled)') ??
      element?.querySelector<HTMLElement>('[role="menuitemradio"]:not(:disabled)') ??
      element?.querySelector<HTMLElement>('[data-screen-footer] button:not(:disabled)') ??
      element?.querySelector<HTMLElement>('[data-screen-back]');
    target?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      ref={screen}
      role="group"
      aria-label={title}
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft') return;
        event.preventDefault();
        onBack();
      }}
    >
      <div className="shrink-0 border-b border-border p-1.5">
        <MenuAction
          type="button"
          data-screen-back=""
          aria-label="Back to models"
          size={touch ? 'touch' : undefined}
          muted
          onClick={onBack}
          className="flex w-full items-center gap-1"
        >
          <ChevronLeft size={15} className="-ml-1 shrink-0" />
          Models
        </MenuAction>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        <div className="flex items-center gap-2 px-2.5 pb-1 pt-1.5">
          {harness && <HarnessIcon id={harness} size={16} className="text-muted-foreground" />}
          <span className="min-w-0 [overflow-wrap:anywhere] text-[13px] font-semibold text-foreground pointer-coarse:text-[15px]">
            {title}
          </span>
        </div>
        {description && (
          <p className="px-2.5 pb-1 text-[11px] leading-snug text-muted-foreground pointer-coarse:text-[13px]">
            {description}
          </p>
        )}
        {children}
      </div>
      {footer && (
        <div data-screen-footer="" className="shrink-0 border-t border-border p-2">
          {footer}
        </div>
      )}
    </div>
  );
}

/** One choice applies at once. Arrow keys move between choices, Enter or a tap picks. */
function ChoiceList({
  label,
  value,
  options,
  onChoose,
  disabled,
  touch,
}: {
  label: string;
  value: string | null;
  options: readonly Choice[];
  onChoose: (id: string) => void;
  disabled?: boolean;
  touch: boolean;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const focusable =
    options.find((option) => option.id === value && !option.disabled)?.id ??
    options.find((option) => !option.disabled)?.id;
  const move = (event: ReactKeyboardEvent) => {
    const items = [
      ...(list.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]:not(:disabled)') ?? []),
    ];
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next: number;
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = index <= 0 ? items.length - 1 : index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else return;
    event.preventDefault();
    items[next]?.focus();
  };
  return (
    <div className="pt-1">
      <div id={`${id}-label`} className="px-2.5 pb-1 pt-1 text-[10px] font-medium text-muted-foreground pointer-coarse:text-[12px]">
        {label}
      </div>
      <div
        ref={list}
        role="menu"
        aria-labelledby={`${id}-label`}
        onKeyDown={move}
        className="flex flex-col gap-0.5"
      >
        {options.map((option) => {
          const checked = option.id === value;
          const off = disabled || option.disabled;
          return (
            <MenuAction
              key={option.id}
              type="button"
              role="menuitemradio"
              aria-checked={checked}
              aria-labelledby={`${id}-${option.id}`}
              aria-describedby={option.hint ? `${id}-${option.id}-hint` : undefined}
              aria-disabled={off || undefined}
              disabled={off}
              tabIndex={option.id === focusable ? 0 : -1}
              size={touch ? 'touch' : undefined}
              onClick={() => onChoose(option.id)}
              className="flex w-full items-start gap-2"
            >
              <span className="min-w-0 flex-1">
                <span id={`${id}-${option.id}`} className="block">
                  {option.label}
                </span>
                {option.hint && (
                  <span
                    id={`${id}-${option.id}-hint`}
                    className="mt-0.5 block text-[10.5px] leading-snug text-muted-foreground pointer-coarse:text-[12.5px]"
                  >
                    {option.hint}
                  </span>
                )}
              </span>
              {checked && <Check size={14} className="mt-0.5 shrink-0" aria-hidden />}
            </MenuAction>
          );
        })}
      </div>
    </div>
  );
}

export function ModelMenuItem({
  harness,
  model,
  selected,
  isDefault,
  startsNewChat,
  disabled,
  pending,
  onSelect,
  favorite,
  onFavorite,
}: {
  harness: ProviderId;
  model: ModelOption;
  selected: boolean;
  isDefault?: boolean;
  startsNewChat?: boolean;
  disabled?: boolean;
  pending?: boolean;
  onSelect: () => void;
  favorite?: boolean;
  onFavorite?: () => void;
}) {
  const detailId = useId();
  return (
    <CommandItem
      value={`${harness}:${model.id}`}
      keywords={[model.label, harness, model.id]}
      onSelect={() => { if (!disabled && model.availability !== 'unavailable') onSelect(); }}
      disabled={disabled || model.availability === 'unavailable'}
      aria-disabled={disabled || model.availability === 'unavailable' || undefined}
      aria-describedby={detailId}
      aria-label={`${model.label}${startsNewChat ? ', new chat' : ''}`}
      className="min-h-12 gap-2.5 rounded-lg py-2.5 pl-3 pr-14 text-[13px] data-[selected=true]:bg-muted/70 pointer-coarse:min-h-14"
    >
      <HarnessIcon id={harness} size={15} className="text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block [overflow-wrap:anywhere]">{model.label}</span>
        <span id={detailId} className="block text-[11px] text-muted-foreground">{findProvider(harness)?.name ?? harness}{model.providerName ? ` · ${model.providerName}` : ''}</span>
        {model.availability === 'unavailable' && model.availabilityReason && <span className="block text-[11px] text-muted-foreground">{model.availabilityReason}</span>}
        {model.custom && (
          <span className="block truncate font-mono text-[10px] text-muted-foreground">
            {model.id}
          </span>
        )}
      </span>
      {onFavorite && <Button type="button" variant="ghost" size="touch" aria-label={`${favorite ? 'Remove' : 'Add'} ${model.label} ${favorite ? 'from' : 'to'} favorites`} aria-pressed={favorite}
        aria-disabled={false} aria-describedby={detailId}
        onClick={event => { event.stopPropagation(); onFavorite(); }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }} className="pointer-events-auto absolute right-1 top-1/2 shrink-0 -translate-y-1/2">
        <Star size={16} className={favorite ? 'fill-amber-500 text-amber-500' : 'text-muted-foreground'} />
      </Button>}
      {isDefault && (
        <span className="text-[10px] text-muted-foreground">default</span>
      )}
      {pending ? (
        <Loader2
          size={13}
          className="animate-spin"
          aria-label="Selecting model"
        />
      ) : model.availability === 'unavailable' ? (
        <span className="text-[10px] text-muted-foreground">Unavailable</span>
      ) : selected ? (
        <Check size={14} />
      ) : startsNewChat ? (
        <Tip label="Starts a fresh chat. Your current chat stays in history.">
          <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
            <MessageSquarePlus size={12} />
            new chat
          </span>
        </Tip>
      ) : null}
    </CommandItem>
  );
}

export function ModelMenuLabel({
  model,
  effort,
  variant,
  speed,
}: {
  model: string;
  effort?: string | null;
  /** A chosen variant's name. Its default shows nothing, like an unset effort. */
  variant?: string | null;
  speed?: SpeedMode;
}) {
  return (
    <>
      <span data-model-name className="min-w-0 max-w-40 truncate">{model}</span>
      {effort && <span className="text-muted-foreground/70">{effort}</span>}
      {variant && <span className="text-muted-foreground/70">{variant}</span>}
      {speed && speed !== 'default' && (
        <Zap
          size={11}
          className="text-amber-500"
          aria-label={serviceTierLabel(speed)}
        />
      )}
      <ChevronDown size={11} className="shrink-0 text-muted-foreground/60" />
    </>
  );
}


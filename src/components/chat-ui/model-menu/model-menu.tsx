'use client';
import { MenuAction } from '@/components/system/menu-action';
import { Field } from '@/components/system/field';
import { Button } from '@/components/system/button';
import { SegmentedControl } from '@/components/system/segmented-control';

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
} from 'lucide-react';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
} from '@/components/ui/command';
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
  if (!window.matchMedia(TOUCH_FIRST_QUERY).matches) return;
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) {
    event.currentTarget.focus({ preventScroll: true });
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
  onChoose?: (effort: EffortLevel) => void;
  /** Returns to the list without applying the pick. */
  onBack: () => void;
}

const ProviderFilter = createContext<ProviderId | null>(null);

/** The provider the menu is narrowed to, or null for every provider. */
export function useModelMenuProviderFilter() {
  return useContext(ProviderFilter);
}

type SettingScreen = 'effort' | 'speed' | 'variant';

interface Choice {
  id: string;
  label: string;
  hint?: string;
  disabled?: boolean;
}

/** Shared by the live composer and the isolated gallery. No saved or runtime state. */
export function ModelMenuContent({
  children,
  current,
  providers = [],
  pick,
  effort,
  efforts = [],
  onEffortChange,
  variant,
  speed,
  disabled,
  onManageModels,
  onRefreshModels,
  refreshingModels,
  onOpenEffort,
  footer,
}: {
  children: ReactNode;
  /** The selected model, named at the top of its settings. */
  current?: { harness: ProviderId; label: string };
  /** Providers listed in the menu. Two or more show a filter below search. */
  providers?: readonly ProviderId[];
  pick?: ModelMenuPick | null;
  effort?: EffortLevel | null;
  efforts?: readonly EffortOption[];
  onEffortChange?: (effort: EffortLevel) => void;
  variant?: {
    value: string | null;
    options: NonNullable<ModelOption['variants']>;
    onChange: (id: string) => void;
  };
  speed?: SpeedControl;
  disabled?: boolean;
  onManageModels?: () => void;
  onRefreshModels?: (providers: readonly ProviderId[]) => void;
  refreshingModels?: boolean;
  /**
   * Opens effort through the host's pick screen instead of this menu's own,
   * for a chat whose effort can only change in a new chat.
   */
  onOpenEffort?: () => void;
  footer?: ReactNode;
}) {
  const touch = useTouchFirst();
  const root = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const wasCovered = useRef(false);
  const [screen, setScreen] = useState<SettingScreen | null>(null);
  const [filter, setFilter] = useState<ProviderId | null>(null);
  const activeFilter = filter && providers.includes(filter) ? filter : null;
  const covered = Boolean(pick) || screen !== null;

  // Escape goes back one step from a screen. Radix closes the popover on
  // Escape unless something already handled the key, and its listener runs
  // in the document's capture phase, so this one runs on the window first.
  useEffect(() => {
    if (!covered) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const surface = root.current?.parentElement;
      const active = document.activeElement;
      if (!surface || (active && active !== document.body && !surface.contains(active))) return;
      event.preventDefault();
      if (pick) pick.onBack();
      else setScreen(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [covered, pick]);

  // Back from a screen returns focus to the row that opened it, or to search.
  useEffect(() => {
    if (covered) {
      wasCovered.current = true;
      return;
    }
    if (!wasCovered.current) return;
    wasCovered.current = false;
    const target = opener.current;
    opener.current = null;
    if (target?.isConnected && !target.matches(':disabled')) target.focus({ preventScroll: true });
    else if (!touch) root.current?.querySelector<HTMLElement>('[cmdk-input]')?.focus({ preventScroll: true });
    else root.current?.parentElement?.focus({ preventScroll: true });
  }, [covered, touch]);

  const open = (next: SettingScreen) => (row: HTMLElement) => {
    opener.current = row;
    setScreen(next);
  };
  const effortLabel =
    efforts.find((option) => option.id === effort)?.label ?? effort ?? 'Choose';
  const variants = variant?.options.filter((option) => !option.disabled) ?? [];
  const showSpeed = speed && (speed.modes.some(mode => mode !== 'default')
    || (speed.value && speed.value !== 'default' && speed.modes.includes('default')));
  const speedChoices: readonly Choice[] = speed
    ? speed.options ?? speed.modes.map((id) => ({ id, label: serviceTierLabel(id) }))
    : [];
  const settingsTitle = current?.label ?? 'Model';

  return (
    <ProviderFilter.Provider value={activeFilter}>
      <div
        ref={root}
        className="flex max-h-[min(720px,calc(var(--radix-popover-content-available-height,100dvh)-1rem))] min-h-0 min-w-0 flex-col"
      >
        {/* The list stays mounted under a screen, so Back finds its search and filter as they were. */}
        <div hidden={covered} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Command
            label="Search models"
            className="h-auto min-h-0 flex-1 rounded-none bg-transparent [&_[cmdk-input-wrapper]]:shrink-0"
          >
            <Field asChild purpose="embedded">
              <CommandInput placeholder="Search models" aria-label="Search models" />
            </Field>
            {providers.length > 1 && (
              <ProviderFilterRow
                providers={providers}
                value={activeFilter}
                onChange={setFilter}
                touch={touch}
              />
            )}
            <ModelMenuList>
              <CommandEmpty className="px-3 py-6 text-center text-[12px] text-muted-foreground">
                No supported models match.
              </CommandEmpty>
              {children}
            </ModelMenuList>
          </Command>
          <div className="shrink-0 border-t border-border p-1.5">
            {efforts.length > 0 && onEffortChange && (
              <SettingRow
                label="Effort"
                value={effortLabel}
                onOpen={onOpenEffort ? (row) => {
                  opener.current = row;
                  onOpenEffort();
                } : open('effort')}
                disabled={disabled}
              />
            )}
            {variant && variants.length > 0 && (
              <SettingRow
                label="Variant"
                value={
                  variants.find((option) => option.id === variant.value)?.name ??
                  'Default'
                }
                onOpen={open('variant')}
                disabled={disabled}
              />
            )}
            {showSpeed && (
              <SettingRow
                label="Speed"
                value={speed.pending ? 'Coming soon' : speed.value ? speed.options?.find(option => option.id === speed.value)?.label ?? serviceTierLabel(speed.value) : 'Provider default'}
                onOpen={open('speed')}
                disabled={disabled || speed.pending}
              />
            )}
            {onRefreshModels && <MenuAction type="button"
              onClick={() => onRefreshModels(activeFilter ? [activeFilter] : providers)}
              disabled={refreshingModels} className="flex w-full items-center gap-2">
              {refreshingModels ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              Refresh models
            </MenuAction>}
            {onManageModels && <MenuAction
              type="button"
              onClick={onManageModels}
              className="flex w-full items-center gap-2"
            >
              <Settings2 size={13} />
              Manage models
              <span className="ml-auto text-[10.5px] text-muted-foreground/70">
                Show or hide
              </span>
            </MenuAction>}
          </div>
          {footer && (
            <div className="shrink-0 border-t border-border px-2.5 pb-0.5 pt-2">
              {footer}
            </div>
          )}
        </div>
        {/* A screen fits its choices, so on a phone they sit just above the button, in thumb reach. */}
        {covered && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {pick ? (
              <PickScreen key={`${pick.harness}:${pick.label}`} pick={pick} touch={touch} />
            ) : screen === 'effort' && onEffortChange ? (
              <MenuScreen harness={current?.harness} title={settingsTitle} onBack={() => setScreen(null)} touch={touch}>
                <ChoiceList
                  label="Effort"
                  value={effort ?? null}
                  options={efforts.map((option) => ({ id: option.id, label: option.label, hint: option.hint }))}
                  disabled={disabled}
                  touch={touch}
                  onChoose={(id) => {
                    onEffortChange(id as EffortLevel);
                    setScreen(null);
                  }}
                />
              </MenuScreen>
            ) : screen === 'variant' && variant ? (
              <MenuScreen harness={current?.harness} title={settingsTitle} onBack={() => setScreen(null)} touch={touch}>
                <ChoiceList
                  label="Variant"
                  value={variant.value}
                  options={variants.map((option) => ({ id: option.id, label: option.name, hint: option.description }))}
                  disabled={disabled}
                  touch={touch}
                  onChoose={(id) => {
                    variant.onChange(id);
                    setScreen(null);
                  }}
                />
              </MenuScreen>
            ) : screen === 'speed' && speed ? (
              <MenuScreen harness={current?.harness} title={settingsTitle} onBack={() => setScreen(null)} touch={touch}>
                <ChoiceList
                  label="Speed"
                  value={speed.value}
                  options={speedChoices}
                  disabled={disabled || speed.pending}
                  touch={touch}
                  onChoose={(id) => {
                    speed.onChange(id as SpeedMode);
                    setScreen(null);
                  }}
                />
              </MenuScreen>
            ) : null}
          </div>
        )}
      </div>
    </ProviderFilter.Provider>
  );
}

/** A tap narrows the list to one provider, without the on-screen keyboard. */
function ProviderFilterRow({
  providers,
  value,
  onChange,
  touch,
}: {
  providers: readonly ProviderId[];
  value: ProviderId | null;
  onChange: (provider: ProviderId | null) => void;
  touch: boolean;
}) {
  return (
    <div
      className="shrink-0 px-1.5 pt-1.5 [&_.ri-segment-label:empty]:hidden"
      onKeyDown={(event) => {
        // cmdk treats Enter anywhere in its tree as selecting the highlighted model.
        if (event.key === 'Enter') event.stopPropagation();
      }}
    >
      <SegmentedControl
        mode="choice"
        ariaLabel="Show models from"
        value={value ?? 'all'}
        onChange={(next) => onChange(next === 'all' ? null : next)}
        size={touch ? 'touch' : 'compact'}
        options={[
          { value: 'all', label: 'All' },
          ...providers.map((id) => {
            const name = findProvider(id)?.name ?? id;
            return {
              value: id,
              label: '',
              ariaLabel: name,
              hint: name,
              icon: <HarnessIcon id={id} size={14} />,
            };
          }),
        ]}
      />
    </div>
  );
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
      footer={start && (
        <Button
          type="button"
          onClick={() => start.onStart(marked)}
          disabled={start.pending || (start.requireChange && marked === pick.effort)}
          variant="primary"
          size={touch ? 'touch' : 'md'}
          className="inline-flex w-full items-center justify-center gap-1.5"
        >
          {start.pending ? (
            <Loader2 size={13} className="animate-spin" />
          ) : (
            <MessageSquarePlus size={13} />
          )}
          Start new chat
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
          <span className="min-w-0 truncate text-[13px] font-semibold text-foreground pointer-coarse:text-[15px]">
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
}: {
  harness: ProviderId;
  model: ModelOption;
  selected: boolean;
  isDefault?: boolean;
  startsNewChat?: boolean;
  disabled?: boolean;
  pending?: boolean;
  onSelect: () => void;
}) {
  return (
    <CommandItem
      value={`${harness}:${model.id}`}
      keywords={[model.label, harness, model.id]}
      onSelect={onSelect}
      disabled={disabled || model.availability === 'unavailable'}
      aria-label={`${model.label}${startsNewChat ? ', new chat' : ''}`}
      className="gap-2.5 rounded-md px-2.5 py-2 text-[12px] data-[selected=true]:bg-muted/70"
    >
      <HarnessIcon id={harness} size={15} className="text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{model.label}</span>
        {model.custom && (
          <span className="block truncate font-mono text-[10px] text-muted-foreground">
            {model.id}
          </span>
        )}
      </span>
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


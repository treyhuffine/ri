'use client';

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Check, ChevronLeft, ChevronRight, Loader2, MessageSquarePlus, Plus, RefreshCw, Settings2, Star, X } from 'lucide-react';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Button } from '@/components/system/button';
import { Field } from '@/components/system/field';
import { IconButton } from '@/components/system/icon-button';
import { MenuAction } from '@/components/system/menu-action';
import { SegmentedControl } from '@/components/system/segmented-control';
import { HarnessMark } from '@/components/settings/harness-connection-ui';
import { Kbd } from '@/components/ui/kbd';
import { Tip } from '@/components/ui/tip';
import { useTouchFirst } from '@/hooks/use-touch-first';
import { useViewportTier } from '@/hooks/use-viewport-tier';
import { MODEL_PICK_HOTKEYS, matchesHotkey } from '@/constants/commands';
import type { EffortLevel, ModelFavorite } from '@/db/types';
import { effortOptionsForModel, findProvider, type EffortOption, type ProviderId } from '@/lib/harness/options';
import type { ServiceTierOption } from '@/lib/harness/service-tiers';
import { cn } from '@/lib/utils';
import { firstView, pickerSections, rowKey, searchRows, type PickerRow, type PickerView } from './picker-sections';

export interface ModelPickerProps {
  rows: readonly PickerRow[];
  favorites: readonly ModelFavorite[];
  onFavorite: (row: PickerRow, favorite: boolean) => void;
  providers: readonly ProviderId[];
  /** What the menu is set to. A pick shows here at once and stays, however the menu closes. */
  selection: { harness: ProviderId; label: string; efforts: readonly EffortOption[]; effort: EffortLevel | null };
  onPick: (row: PickerRow) => void;
  onEffort: (effort: EffortLevel) => void;
  speed?: { value: string | null; options: readonly ServiceTierOption[]; onChange: (id: string) => void };
  /** The pick can't join this chat. Nothing changes until Start new chat. */
  newChat?: { reason: string; pending?: boolean; onStart: () => void; onCancel: () => void };
  onClose: () => void;
  /** Something was picked since the menu opened, so closing it reads as Done. */
  changed?: boolean;
  loading?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  onManage?: () => void;
  onAddProvider?: () => void;
  /** Shown only while the selection isn't the default. */
  makeDefault?: { hint: string; onMake: () => void };
}

/** A click on a star or a provider leaves the cursor in search, so typing still finds models. */
const keepFocus = (event: MouseEvent) => event.preventDefault();
const providerName = (id: ProviderId) => findProvider(id)?.name ?? id;

/**
 * One model menu, two shapes. A computer shows providers, models and effort
 * side by side. A phone shows one list, then the picked model's effort.
 */
export function ModelPicker(props: ModelPickerProps) {
  const { rows, favorites, onFavorite, providers, selection, newChat, onClose } = props;
  const touch = useTouchFirst();
  const tier = useViewportTier();
  const wide = tier === 'tablet' || tier === 'desktop';
  const roomy = touch || !wide;
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<PickerView>(() => firstView(rows, favorites));
  const [search, setSearch] = useState('');
  const [effortOpen, setEffortOpen] = useState(false);
  const [toEffort, setToEffort] = useState(0);
  const current = rows.find(row => row.current);
  const [active, setActive] = useState(current ? rowKey(current) : '');
  const searching = search.trim().length > 0;
  const sections = useMemo(() => searching
    ? [{ id: 'results', rows: searchRows(rows, favorites) }]
    : pickerSections(rows, favorites, view), [searching, rows, favorites, view]);
  const starred = useMemo(() => new Set(favorites.map(item => `${item.harness}:${item.modelId}`)), [favorites]);
  const numbered = useMemo(() => searching || roomy ? [] : sections.flatMap(section => section.rows)
    .filter(row => !row.disabled && row.model.availability !== 'unavailable').slice(0, MODEL_PICK_HOTKEYS.length), [searching, roomy, sections]);

  const show = (next: PickerView) => {
    const shown = pickerSections(rows, favorites, next).flatMap(section => section.rows);
    const start = shown.find(row => row.current) ?? shown[0];
    setSearch('');
    setView(next);
    setActive(start ? rowKey(start) : '');
  };
  // A new view starts at its top, not at the last view's scroll position.
  useLayoutEffect(() => {
    root.current?.querySelector('[cmdk-list]')?.scrollTo({ top: 0 });
  }, [view]);

  const pick = (row: PickerRow, done = false) => {
    if (row.disabled || row.model.availability === 'unavailable') return;
    props.onPick(row);
    if (row.startsNewChat) { setEffortOpen(true); setToEffort(value => value + 1); return; }
    if (done || effortOptionsForModel(row.harness, row.model).length === 0) { onClose(); return; }
    setEffortOpen(true);
    setToEffort(value => value + 1);
  };
  const back = () => {
    newChat?.onCancel();
    setEffortOpen(false);
    if (!touch) root.current?.querySelector<HTMLElement>('[cmdk-input]')?.focus({ preventScroll: true });
  };

  // The marked effort takes focus after a pick, so Enter keeps it.
  useEffect(() => {
    if (!toEffort) return;
    const pane = root.current?.querySelector('[data-effort-pane]');
    (pane?.querySelector<HTMLElement>('[aria-checked="true"]') ?? pane?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
  }, [toEffort]);

  // Radix closes on Escape from the document, so a step back is taken first.
  const stepBack = Boolean(newChat) || (!wide && effortOpen);
  useEffect(() => {
    if (!stepBack) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !root.current?.contains(document.activeElement)) return;
      event.preventDefault();
      back();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const onKeyDown = (event: KeyboardEvent) => {
    const index = MODEL_PICK_HOTKEYS.findIndex(hotkey => matchesHotkey(event, hotkey));
    if (index < 0 || !numbered[index]) return;
    event.preventDefault();
    event.stopPropagation();
    pick(numbered[index], true);
  };

  const list = (
    <CommandList className="min-h-0 max-h-none flex-1 overscroll-contain px-1.5 pb-1.5 [scrollbar-width:thin]">
      <CommandEmpty className="flex flex-col items-center gap-2 px-3 py-8 text-center text-[13px] text-muted-foreground">
        {props.loading ? 'Loading models...' : <>No models match.
          {props.onRefresh && <Button type="button" size={roomy ? 'touch' : 'sm'} onClick={props.onRefresh} disabled={props.refreshing}>
            <RefreshCw className={cn(props.refreshing && 'animate-spin')} />Check for new models</Button>}</>}
      </CommandEmpty>
      {sections.map(section => (
        <CommandGroup key={section.id} heading={'heading' in section ? section.heading : undefined} className="px-0 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[11px]">
          {section.rows.map(row => (
            <ModelRow key={rowKey(row)} row={row} roomy={roomy} active={active === rowKey(row)} chosen={Boolean(row.current)}
              showProvider={searching || view === 'quick'} favorite={starred.has(rowKey(row))} shortcut={MODEL_PICK_HOTKEYS[numbered.indexOf(row)]?.label}
              onFavorite={() => onFavorite(row, !starred.has(rowKey(row)))} onSelect={() => pick(row)} />
          ))}
          {'more' in section && section.more && (
            <CommandItem value={`more:${section.more.harness}`} onSelect={() => show(section.more!.harness)}
              className={cn('gap-2.5 rounded-lg px-2.5 text-[12.5px] text-muted-foreground', roomy ? 'min-h-11 text-[14px]' : 'h-[30px] py-0')}>
              <span className="w-4 shrink-0" />{section.more.count} more in {providerName(section.more.harness)}<ChevronRight size={13} className="ml-auto" />
            </CommandItem>
          )}
        </CommandGroup>
      ))}
      {view === 'quick' && !searching && favorites.length === 0 && sections.length > 0 && (
        <p className={cn('flex items-center gap-2.5 px-2.5 pt-2 text-muted-foreground', roomy ? 'text-[13px]' : 'text-[12px]')}><Star size={roomy ? 17 : 15} className="shrink-0" aria-hidden />Star a model to keep it at the top.</p>
      )}
      {!wide && !searching && <PhoneActions {...props} />}
    </CommandList>
  );

  const searchBox = (
    <div className={cn('flex shrink-0 items-center border-b border-border', wide ? 'h-10' : 'min-h-12', '[&_[cmdk-input-wrapper]]:min-w-0 [&_[cmdk-input-wrapper]]:flex-1 [&_[cmdk-input-wrapper]]:border-b-0')}>
      <Field asChild purpose="embedded"><CommandInput value={search} onValueChange={setSearch} placeholder="Search models" aria-label="Search models" /></Field>
      {!wide && <CloseControl {...props} touch className="mr-1.5" />}
    </div>
  );

  const command = (header?: ReactNode, footer?: ReactNode) => (
    <Command label="Search models" value={active} onValueChange={setActive} loop className="h-auto min-h-0 min-w-0 flex-1 rounded-none bg-transparent">
      {searchBox}{header}{list}{footer}
    </Command>
  );

  if (!wide) {
    return (
      <div ref={root} data-model-picker className="flex min-h-0 max-h-[min(640px,calc(var(--radix-popover-content-available-height,100dvh)-0.5rem))] flex-1 flex-col">
        {/* The list stays mounted under the effort step, so Back finds it as you left it. */}
        <div hidden={effortOpen} className={cn('flex min-h-0 flex-1 flex-col', effortOpen && 'hidden')}>
          {command(
            <PhoneViews view={view} setView={show} providers={providers} dimmed={searching} />,
            <div className="shrink-0 border-t border-border p-1.5">
              {selection.efforts.length > 0 && (
                <MenuAction type="button" size="touch" onClick={() => { setEffortOpen(true); setToEffort(value => value + 1); }} className="flex w-full items-center gap-2">
                  <span>Effort</span>
                  <span className="ml-auto text-muted-foreground">{selection.efforts.find(option => option.id === selection.effort)?.label ?? 'Choose'}</span>
                  <ChevronRight size={15} className="shrink-0 text-muted-foreground/60" />
                </MenuAction>
              )}
              <SpeedControl speed={props.speed} label size="touch" />
            </div>,
          )}
        </div>
        {effortOpen && (
          <div data-effort-pane className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 items-center gap-0.5 border-b border-border p-1.5">
              <IconButton type="button" size="touch" label="Back to models" onClick={back}><ChevronLeft /></IconButton>
              <HarnessMark id={selection.harness} size={16} />
              <span className="min-w-0 flex-1 truncate pl-1.5 text-[15px] font-medium">{selection.label}</span>
              <CloseControl {...props} touch />
            </div>
            <Settings {...props} roomy />
          </div>
        )}
      </div>
    );
  }

  return (
    <div ref={root} data-model-picker onKeyDown={onKeyDown} className="flex h-[min(468px,calc(var(--radix-popover-content-available-height,100dvh)-1rem))] min-h-0 flex-col">
      <div className="flex min-h-0 flex-1">
        <div role="group" aria-label="Show" className="flex w-12 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-border py-1.5 [scrollbar-width:none]">
          <RailButton label="Favorites and recent" selected={view === 'quick' && !searching} onClick={() => show('quick')}><Star className={cn(view === 'quick' && 'fill-current')} /></RailButton>
          <RailButton label="All your models" selected={view === 'all' && !searching} onClick={() => show('all')}><span className="text-[12px]">All</span></RailButton>
          <span aria-hidden className="my-0.5 h-px w-6 shrink-0 bg-border" />
          {providers.map(id => <RailButton key={id} label={providerName(id)} selected={view === id && !searching} onClick={() => show(id)}><HarnessMark id={id} size={17} /></RailButton>)}
          {props.onAddProvider && <IconButton type="button" size="md" label="Add provider" tipSide="right" onClick={props.onAddProvider} className="mt-auto"><Plus /></IconButton>}
        </div>
        {command()}
        <div data-effort-pane className="flex w-[212px] shrink-0 flex-col border-l border-border">
          <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border pl-3 pr-1.5">
            <HarnessMark id={selection.harness} size={14} />
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{selection.label}</span>
            <CloseControl {...props} />
          </div>
          <Settings {...props} roomy={touch} onCancel={back} />
        </div>
      </div>
      <div className="flex h-11 shrink-0 items-center gap-1 border-t border-border px-1.5">
        <SpeedControl speed={props.speed} />
        <span className="flex-1" />
        {props.makeDefault && !newChat && <Tip label={props.makeDefault.hint}><Button type="button" variant="ghost" size="sm" onClick={props.makeDefault.onMake}>Make default</Button></Tip>}
        {props.onRefresh && <IconButton type="button" size="sm" label="Check for new models" onClick={props.onRefresh} disabled={props.refreshing}><RefreshCw className={cn(props.refreshing && 'animate-spin')} /></IconButton>}
        {props.onManage && <IconButton type="button" size="sm" label="Choose which models show" onClick={props.onManage}><Settings2 /></IconButton>}
      </div>
    </div>
  );
}

/**
 * Every way out keeps the pick, but a cross can read as cancel. Once something
 * changed, the same spot says Done. A pick that needs a new chat keeps the
 * cross, because leaving that one does cancel it.
 */
function CloseControl({ changed, newChat, onClose, touch, className }: Pick<ModelPickerProps, 'changed' | 'newChat' | 'onClose'> & { touch?: boolean; className?: string }) {
  if (changed && !newChat) return <Button type="button" size={touch ? 'touch' : 'sm'} onClick={onClose} className={cn('shrink-0', className)}>Done</Button>;
  return <IconButton type="button" size={touch ? 'touch' : 'sm'} label="Close" shortcut={touch ? undefined : 'Esc'} onClick={onClose} className={className}><X /></IconButton>;
}

function RailButton({ label, selected, onClick, children }: { label: string; selected: boolean; onClick: () => void; children: ReactNode }) {
  return <IconButton type="button" size="md" label={label} tipSide="right" aria-pressed={selected} onMouseDown={keepFocus} onClick={onClick}>{children}</IconButton>;
}

/** Marks only, so every provider fits without scrolling. The list's heading names the open one. */
function PhoneViews({ view, setView, providers, dimmed }: { view: PickerView; setView: (view: PickerView) => void; providers: readonly ProviderId[]; dimmed: boolean }) {
  const views: { id: PickerView; name: string; icon: ReactNode }[] = [
    { id: 'quick', name: 'Favorites', icon: <Star className={cn(view === 'quick' && 'fill-current')} /> },
    { id: 'all', name: 'All', icon: null },
    ...providers.map(id => ({ id, name: providerName(id), icon: <HarnessMark id={id} size={18} /> })),
  ];
  return (
    <div role="group" aria-label="Show" className={cn('flex shrink-0 gap-0.5 overflow-x-auto border-b border-border p-1.5 [scrollbar-width:none]', dimmed && 'hidden')}>
      {views.map(option => option.icon
        ? <IconButton key={option.id} type="button" size="touch" label={option.name} aria-pressed={view === option.id} onClick={() => setView(option.id)} className="shrink-0">{option.icon}</IconButton>
        : <Button key={option.id} type="button" variant="ghost" size="touch" aria-pressed={view === option.id} onClick={() => setView(option.id)} className="shrink-0">{option.name}</Button>)}
    </div>
  );
}

function PhoneActions({ onAddProvider, onRefresh, refreshing, onManage, makeDefault, selection }: ModelPickerProps) {
  const action = 'flex w-full items-center gap-2.5';
  return (
    <div className="pt-2">
      {makeDefault && <MenuAction type="button" size="touch" onClick={makeDefault.onMake} className={action}><Check size={16} />Make {selection.label} the default</MenuAction>}
      {onAddProvider && <MenuAction type="button" size="touch" onClick={onAddProvider} className={action}><Plus size={16} />Add provider</MenuAction>}
      {onRefresh && <MenuAction type="button" size="touch" onClick={onRefresh} disabled={refreshing} className={action}><RefreshCw size={16} className={cn(refreshing && 'animate-spin')} />Check for new models</MenuAction>}
      {onManage && <MenuAction type="button" size="touch" onClick={onManage} className={action}><Settings2 size={16} />Choose which models show</MenuAction>}
    </div>
  );
}

function SpeedControl({ speed, label, size }: { speed: ModelPickerProps['speed']; label?: boolean; size?: 'touch' }) {
  if (!speed || speed.options.length < 2) return null;
  const control = <SegmentedControl mode="choice" selection="pressed" ariaLabel="Speed" size={size} value={speed.value} onChange={speed.onChange}
    options={speed.options.map(option => ({ value: option.id, label: option.label, disabled: option.disabled, hint: option.disabled ? option.hint : undefined }))} />;
  return label ? <div className="flex min-h-12 items-center gap-3 px-3 text-[15px]"><span className="flex-1">Speed</span>{control}</div> : control;
}

/** Effort for the picked model, or what a new chat would start with. */
function Settings({ selection, onEffort, onClose, newChat, roomy, onCancel }: ModelPickerProps & { roomy?: boolean; onCancel?: () => void }) {
  return <>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
      {newChat && <p className={cn('px-2.5 pb-2 pt-1 text-muted-foreground', roomy ? 'text-[14px] leading-snug' : 'text-[12px] leading-snug')}>{newChat.reason}</p>}
      {selection.efforts.length > 0
        ? <EffortList options={selection.efforts} value={selection.effort} roomy={roomy} disabled={newChat?.pending}
            onChoose={effort => { onEffort(effort); if (!newChat) onClose(); }} />
        : <p className="px-2.5 py-2 text-[12px] text-muted-foreground">This model has no effort levels.</p>}
    </div>
    {newChat && (
      <div className="flex shrink-0 flex-col gap-1.5 border-t border-border p-2">
        <Button type="button" variant="primary" size={roomy ? 'touch' : 'md'} disabled={newChat.pending} onClick={newChat.onStart} className="w-full">
          {newChat.pending ? <Loader2 className="animate-spin" /> : <MessageSquarePlus />}Start new chat
        </Button>
        {onCancel && <Button type="button" variant="ghost" size={roomy ? 'touch' : 'md'} onClick={onCancel} className="w-full">Stay in this chat</Button>}
      </div>
    )}
  </>;
}

function EffortList({ options, value, onChoose, roomy, disabled }: {
  options: readonly EffortOption[]; value: EffortLevel | null; onChoose: (effort: EffortLevel) => void; roomy?: boolean; disabled?: boolean;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const focusable = options.find(option => option.id === value)?.id ?? options[0]?.id;
  const move = (event: KeyboardEvent) => {
    const items = [...(list.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'ArrowDown' ? (index + 1) % items.length : event.key === 'ArrowUp' ? (index - 1 + items.length) % items.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    items[next]?.focus();
  };
  return <>
    <div id={id} className={cn('px-2.5 pb-1 pt-1 text-muted-foreground', roomy ? 'text-[13px]' : 'text-[11px] font-medium')}>Effort</div>
    <div ref={list} role="menu" aria-labelledby={id} onKeyDown={move} className="flex flex-col gap-px">
      {options.map(option => {
        const row = (
          <MenuAction key={option.id} type="button" role="menuitemradio" aria-checked={option.id === value} disabled={disabled}
            size={roomy ? 'touch' : undefined} tabIndex={option.id === focusable ? 0 : -1}
            onClick={() => onChoose(option.id)} className="flex w-full items-center gap-2">
            <span className="min-w-0 flex-1 text-left">{option.label}{roomy && option.hint && <span className="block text-[12.5px] leading-snug text-muted-foreground">{option.hint}</span>}</span>
            {option.id === value && <Check size={14} className="shrink-0" aria-hidden />}
          </MenuAction>
        );
        return roomy || !option.hint ? row : <Tip key={option.id} label={option.hint} side="right">{row}</Tip>;
      })}
    </div>
  </>;
}

function ModelRow({ row, roomy, active, chosen, showProvider, favorite, shortcut, onFavorite, onSelect }: {
  row: PickerRow; roomy: boolean; active: boolean; chosen: boolean; showProvider: boolean; favorite: boolean; shortcut?: string;
  onFavorite: () => void; onSelect: () => void;
}) {
  const { harness, model } = row;
  const off = row.disabled || model.availability === 'unavailable';
  return (
    <CommandItem value={rowKey(row)} keywords={[model.label, providerName(harness), model.id]} onSelect={onSelect} disabled={off}
      aria-label={`${model.label}, ${providerName(harness)}${row.startsNewChat ? ', new chat' : ''}${chosen ? ', current' : ''}`}
      className={cn('group gap-2.5 rounded-lg py-0 pl-2.5 data-[selected=true]:bg-muted', roomy ? 'min-h-12 pr-0.5 text-[15px]' : 'h-[34px] pr-1.5 text-[13px]')}>
      <HarnessMark id={harness} size={roomy ? 17 : 15} />
      <span className="flex min-w-0 flex-1 items-baseline gap-2.5">
        <span className="min-w-0 truncate">{model.label}</span>
        {showProvider && <span className={cn('min-w-0 shrink-[4] truncate text-muted-foreground', roomy ? 'text-[13px]' : 'text-[12px]')}>{providerName(harness)}</span>}
        {row.isDefault && <span className="shrink-0 text-[11px] text-muted-foreground/80">Default</span>}
      </span>
      {off && <Tip label={model.availabilityReason}><span className="pointer-events-auto shrink-0 text-[11px] text-muted-foreground">Unavailable</span></Tip>}
      {chosen && <Check size={roomy ? 16 : 14} className="shrink-0" aria-hidden />}
      {row.startsNewChat && !off && <Tip label="Starts a new chat"><MessageSquarePlus size={14} className="shrink-0 text-muted-foreground/60" aria-hidden /></Tip>}
      <IconButton type="button" size={roomy ? 'touch' : 'xs'} label={favorite ? 'Remove from favorites' : 'Add to favorites'} reveal={!roomy && !favorite}
        tabIndex={active ? 0 : -1} onMouseDown={keepFocus} onClick={event => { event.stopPropagation(); onFavorite(); }}
        onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}>
        <Star className={cn(favorite && 'fill-amber-500 text-amber-500')} />
      </IconButton>
      {!roomy && <span className="flex w-7 shrink-0 justify-end">{shortcut && <Kbd>{shortcut}</Kbd>}</span>}
    </CommandItem>
  );
}

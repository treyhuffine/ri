'use client';

import { ChipButton } from '@/components/system/chip-button';
import { useEffect, useRef, useState } from 'react';
import { Gauge, Loader2 } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { HarnessMark } from '@/components/settings/harness-connection-ui';
import { UsageWarningsSetting } from '@/components/settings/usage-warnings-setting';
import { useHarnessRateLimits } from '@/hooks/use-harness-rate-limits';
import { useUserState } from '@/hooks/use-user-state';
import {
  ageLabel, byUrgency, enabledUsageWarnings, rateLimitRows, rateLimitStatus, rateLimitWarning,
  type RateLimitRow, type RateLimitTone,
} from '@/lib/harness/rate-limit-display';
import type { ProviderId } from '@/lib/harness/options';
import { cn } from '@/lib/utils';

// One control for account usage: inspect all windows, or see each provider's
// closest-to-full allowance past a threshold that's on. Badges keep the last
// report until a known reset or a newer report. The phone's top bar carries
// the same control as one ring shared by the plans past a threshold
// (UsageRings), one button wide.
export function RateLimitsPill({ variant = 'hud' }: { variant?: 'hud' | 'phone' }) {
  const phone = variant === 'phone';
  const [open, setOpen] = useState(false);
  const preference = useUserState();
  const thresholds = enabledUsageWarnings(preference.data);
  const { data, isPending, isError, updating } = useHarnessRateLimits(open || (preference.isSuccess && thresholds.length > 0));
  const harnesses = data?.harnesses;
  const [clock, tick] = useState(0);
  // A known reset clears its badge even between polls. Age alone never does.
  useEffect(() => {
    const now = Date.now();
    const next = harnesses?.flatMap((entry) => entry.buckets.map((bucket) => Date.parse(bucket.resetAt ?? '')))
      .filter((at) => Number.isFinite(at) && at > now);
    if (!next?.length) return;
    // Monthly resets can exceed the browser's maximum timeout delay.
    const timer = setTimeout(() => tick((value) => value + 1), Math.min(Math.min(...next) - now + 10, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [harnesses, clock]);

  const warnings = (harnesses ?? []).flatMap((entry) => {
    const row = rateLimitWarning(entry.buckets, thresholds);
    return row ? [{ ...entry, row }] : [];
  });
  // The phone orders its rings by urgency. The compact desktop gauge uses
  // the same first allowance's color when the percentages fold away.
  const urgent = [...warnings].sort((a, b) => byUrgency(a.row, b.row));
  const label = warnings.length
    ? `Usage. ${warnings.map(({ name, row }) => [name, row.label, row.percent === undefined ? undefined : usagePercentLabel(row.percent, true), rateLimitStatus(row), row.reset].filter(Boolean).join(', ')).join('. ')}`
    : 'Usage';

  const pinned = useRef(false);
  const pointerInside = useRef(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(false);
  const cancelHover = () => { clearTimeout(hoverTimer.current); };
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const enter = (event: React.PointerEvent) => {
    if (event.pointerType === 'touch') return;
    pointerInside.current = true;
    cancelHover();
    hoverTimer.current = setTimeout(() => setOpen(true), 150);
  };
  const leave = () => {
    pointerInside.current = false;
    cancelHover();
    hoverTimer.current = setTimeout(() => {
      if (!pinned.current && !pointerInside.current && !content.current?.contains(document.activeElement)) setOpen(false);
    }, 120);
  };

  return (
    <Popover open={open} onOpenChange={(next) => { pinned.current = false; setOpen(next); }}>
      <PopoverTrigger asChild>
        <ChipButton
          ref={trigger}
          type="button"
          aria-label={label}
          onPointerEnter={enter}
          onPointerLeave={leave}
          onClick={(event) => {
            // Hover previews. Click pins the same card, and a second click closes.
            event.preventDefault();
            cancelHover();
            pinned.current = !pinned.current;
            setOpen(pinned.current);
            if (pinned.current && event.detail === 0) {
              requestAnimationFrame(() => content.current?.querySelector<HTMLButtonElement>('button[aria-pressed]')?.focus());
            }
          }}
          variant="secondary"
          size={phone ? 'touch' : 'compact'}
          iconOnly={phone}
          className={cn('flex shrink-0 items-center gap-1.5', !phone && 'usage-hud-trigger')}
        >
          {phone ? (urgent.length ? <UsageRings warnings={urgent} /> : <Gauge size={16} aria-hidden="true" />) : <>
            <Gauge size={11} aria-hidden="true" className="usage-hud-gauge" style={urgent[0] ? { color: INK_TONE[urgent[0].row.tone] } : undefined} />
            {warnings.map(({ harness, row }) => (
              <span key={harness} aria-hidden="true" className="usage-hud-badge flex items-center gap-1">
                <HarnessMark id={harness} />
                {/* Inline: the button family sets its labels' color and size. */}
                <span className="font-mono leading-none tabular-nums" style={{ color: INK_TONE[row.tone] }}>
                  {row.percent === undefined ? '!' : usagePercentLabel(row.percent)}
                </span>
              </span>
            ))}
          </>}
        </ChipButton>
      </PopoverTrigger>
      <PopoverContent
        ref={content}
        align={phone ? 'end' : 'start'}
        sideOffset={6}
        aria-label="Subscription usage"
        onPointerEnter={enter}
        onPointerLeave={leave}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) leave(); }}
        onOpenAutoFocus={(event) => { if (!pinned.current) event.preventDefault(); }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (returnFocus.current) { returnFocus.current = false; trigger.current?.focus(); }
        }}
        onEscapeKeyDown={() => { cancelHover(); returnFocus.current = true; }}
        className="max-h-[var(--radix-popover-content-available-height)] w-72 max-w-[calc(100vw-16px)] overflow-y-auto"
      >
        <div className="flex items-center justify-between gap-2 pb-2">
          <p className="text-[10.5px] font-bold text-muted-foreground">Usage</p>
          {updating && (
            <span className="flex items-center gap-1 text-[10.5px] text-muted-foreground" role="status">
              <Loader2 size={10} className="animate-spin" /> Updating
            </span>
          )}
        </div>
        {isPending ? (
          <p className="text-xs text-muted-foreground">Loading</p>
        ) : isError && !data ? (
          <p className="text-xs text-muted-foreground">Usage is unavailable. We will try again shortly.</p>
        ) : !harnesses?.length ? (
          <p className="text-xs leading-normal text-muted-foreground">
            {updating ? 'Reading your plan limits.' : 'No plan limits to show. Sign in to Claude Code, Codex or Antigravity to see available limits.'}
          </p>
        ) : (
          <div className="space-y-3">
            {harnesses.map((entry) => {
              const rows = rateLimitRows(entry.buckets);
              const mixedAges = new Set(rows.map(row => row.observedAt)).size > 1;
              return (
              <section key={entry.harness} className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-medium"><HarnessMark id={entry.harness} />{entry.name}</span>
                  {!mixedAges && <span className="text-[10.5px] text-muted-foreground">{ageLabel(rows[0]?.observedAt ?? entry.observedAt)}</span>}
                </div>
                {rows.map((row) => <LimitRow key={row.key} row={row} showAge={mixedAges} />)}
              </section>
              );
            })}
          </div>
        )}
        <div className="mt-3 border-t border-border pt-3"><UsageWarningsSetting compact /></div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The phone's usage in the room of one button, however many plans there are.
 * Each plan past a threshold that's on takes an equal arc of the ring around
 * the button, filled to how much of it is used in the threshold's color, with
 * its icon just inside. Arcs run clockwise from the top, closest to running
 * out first. The card has the percentages. Below every threshold, the button
 * shows the gauge alone, as on a computer.
 */
function UsageRings({ warnings }: { warnings: Array<{ harness: ProviderId; row: RateLimitRow }> }) {
  const share = 100 / warnings.length;
  // Room between arcs, in the ring's length (100), and the icons smaller as
  // more share the middle, each centered this far out toward its own arc.
  const gap = warnings.length > 1 ? 5 : 0;
  const { icon, reach } = RING_ICONS[Math.min(warnings.length, 3) as 1 | 2 | 3];
  return (
    <span aria-hidden="true" className="relative flex shrink-0" style={RING_BOX}>
      {/* Drawn on the button's edge, in its shape: a circle, or a rounded square. */}
      <svg viewBox="0 0 40 40" className="absolute inset-0" style={{ width: '100%', height: '100%' }}>
        {warnings.map(({ harness, row }, i) => {
          const start = i * share + gap / 2;
          const length = share - gap;
          const used = row.blocked ? 100 : Math.min(row.percent ?? 0, 100);
          return (
            <g key={harness} data-usage-harness={harness}>
              <rect {...RING} style={RING_SHAPE} stroke="var(--line-2)" strokeDasharray={`${length} ${100 - length}`} strokeDashoffset={-start} />
              <rect
                {...RING}
                style={RING_SHAPE}
                data-usage-ring={Math.round(used)}
                stroke={INK_TONE[row.tone] ?? 'currentColor'} strokeLinecap="round"
                strokeDasharray={`${(length * used) / 100} 100`} strokeDashoffset={-start}
              />
            </g>
          );
        })}
      </svg>
      {warnings.map(({ harness }, i) => {
        const angle = ((i + 0.5) / warnings.length) * 2 * Math.PI;
        return (
          // The button family sizes every icon inside it, so the size goes through its variable.
          <span
            key={harness}
            data-usage-icon={harness}
            className="absolute flex -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${50 + reach * Math.sin(angle)}%`, top: `${50 - reach * Math.cos(angle)}%`, '--control-icon': `${icon}px` } as React.CSSProperties}
          >
            <HarnessMark id={harness} />
          </span>
        );
      })}
    </span>
  );
}
const RING = { x: 1.5, y: 1.5, width: 37, height: 37, rx: 18.5, fill: 'none', strokeWidth: 3, pathLength: 100 } as const;
// Icon size (px) and how far toward its arc (percent of the button) for one, two and three plans.
const RING_ICONS = { 1: { icon: 16, reach: 0 }, 2: { icon: 13, reach: 18 }, 3: { icon: 11, reach: 20 } };
const RING_BOX = { width: 'var(--control-size)', height: 'var(--control-size)' } as React.CSSProperties;
// Follows the controls' corners. Where the shape can't be read, a circle.
const RING_SHAPE = { rx: 'max(0px, calc(var(--control-radius) - 1.5px))' } as React.CSSProperties;

const BAR_TONE: Record<RateLimitTone, string> = {
  normal: 'bg-blue-500',
  warn: 'bg-amber-400',
  critical: 'bg-red-500',
};
/** The trigger's percentages, in theme colors that follow light and dark. */
const INK_TONE: Record<RateLimitTone, string | undefined> = {
  normal: undefined,
  warn: 'var(--warning-ink)',
  critical: 'var(--danger)',
};
const TEXT_TONE: Record<RateLimitTone, string> = {
  normal: '',
  warn: 'text-amber-600 dark:text-amber-400',
  critical: 'text-red-600 dark:text-red-400',
};

function usagePercentLabel(percent: number, spoken = false): string {
  if (percent > 0 && percent < 1) return spoken ? 'less than 1 percent' : '<1%';
  return `${Math.round(percent)}${spoken ? ' percent' : '%'}`;
}

function LimitRow({ row, showAge = false }: { row: RateLimitRow; showAge?: boolean }) {
  const { percent } = row;
  const status = rateLimitStatus(row);
  return (
    <div className="space-y-0.5" data-usage-window={row.key}>
      <div className="flex items-baseline gap-2 text-[11px]">
        <span className="min-w-0 flex-1 break-words">{row.label}</span>
        {percent !== undefined ? (
          <>
            {row.reset && <span className="shrink-0 text-muted-foreground">{row.reset}</span>}
            <span className={cn('w-9 shrink-0 text-right font-mono tabular-nums', TEXT_TONE[row.tone])}>{usagePercentLabel(percent)}</span>
          </>
        ) : (
          <span className={cn('shrink-0 text-muted-foreground', row.blocked && TEXT_TONE.critical)}>{[row.detail, row.reset].filter(Boolean).join(', ')}</span>
        )}
      </div>
      {percent !== undefined && (
        <>
          <div className="h-1 overflow-hidden rounded-full bg-muted">
            <div className={cn('h-full rounded-full', BAR_TONE[row.tone])} style={{ width: `${Math.min(percent, 100)}%` }} />
          </div>
          {status && <p className="text-[10px] text-muted-foreground">{status}</p>}
        </>
      )}
      {showAge && row.observedAt && <p className="text-[10px] text-muted-foreground">Reported {ageLabel(row.observedAt)}</p>}
    </div>
  );
}

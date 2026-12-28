'use client';

import { useId, useState, type RefObject } from 'react';
import { EyeOff, Layers3 } from 'lucide-react';
import { Button } from '@/components/system/button';
import { Field } from '@/components/system/field';
import { IconButton } from '@/components/system/icon-button';
import { InlineAction } from '@/components/system/inline-action';
import { NativeSelect } from '@/components/system/native-select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { StatusBadge } from '@/components/system/status-badge';
import { Tip } from '@/components/ui/tip';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { useViewportTier } from '@/hooks/use-viewport-tier';
import { hideDeadlineBadge, showDeadlineBadge } from '@/lib/client/deadline-badge-hide';
import { DURATION_UNITS, durationFromNow, parseTypedMoment, type DurationUnit } from '@/lib/date-input';
import { deadlineBadgeSummary, startOfNextDay, untilLabel, type DeadlineBadge, type DeadlineBadgeHide } from '@/lib/deck/deadline-badge';

/** Keep the number in layout as the eye appears so the target never moves.
 * The copy inside the picker has no interactive parent and stays a number. */
function DeadlineCount({ badge, preview = false }: { badge: DeadlineBadge; preview?: boolean }) {
  return (
    <StatusBadge
      data-slot="deadline-count"
      data-tone={badge.tone ?? undefined}
      aria-hidden
      appearance="solid"
      size="count"
      tone={badge.tone === 'late' ? 'danger' : 'warning'}
      className={preview ? 'absolute -right-1 -top-1' : 'relative'}
      // The button family resets the color and size of its spans.
      style={{ color: 'var(--pane)', fontSize: 10, lineHeight: '14px', fontWeight: 600, boxShadow: '0 0 0 2px var(--background)' }}
    >
      <span className="group-hover/count:invisible group-focus-visible/count:invisible">{badge.count}</span>
      {!preview && <EyeOff className="absolute invisible group-hover/count:visible group-focus-visible/count:visible" />}
    </StatusBadge>
  );
}

export function HideBadgeControl({ badge, hide, deckButton }: {
  badge: DeadlineBadge;
  hide: DeadlineBadgeHide | null;
  /** In the top bar, return focus here when hiding removes the trigger. */
  deckButton?: RefObject<HTMLButtonElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const phone = useViewportTier() === 'phone';
  const until = badge.hidden && hide ? new Date(hide.until) : null;
  const label = until ? untilLabel(until, new Date(), { short: true }) : 'Hide Deck badge';
  const target = phone ? 'the Deck tab' : 'Deck in the top bar';
  const summary = deckButton ? deadlineBadgeSummary(badge) : '';
  const onDone = () => {
    setOpen(false);
    deckButton?.current?.focus({ preventScroll: true });
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {deckButton ? (
          <IconButton
            type="button"
            size="xs"
            label={`Hide Deck badge, ${summary}`}
            tooltip={`Hide Deck badge\n${summary}`}
            tipAlign="end"
            // Use the gap after the toolbar for the outer edge of the hit area.
            className="group/count relative -top-2 -mr-2 min-w-max"
          >
            <DeadlineCount badge={badge} />
          </IconButton>
        ) : (
          <Tip label={until ? 'Change the time or show the Deck badge now' : `Hide the number on ${target}. Your tasks stay visible.`}>
            <Button
              type="button"
              size="xs"
              aria-label={until ? `${label}. The Deck badge is hidden. Change or show it` : undefined}
            >
              {until ? <EyeOff /> : <Layers3 />}
              {label}
            </Button>
          </Tip>
        )}
      </PopoverTrigger>
      <PopoverContent
        padding="md"
        align="end"
        // Leave the whole top bar visible below the raised badge.
        sideOffset={deckButton ? 20 : 4}
        collisionPadding={8}
        className="w-[19rem] max-w-[calc(100vw-1rem)]"
        aria-label="Deck badge"
      >
        <HideBadgePanel badge={badge} until={until} phone={phone} onDone={onDone} />
      </PopoverContent>
    </Popover>
  );
}

function HideBadgePanel({ badge, until, phone, onDone }: {
  badge: DeadlineBadge;
  until: Date | null;
  phone: boolean;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState(until ? '' : '2');
  const [unit, setUnit] = useState<DurationUnit>('hours');
  const [typeTime, setTypeTime] = useState(false);
  const [text, setText] = useState('');
  const feedbackId = useId();
  const presetSize = phone ? 'md' : 'sm';
  useMinuteTick();
  const now = new Date();
  const customEnd = (from: Date) => {
    if (typeTime) return parseTypedMoment(text, from);
    const value = Number(amount);
    return Number.isInteger(value) ? durationFromNow(value, unit, from) : null;
  };
  const preview = customEnd(now);
  const empty = typeTime ? !text.trim() : !amount;
  const error = preview || empty ? null : typeTime ? 'Enter a future time' : 'Enter a valid whole number above zero';

  const hideUntil = (end: Date | null) => {
    if (!end) return;
    hideDeadlineBadge(end, badge.counted.map((task) => task.id));
    onDone();
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="relative flex h-7 w-9 shrink-0 items-center rounded-lg bg-muted">
          {until ? <EyeOff size={14} className="mx-auto" /> : <><Layers3 size={14} className="ml-1.5" /><DeadlineCount badge={badge} preview /></>}
        </span>
        <div className="flex-1">
          <p className="text-[13px] font-medium">{until ? 'Deck badge hidden' : 'Hide Deck badge'}</p>
          <p className="text-xs text-balance text-muted-foreground">
            {until ? untilLabel(until, now) : phone ? 'On the Deck tab' : 'On the Deck button in the top bar'}
          </p>
        </div>
        {until && (
          <Button type="button" size={presetSize} onClick={() => { showDeadlineBadge(); onDone(); }}>
            Show now
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" size={presetSize} className="flex-1" onClick={() => hideUntil(durationFromNow(30, 'minutes'))}>30 min</Button>
        <Button type="button" size={presetSize} className="flex-1" onClick={() => hideUntil(durationFromNow(1, 'hours'))}>1 hour</Button>
        <Button type="button" size={presetSize} className="flex-1" onClick={() => hideUntil(startOfNextDay())}>Until tomorrow</Button>
      </div>
      <form
        className="flex flex-col gap-1.5 border-t border-border pt-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          // Start the duration when confirmed, even if the picker has been open a while.
          hideUntil(customEnd(new Date()));
        }}
      >
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium">{typeTime ? 'Hide until' : until ? 'New duration' : 'Custom duration'}</span>
          <InlineAction type="button" appearance="link" onClick={() => setTypeTime(!typeTime)}>
            {typeTime ? 'Use a duration' : 'Type a time'}
          </InlineAction>
        </div>
        <div className="flex items-center gap-1.5">
          {typeTime ? (
            <Field
              autoFocus
              aria-label="Hide until"
              autoComplete="off"
              placeholder="3pm or tomorrow at 9am"
              value={text}
              invalid={!!error}
              aria-describedby={feedbackId}
              onChange={(event) => setText(event.target.value)}
            />
          ) : (
            <>
              <Field
                type="number"
                aria-label="Duration"
                min={1}
                step={1}
                inputMode="numeric"
                value={amount}
                invalid={!!error}
                aria-describedby={feedbackId}
                onFocus={(event) => event.target.select()}
                onChange={(event) => setAmount(event.target.value)}
                className="flex-1"
              />
              <NativeSelect
                aria-label="Duration unit"
                value={unit}
                onChange={(event) => setUnit(event.target.value as DurationUnit)}
                className="w-28 shrink-0"
              >
                {DURATION_UNITS.map((name) => (
                  <option key={name} value={name}>{Number(amount) === 1 ? name.slice(0, -1) : name}</option>
                ))}
              </NativeSelect>
            </>
          )}
          <Button type="submit" variant="primary" size={phone ? 'touch' : 'md'} disabled={!preview}>{until ? 'Set' : 'Hide'}</Button>
        </div>
        <p id={feedbackId} aria-live="polite" className={error ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
          {preview ? untilLabel(preview, now) : error}
        </p>
      </form>
      <p className="text-xs text-muted-foreground">
        Only the number on this device is hidden. It returns sooner if another task comes due.
      </p>
    </div>
  );
}

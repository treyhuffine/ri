'use client';

import { MetaItem } from '@/components/system/meta';
import { InlineAction } from '@/components/system/inline-action';
import { StatusBadge } from '@/components/system/status-badge';
import { IconButton } from '@/components/system/icon-button';
import { TeamLabel } from '@/components/spaces/team-label';
import { TaskDatePicker } from '@/components/tasks/task-date-field';
import { useId, useState } from 'react';
import { CalendarClock, Ban, ChevronDown, ChevronRight, Loader2, ListTree, Timer } from 'lucide-react';
import { useUpdateDeadlineTask } from '@/hooks/use-tasks';
import { useDeadlineBadge } from '@/hooks/use-deadline-badge';
import { useDashboard } from '@/contexts/dashboard-context';
import { isSnoozedPastToday } from '@/lib/deck/deadline-badge';
import { formatLocalDate } from '@/lib/dates';
import { cn } from '@/lib/utils';
import type { DeadlineTask } from '@/db/types';
import { ChoiceRow } from '@/components/system/choice-row';
import { HideBadgeControl } from './deadline-badge-picker';
import { documentsView } from '@/lib/client/active-view';
import { opensInWindow } from '@/lib/client/open-window';

/**
 * Deadline band — the always-on trust floor above the deck.
 *
 * Renders every REAL hard deadline that is overdue or due soon, fetched
 * deterministically from `/api/tasks/deadlines` (no model call). It survives a
 * failed/absent Deck generation, an offline model, and a fresh day with no new
 * deck, so a genuine deadline is always findable on the normal attention
 * surface. Every overdue and due-today row is shown, with upcoming deadlines
 * collapsed until opened. The AI is still free to sequence and triage below.
 * Self-hides when there is nothing with a real deadline.
 *
 * It's also where the deadlines are handled (docs/deck-layout.md, "Deadlines
 * badge"): each row's date moves the deadline, its timer snoozes the task,
 * and the heading hides the Deck badge on this device for a while. A
 * snoozed task stays listed, last and dimmed, saying when it comes back.
 */

export function DeadlineBand() {
  const { badge, deadlines, hide } = useDeadlineBadge();
  const { openTask } = useDashboard();
  const [upcomingExpanded, setUpcomingExpanded] = useState(false);
  const upcomingId = useId();

  // Nothing to show (and nothing loading on first paint): render nothing.
  if (!deadlines || deadlines.length === 0) return null;

  // Already sorted earliest-deadline-first by the query, so overdue precedes
  // due-today precedes due-soon. Snoozed ones follow the rest.
  const urgent = [...badge.counted, ...badge.snoozed];
  const upcoming = deadlines.filter((d) => d.daysUntil > 0);
  const { overdue: overdueCount, dueToday: todayCount } = badge;

  return (
    <section className="@container px-4 pt-3">
      <div className="mb-1.5 flex items-center gap-1.5 px-1 @min-[23rem]:gap-2">
        {/* Let the totals move below the heading together when the font or counts run wide. */}
        <div data-slot="deadline-head" className="flex min-w-0 flex-wrap items-center gap-x-1.5 @min-[23rem]:gap-x-2">
          <CalendarClock size={12} className="hidden shrink-0 text-amber-600 @min-[23rem]:block dark:text-amber-500" />
          <h3 className="shrink-0 text-[10px] font-bold text-amber-600 dark:text-amber-500">
            Deadlines
          </h3>
          <span className="min-w-0 text-[10px] text-muted-foreground">
            {overdueCount > 0 && (
              <span className="font-semibold text-red-600 dark:text-red-400">{overdueCount} late</span>
            )}
            {overdueCount > 0 && todayCount > 0 && ' · '}
            {todayCount > 0 && `${todayCount} today`}
            {badge.counted.length === 0 && (urgent.length ? `${urgent.length} snoozed` : `${upcoming.length} upcoming`)}
          </span>
        </div>
        <div className="h-px min-w-0 flex-1 bg-border" />
        {badge.counted.length > 0 && <HideBadgeControl badge={badge} hide={hide} />}
      </div>

      {urgent.length > 0 && (
        <ul className="space-y-1">
          {urgent.map((d) => (
            <DeadlineRow key={d.id} d={d} onOpen={openTask} />
          ))}
        </ul>
      )}
      {upcoming.length > 0 && (
        <div className="mt-1">
          <InlineAction
            purpose="caption"
            aria-expanded={upcomingExpanded}
            aria-controls={upcomingId}
            onClick={() => setUpcomingExpanded((expanded) => !expanded)}
            className="flex w-full items-center gap-1 text-left"
          >
            <ChevronRight size={12} aria-hidden className={upcomingExpanded ? 'rotate-90' : undefined} />
            Upcoming ({upcoming.length})
          </InlineAction>
          <ul id={upcomingId} hidden={!upcomingExpanded} className="mt-1 space-y-1">
            {upcoming.map((d) => (
              <DeadlineRow key={d.id} d={d} onOpen={openTask} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ─── Row ──────────────────────────────────────────────────────────

/** Late, today or soon: the one fact the row's color says. */
function deadlineUrgency(d: DeadlineTask): 'late' | 'today' | 'soon' {
  return d.overdue ? 'late' : d.dueToday ? 'today' : 'soon';
}

/**
 * One deadline. The whole row opens the task. Its date moves the deadline,
 * and the timer (on hover, or always on touch) snoozes the task.
 */
function DeadlineRow({ d, onOpen }: { d: DeadlineTask; onOpen: (id: string) => void }) {
  const update = useUpdateDeadlineTask();
  const snoozed = isSnoozedPastToday(d);
  const snoozedUntil = snoozed ? formatLocalDate(d.resurfaceAfter, { weekday: 'short', month: 'short', day: 'numeric' }) : null;
  return (
    <ChoiceRow asChild surface="plain" density="compact">
    <li data-snoozed={snoozed || undefined} className="group relative flex items-center gap-2">
      <div className={cn('min-w-0 flex-1', snoozed && 'opacity-60')}>
        {/* Stretched over the row, so a click anywhere but the date or the
            timer opens the task. */}
        <InlineAction
          {...opensInWindow(documentsView({ type: 'task', id: d.id }))}
          onClick={() => onOpen(d.id)}
          className="block w-full text-left before:absolute before:inset-0 before:content-['']"
        >
          <span className="block truncate text-[13.5px] font-medium text-foreground">
            {d.title || 'Untitled'}
          </span>
        </InlineAction>
        <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
          <TaskDatePicker label="Deadline" value={d.hardDeadline} onChange={(date) => void update(d, { hardDeadline: date })}>
            <InlineAction
              appearance="control"
              aria-label={`Deadline ${formatLocalDate(d.hardDeadline) ?? d.hardDeadline}. Move it`}
              className="relative z-10 -mx-1.5 -my-1"
            >
              <DeadlinePill d={d} />
              <ChevronDown size={10} aria-hidden className="-ml-1 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" />
            </InlineAction>
          </TaskDatePicker>
          <TeamLabel teamId={d.sourceTeamId} sourceArea={d.sourceArea} />
          {d.blocked && (
            <StatusBadge tone={"error"} className="inline-flex items-center gap-0.5">
              <Ban size={9} /> Blocked
            </StatusBadge>
          )}
          {d.status === 'in_progress' && (
            <StatusBadge tone={"status-progress"} className="inline-flex items-center gap-0.5">
              <Loader2 size={9} /> In progress
            </StatusBadge>
          )}
          {d.parentId && (
            <span className="inline-flex items-center gap-0.5 text-[9px] text-muted-foreground">
              <ListTree size={9} /> subtask
            </span>
          )}
          {snoozedUntil && (
            <MetaItem className="inline-flex items-center gap-1">
              <Timer size={10} aria-hidden /> Snoozed until {snoozedUntil}
            </MetaItem>
          )}
        </span>
      </div>
      <TaskDatePicker label="Snooze until" align="end" value={d.resurfaceAfter} onChange={(date) => void update(d, { resurfaceAfter: date })}>
        <IconButton
          type="button"
          label={snoozed ? `Snoozed until ${snoozedUntil}. Change it` : 'Snooze'}
          tooltip={snoozed ? undefined : 'Snooze: off your deck and the badge until a day you pick'}
          variant="ghost"
          size="sm"
          reveal={!snoozed}
          className="relative z-10 shrink-0"
        >
          <Timer />
        </IconButton>
      </TaskDatePicker>
    </li>
    </ChoiceRow>
  );
}

/** The honest late/today/soon pill. Shows relative distance plus the calendar
 * date so "late" always reads as late, never as a neutral date. */
function DeadlinePill({ d }: { d: DeadlineTask }) {
  const date = formatLocalDate(d.hardDeadline) ?? d.hardDeadline;
  let label: string;
  if (d.overdue) {
    const n = Math.abs(d.daysUntil);
    label = `${n} day${n === 1 ? '' : 's'} late`;
  } else if (d.dueToday) {
    label = 'Due today';
  } else {
    label = d.daysUntil === 1 ? 'Due tomorrow' : `Due in ${d.daysUntil} days`;
  }
  return (
    <MetaItem kind="deadline" urgency={deadlineUrgency(d)} className="inline-flex items-center gap-1">
      {label}
      <span>· {date}</span>
    </MetaItem>
  );
}

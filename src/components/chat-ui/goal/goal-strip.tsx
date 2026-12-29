'use client';
/**
 * The chat's goal, on top of the message box (docs/goals.md): what the agent
 * is working toward, how that stands, and Pause, Resume, Edit and Clear. The
 * home keeps the goal, so the strip only shows it and asks for changes.
 */
import { useState } from 'react';
import { Pause, Pencil, Play, Target, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/system/icon-button';
import { Sheet, SheetContent, SheetTitle } from '@/components/system/sheet';
import { Tip } from '@/components/ui/tip';
import { StatusShelfPill, type StatusPillTone } from '@/components/chat-ui/mobile-status-shelf';
import { usePaused } from '@/components/chat-ui/queue/message-queue-strip';
import { queuedMessagePreview } from '@/components/chat-ui/queue/queue-preview';
import { withReferenceNames } from '@/lib/entity-refs/reference-names';
import { whenSentence } from '@/components/chat-ui/queue/send-later-time';
import { useNow } from '@/hooks/use-now';
import { useTouchFirst } from '@/hooks/use-touch-first';
import { formatSpanSeconds } from '@/lib/executions/duration';
import { blockedGoalLine, goalActive, goalActiveMs, type ChatGoal } from '@/lib/goals/goal';

export interface GoalStanding {
  /** The phone pill's words. */
  short: string;
  /** What the strip says under the goal. */
  line: string;
  tone: StatusPillTone;
  /** The button that goes with it. */
  action: 'pause' | 'resume' | null;
}

/** "12m", "1h 4m", or null in the first minute. Whole minutes, so the strip stays still. */
function minutes(ms: number): string | null {
  return formatSpanSeconds(Math.floor(ms / 60_000) * 60);
}

/** How the goal stands, in words. */
export function goalStanding(goal: ChatGoal, { working, now, resumesAt = null }: {
  /** The chat is working now. */
  working: boolean;
  now: number;
  /** When Ri continues the chat after a usage limit, if it does. */
  resumesAt?: string | null;
}): GoalStanding {
  const span = minutes(goalActiveMs(goal, now));
  const why = goal.reason ? ` ${goal.reason}` : '';
  if (goal.status === 'met') return { short: 'Goal met', line: `Met${span ? ` in ${span}` : ''}.${why}`, tone: 'success', action: null };
  if (goal.status === 'paused') return { short: 'Goal paused', line: `Paused${span ? ` after ${span}` : ''}.`, tone: 'neutral', action: 'resume' };
  // Codex says a limit stopped the goal. On Claude Code it's still on, with nobody working.
  if (resumesAt && (goal.status === 'active' ? !working : goal.blockedReason === 'usage_limit')) {
    return { short: 'Goal waiting', line: `Waiting for the usage limit. It goes on ${whenSentence(resumesAt, new Date(now))}.`, tone: 'neutral', action: 'resume' };
  }
  if (goal.status === 'blocked') {
    return { short: 'Goal stopped', line: `${blockedGoalLine(goal)}.${why}`, tone: 'warning', action: 'resume' };
  }
  if (!working) return { short: 'Goal stopped', line: 'The agent stopped before it was met.', tone: 'warning', action: 'resume' };
  // What the last check found missing says more than the time alone.
  return { short: span ? `Goal · ${span}` : 'Goal', line: `Working${span ? ` for ${span}` : ''}.${goal.reason ? ` Not met yet: ${goal.reason}` : ''}`, tone: 'working', action: 'pause' };
}

export function GoalStrip({ goal, working, resumesAt, busy = false, onPause, onResume, onEdit, onClear, presentation = 'strip' }: {
  goal: ChatGoal | null | undefined;
  working: boolean;
  resumesAt?: string | null;
  /** A change is on its way to the home. */
  busy?: boolean;
  /** Absent where the chat can't be stopped from here. */
  onPause?: () => void;
  onResume: () => void;
  onEdit: () => void;
  onClear: () => void;
  /** A phone gets a pill that opens the goal in a bottom sheet. */
  presentation?: 'strip' | 'pill';
}) {
  // Two turns toward a goal leave the chat quiet for a moment between them.
  const quiet = usePaused(working);
  const now = useNow(goalActive(goal) && working);
  const touch = useTouchFirst();
  const [sheetOpen, setSheetOpen] = useState(false);
  if (!goal || goal.status === 'cleared') return null;
  const text = goal.typed ?? goal.objective;
  const preview = queuedMessagePreview(text) || 'Goal';
  const { short, line, tone, action } = goalStanding(goal, { working: !quiet, now, resumesAt });
  const met = goal.status === 'met';
  const act = (run: () => void) => () => { setSheetOpen(false); run(); };

  const main = action === 'pause' && onPause ? { label: 'Pause', icon: Pause, run: onPause }
    : action === 'resume' ? { label: 'Resume', icon: Play, run: onResume }
    : null;

  if (presentation === 'pill') {
    return (
      <>
        <StatusShelfPill tone={tone} onClick={() => setSheetOpen(true)} aria-haspopup="dialog" aria-expanded={sheetOpen}>
          <Target size={12} aria-hidden />
          <span>{short}</span>
        </StatusShelfPill>
        <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
          <SheetContent side="bottom" showCloseButton={false} padding="md" className="max-h-[82dvh] flex flex-col gap-3">
            <div aria-hidden className="mx-auto h-1 w-9 flex-shrink-0 rounded-full bg-muted-foreground/30" />
            <div>
              <SheetTitle>Goal</SheetTitle>
              <p className="text-[12px] text-muted-foreground">{line}</p>
            </div>
            <p className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words text-[14px] text-foreground">{withReferenceNames(text)}</p>
            <div className="flex flex-shrink-0 items-center gap-2">
              {main && <Button type="button" size="touch" variant="secondary" disabled={busy} onClick={act(main.run)}><main.icon className="size-3.5" />{main.label}</Button>}
              {!met && <Button type="button" size="touch" variant="ghost" disabled={busy} onClick={act(onEdit)}><Pencil className="size-3.5" />Edit</Button>}
              <Button type="button" size="touch" variant="ghost" disabled={busy} onClick={act(onClear)}><X className="size-3.5" />{met ? 'Dismiss' : 'Clear'}</Button>
            </div>
          </SheetContent>
        </Sheet>
      </>
    );
  }

  const size = touch ? 'touch' : 'xs';
  return (
    <div className="mx-auto max-w-3xl px-5" data-goal-strip>
      <section aria-label="Goal" className="ri-message-queue @container/goal mx-3">
        <div className="ri-message-queue-row" data-busy={busy || undefined}>
          <Target aria-hidden className="size-3.5 shrink-0 text-(--t3)" />
          <span className="flex min-w-0 flex-1 flex-col">
            <Tip label={preview} onlyWhenTextHidden><span className="min-w-0 truncate text-foreground">{preview}</span></Tip>
            <Tip label={line} onlyWhenTextHidden><span role="status" className="min-w-0 truncate text-[11px] text-(--t3)">{line}</span></Tip>
          </span>
          <span className="flex shrink-0 items-center gap-0.5">
            {main && (
              <Button type="button" variant="ghost" size={size} disabled={busy} onClick={main.run} aria-label={`${main.label} the goal`} className="gap-1">
                <main.icon className="size-3" />
                <span className="hidden @md/goal:inline">{main.label}</span>
              </Button>
            )}
            {!met && (
              <IconButton type="button" size={size} label="Edit goal" tooltip="Edit in the message box" disabled={busy} onClick={onEdit}>
                <Pencil className="size-3" />
              </IconButton>
            )}
            <IconButton type="button" size={size} label={met ? 'Dismiss goal' : 'Clear goal'} tooltip={met ? 'Dismiss' : 'Clear the goal. The agent finishes its current step'} disabled={busy} onClick={onClear}>
              <X className="size-3" />
            </IconButton>
          </span>
        </div>
      </section>
    </div>
  );
}

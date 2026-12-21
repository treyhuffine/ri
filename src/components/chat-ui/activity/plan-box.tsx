'use client';

import { Bot, Check, ChevronDown, ChevronRight, Circle, CircleDot, CircleSlash, Terminal, type LucideIcon } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { InlineAction } from '@/components/system/inline-action';
import type { BackgroundTask } from '@/hooks/use-background-tasks';
import { usePendingInput, useRuntimeStatus } from '@/hooks/use-execution';
import { useLiveBackgroundTasks } from '@/hooks/use-live-background-tasks';
import { useMobileKeyboardOpen } from '@/hooks/use-mobile-keyboard';
import { usePlan } from '@/hooks/use-plan';
import { planProgress, type PlanStep } from '@/lib/executions/plan';
import { cn } from '@/lib/utils';

import { BackgroundTasksSheet, elapsedSince, StopButton, taskName, useNow } from './background-tasks-sheet';
import { planBoxModel } from './plan-box-model';

/** Pinned below the scrolling conversation. Only the checklist folds away.
 * Live work keeps its own controls, even when the agent has no plan. */
export function PlanBox({ sessionId, isRunning, className }: { sessionId: string; isRunning: boolean; className?: string }) {
  const plan = usePlan(sessionId);
  const work = useLiveBackgroundTasks(sessionId);
  const { data: runtime } = useRuntimeStatus(sessionId);
  const { data: pending } = usePendingInput(sessionId);
  const keyboardOpen = useMobileKeyboardOpen();
  const [open, setOpen] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(null);
  const hasTasks = work.subagents.length > 0 || work.commands.length > 0;
  const now = useNow(hasTasks);

  const model = planBoxModel({
    plan,
    subagents: work.subagents,
    commands: work.commands,
    isRunning: runtime?.running ?? isRunning,
    needsYou: runtime?.needsYou === true,
    pendingInput: (pending?.length ?? 0) > 0,
  });

  const show = (id: string) => {
    setTaskId(id);
    setOpen(true);
  };

  return (
    <>
      {model && (
        <div className={cn('min-h-0 flex flex-col', className, keyboardOpen && 'hidden')}>
          <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-col px-3 pb-1.5 sm:px-5 sm:pb-2">
            <section data-slot="plan-box" aria-label="Work in this chat" className="@container flex min-h-0 max-h-[min(32dvh,19rem)] flex-col border-t border-border px-0.5 pt-px text-(--t2)">
              {model.steps.length > 0 && <Progress steps={model.steps} hidden={keyboardOpen} />}
              {hasTasks && (
                <div className={cn('overflow-y-auto overscroll-contain py-1.5', model.steps.length > 0 && 'max-h-[14dvh] shrink-0')}>
                  {model.subagents.length > 0 && (
                    <section aria-label="Subagents">
                      {model.subagents.map((task) => <TaskRow key={task.taskId} icon={Bot} task={task} now={now} onOpen={show} />)}
                    </section>
                  )}
                  {model.commands.length > 0 && (
                    <section aria-label="Background commands">
                      {model.commands.map((task) => (
                        <TaskRow key={task.taskId} icon={Terminal} task={task} now={now} onOpen={show}>
                          <StopButton sessionId={sessionId} taskId={task.taskId} providerType={task.providerType} quiet />
                        </TaskRow>
                      ))}
                    </section>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
      <BackgroundTasksSheet
        open={open}
        onOpenChange={setOpen}
        sessionId={sessionId}
        events={work.events}
        tasks={work.tasks}
        taskId={taskId}
        onTaskChange={setTaskId}
      />
    </>
  );
}

function Progress({ steps, hidden }: { steps: PlanStep[]; hidden: boolean }) {
  const [expanded, setExpanded] = useState(true);
  const current = steps.find(step => step.status === 'in_progress');
  const Arrow = expanded ? ChevronDown : ChevronRight;
  const list = useRef<HTMLOListElement>(null);

  // Keep a late step visible in a long list without scrolling the conversation.
  useLayoutEffect(() => {
    if (hidden) return;
    const el = list.current;
    const row = el?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!el || !row) return;
    const top = row.offsetTop;
    if (top < el.scrollTop || top + row.offsetHeight > el.scrollTop + el.clientHeight) {
      el.scrollTop = top - (el.clientHeight - row.offsetHeight) / 2;
    }
  }, [current?.id, expanded, hidden]);

  return (
    <section aria-label="Progress" className="flex min-h-0 flex-col text-xs">
      <InlineAction type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}
        className="flex min-h-8! w-full shrink-0 items-center gap-2! text-left pointer-coarse:min-h-10!">
        <Arrow aria-hidden className="size-3.5 shrink-0 text-(--t3)" />
        <span className="font-[550]">Progress</span>
        <span className="whitespace-nowrap tabular-nums text-(--t3)">{planProgress(steps)}</span>
        {!expanded && current && (
          <span className="hidden min-w-0 items-center gap-1.5 pl-2 @md:flex">
            <CircleDot aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{current.title}</span>
          </span>
        )}
      </InlineAction>
      {expanded && (
        <ol ref={list} className="relative flex flex-col gap-1 overflow-y-auto overscroll-contain pb-1.5 pl-5 text-[12.5px] leading-[19px] pointer-coarse:gap-1.5 pointer-coarse:text-[13px]">
          {steps.map(step => <StepRow key={step.id} step={step} />)}
        </ol>
      )}
    </section>
  );
}

const STATUS_WORDS: Record<PlanStep['status'], string> = {
  pending: 'To do',
  in_progress: 'Current step',
  completed: 'Done',
  cancelled: 'Dropped',
};

function StepRow({ step }: { step: PlanStep }) {
  const current = step.status === 'in_progress';
  return (
    <li aria-current={current ? 'step' : undefined} className={cn('flex shrink-0 items-start gap-[9px]', current ? 'font-medium text-foreground' : 'text-(--t3)')}>
      <span aria-hidden className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center">
        {step.status === 'completed' ? <Check className="size-3.5" strokeWidth={1.8} />
          : current ? <CircleDot className="size-3.5" />
            : step.status === 'cancelled' ? <CircleSlash className="size-3" />
              : <Circle className="size-[11px] opacity-70" strokeWidth={1.8} />}
      </span>
      <span className={cn('wrap-anywhere', step.status === 'cancelled' && 'line-through')}>
        <span className="sr-only">{STATUS_WORDS[step.status]}: </span>
        {step.title}
      </span>
    </li>
  );
}

function TaskRow({ icon: Icon, task, now, onOpen, children }: {
  icon: LucideIcon;
  task: BackgroundTask;
  now: number;
  onOpen: (taskId: string) => void;
  children?: ReactNode;
}) {
  const elapsed = elapsedSince(task.startedAt, now);
  return (
    <div className="flex min-w-0 items-center gap-3 text-[12.5px]">
      <InlineAction type="button" onClick={() => onOpen(task.taskId)} className="flex min-h-7! min-w-0 items-center gap-2! text-left pointer-coarse:min-h-10!">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{taskName(task)}</span>
        {/* When the row runs out of room, what it's doing now gives way before its name. */}
        {task.activity && <span className="hidden min-w-0 shrink-[4] truncate text-(--t3) @md:block">{task.activity}</span>}
        {elapsed && <span className="shrink-0 tabular-nums text-(--t3)">{elapsed}</span>}
        <ChevronRight aria-hidden className="size-3.5 shrink-0" />
      </InlineAction>
      {children}
    </div>
  );
}

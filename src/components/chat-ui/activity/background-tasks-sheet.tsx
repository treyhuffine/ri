'use client';
import { MenuAction } from '@/components/system/menu-action';

import { Button } from '@/components/system/button';
import type { ChatEventDTO } from '@/lib/api/dto/chat-event';
import { formatElapsed, formatSpanSeconds } from '@/lib/executions/duration';
import { cn } from '@/lib/utils';
import {
	Bot,
	Boxes,
	CheckCircle2,
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	CircleSlash,
	Loader2,
	Square,
	Terminal,
	XCircle,
} from 'lucide-react';
import { useState } from 'react';

import {
	Sheet,
	SheetContent,
	SheetHeader,
	SheetTitle,
} from '@/components/system/sheet';
import {
	deriveTaskDetail,
	type BackgroundTask,
	type BackgroundTaskStatus,
} from '@/hooks/use-background-tasks';
import { useSession, useStopBackgroundTask } from '@/hooks/use-execution';
import { useHarnesses } from '@/hooks/use-harnesses';
import { useNow } from '@/hooks/use-now';
import { harnessDefinition } from '@/lib/harness/registry';
import { Tip } from '@/components/ui/tip';
import { isSubagentTaskType } from '@/lib/executor/background-task-event';
import { backgroundTaskOutcomePresentation, finishedSummary } from './background-task-presentation';
import { SubagentTranscript } from './subagent-transcript';

/**
 * The chat's background work, beside the chat rather than over it: no scrim,
 * no focus trap, and clicks in the chat leave it open, so the conversation
 * stays readable while a subagent's steps stream in. Opens on one task
 * (`taskId`) from the plan box, or on the list: Running with elapsed time and
 * Stop (agentex `stopTask`), Finished folded with its failures, and each
 * task's detail, a subagent's own steps included.
 */
export function BackgroundTasksSheet({
  open,
  onOpenChange,
  sessionId,
  events,
  tasks,
  taskId,
  onTaskChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  sessionId: string;
  events: ChatEventDTO[];
  tasks: BackgroundTask[];
  /** The task shown, or null for the list. */
  taskId: string | null;
  onTaskChange: (taskId: string | null) => void;
}) {
  const running = tasks.filter((t) => t.isActive);
  const done = tasks.filter((t) => !t.isActive);
  const finished = finishedSummary(done);
  const [showDone, setShowDone] = useState(false);
  const selected = tasks.find((t) => t.taskId === taskId) ?? null;
  // Running rows count up while the list is open.
  const now = useNow(open && running.length > 0);

  return (
    <Sheet
      modal={false}
      open={open}
      onOpenChange={(o) => {
        if (!o) setShowDone(false);
        onOpenChange(o);
      }}
    >
      <SheetContent
        side="right"
        overlay={false}
        className="w-full gap-0 sm:max-w-md"
        onInteractOutside={(e) => e.preventDefault()}
      >
        {selected ? (
          <TaskDetail
            sessionId={sessionId}
            events={events}
            task={selected}
            onBack={() => onTaskChange(null)}
          />
        ) : (
          <>
            <SheetHeader divider>
              <SheetTitle>Background tasks</SheetTitle>
            </SheetHeader>
            <div className="flex-1 space-y-4 overflow-y-auto p-3">
              {running.length > 0 && (
                <section>
                  <h3 className="mb-1 px-2 text-[11px] text-muted-foreground">
                    Running <span className="tabular-nums">{running.length}</span>
                  </h3>
                  <ul className="space-y-1">
                    {running.map((t) => (
                      <TaskListRow
                        key={t.taskId}
                        sessionId={sessionId}
                        task={t}
                        now={now}
                        onSelect={() => onTaskChange(t.taskId)}
                      />
                    ))}
                  </ul>
                </section>
              )}
              {done.length > 0 && (
                <section>
                  <MenuAction
                    type="button"
                    aria-expanded={showDone}
                    onClick={() => setShowDone((v) => !v)}
                    muted
                    density="compact"
                    className="flex w-full items-center gap-1"
                  >
                    {showDone ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                    Finished <span className="tabular-nums">{finished.count}</span>
                    {finished.failed > 0 && (
                      <span className="text-red-600 dark:text-red-500">· {finished.failed} failed</span>
                    )}
                  </MenuAction>
                  {showDone && (
                    <ul className="mt-1 space-y-1">
                      {done.map((t) => (
                        <TaskListRow
                          key={t.taskId}
                          sessionId={sessionId}
                          task={t}
                          now={now}
                          onSelect={() => onTaskChange(t.taskId)}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** Claude's shape: what it is, how long it has run (or ran), Stop while it runs. */
function TaskListRow({
  sessionId,
  task,
  now,
  onSelect,
}: {
  sessionId: string;
  task: BackgroundTask;
  now: number;
  onSelect: () => void;
}) {
  const outcome = task.isActive ? null : backgroundTaskOutcomePresentation(task.status);
  const time = task.isActive ? elapsedSince(task.startedAt, now) : ranFor(task);
  return (
    <li className="rounded-md bg-muted/40">
      <div className="flex items-center gap-1.5 pr-2 text-xs">
        <MenuAction
          type="button"
          onClick={onSelect}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <TaskTypeIcon
            taskType={task.taskType}
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className={cn('min-w-0 flex-1 truncate', task.isActive ? 'text-foreground/90' : 'text-foreground/75')}>
            {taskName(task)}
          </span>
          {outcome && outcome.tone !== 'success' && outcome.tone !== 'neutral' && (
            <span className={cn('shrink-0 text-[10.5px]', outcome.tone === 'failure' ? 'text-red-600 dark:text-red-500' : 'text-muted-foreground')}>
              {outcome.label}
            </span>
          )}
          {time && <span className="shrink-0 tabular-nums text-[10.5px] text-muted-foreground">{time}</span>}
          <ChevronRight className="size-3 shrink-0 text-muted-foreground/40" />
        </MenuAction>
        {task.isActive && (
          <StopButton
            sessionId={sessionId}
            taskId={task.taskId}
            providerType={task.providerType}
          />
        )}
      </div>
    </li>
  );
}

function TaskDetail({
  sessionId,
  events,
  task,
  onBack,
}: {
  sessionId: string;
  events: ChatEventDTO[];
  task: BackgroundTask;
  onBack: () => void;
}) {
  const detail = deriveTaskDetail(events, task);
  const subagent = isSubagentTaskType(task.taskType);
  return (
    <>
      <SheetHeader divider className="gap-2">
        <Button
          type="button"
          onClick={onBack}
          variant="ghost"
          size="xs"
          className="flex items-center gap-1 self-start"
        >
          <ChevronLeft className="size-3.5" /> All tasks
        </Button>
        <SheetTitle className="flex items-center gap-2">
          <TaskTypeIcon taskType={task.taskType} className="size-4 text-muted-foreground" />
          <span className="truncate">{taskName(task)}</span>
        </SheetTitle>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">{metaLine(task)}</span>
          <div className="flex items-center gap-2">
            <StatusBadge status={task.status} active={task.isActive} />
            {task.isActive && (
              <StopButton
                sessionId={sessionId}
                taskId={task.taskId}
                providerType={task.providerType}
              />
            )}
          </div>
        </div>
      </SheetHeader>

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {subagent && task.summary && (
          <Section label="Report">
            <p className="whitespace-pre-wrap break-words text-[11px] text-foreground/90">
              {task.summary}
            </p>
          </Section>
        )}

        {subagent && task.toolUseId && (
          <SubagentSteps events={events} sessionId={sessionId} callId={task.toolUseId} />
        )}

        {detail.command && (
          <Section label={subagent ? 'Prompt' : 'Command'}>
            <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-2 font-mono text-[11px] text-foreground/90">
              {detail.command}
            </pre>
          </Section>
        )}

        {!subagent && task.summary && (
          <Section label="Summary">
            <p className="whitespace-pre-wrap break-words text-[11px] text-foreground/90">
              {task.summary}
            </p>
          </Section>
        )}

        {!subagent && <Section label="Output">
          {detail.output ? (
            <pre
              className={cn(
                'max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-2 font-mono text-[11px]',
                detail.outputIsError ? 'text-red-600 dark:text-red-500' : 'text-foreground/90',
              )}
            >
              {detail.output}
            </pre>
          ) : task.isActive ? (
            <p className="text-[11px] italic text-muted-foreground/70">
              Still running. Captured output appears when it finishes. Live stdout isn’t streamed
              here yet.
            </p>
          ) : (
            <p className="text-[11px] italic text-muted-foreground/70">No output captured.</p>
          )}
        </Section>}

        {!subagent && <Section label="Updates">
          <ol className="space-y-1.5">
            {detail.updates.map((u, i) => (
              <li key={i} className="flex items-start gap-2 text-[11px]">
                <span className="shrink-0 font-mono text-muted-foreground/60">{clock(u.at)}</span>
                <span className="text-foreground/80">
                  {u.phase}
                  {u.status ? ` · ${u.status}` : ''}
                  {u.description && u.phase !== 'started' ? ` · ${u.description}` : ''}
                </span>
              </li>
            ))}
          </ol>
        </Section>}
      </div>
    </>
  );
}

export function StopButton({
  sessionId,
  taskId,
  providerType,
  quiet = false,
}: {
  sessionId: string;
  taskId: string;
  providerType?: string;
  /** A calm control beside other work (the plan box), not the red one in the task list. */
  quiet?: boolean;
}) {
  const stop = useStopBackgroundTask(sessionId);
  const { data: session } = useSession(sessionId);
  const harnesses = useHarnesses();
  const providerId = session?.harness ?? null;
  const canStop = providerId
    ? harnesses.data?.harnesses.find((entry) => entry.id === providerId)?.runtime.capabilities.stopTask.supported
      ?? harnessDefinition(providerId).maximumCapabilities.stopTask
    : false;
  const couldntStop = !stop.isPending && stop.data?.stopped === false;
  if (!canStop || providerType === 'codex') return null;
  return (
    <Tip label={couldntStop ? 'Could not stop (already ended or unsupported)' : undefined}>
      <Button
        type="button"
        disabled={stop.isPending}
        onClick={(e) => {
          e.stopPropagation();
          stop.mutate(taskId);
        }}
        variant={quiet ? 'secondary' : 'ghost'}
        size="xs"
        tone={couldntStop || quiet ? "neutral" : "danger"}
      >
        {stop.isPending ? (
          <Loader2 className="size-2.5 animate-spin" />
        ) : (
          <Square className="size-2.5 fill-current" />
        )}
        {couldntStop ? 'ended' : 'Stop'}
      </Button>
    </Tip>
  );
}

/** A subagent's own steps, under its detail. */
function SubagentSteps({ events, sessionId, callId }: { events: ChatEventDTO[]; sessionId: string; callId: string }) {
  const hasSteps = events.some((e) => e.externalParentToolCallId === callId);
  if (!hasSteps) return null;
  return (
    <Section label="Steps">
      <div className="text-[11px]">
        <SubagentTranscript events={events} sessionId={sessionId} callId={callId} />
      </div>
    </Section>
  );
}

export function taskName(task: BackgroundTask): string {
  return task.description ?? (isSubagentTaskType(task.taskType) ? 'Subagent' : 'Background task');
}

/** How long a running task has run, counting each second. */
export function elapsedSince(startedAt: string | undefined, now: number): string | null {
  if (!startedAt) return null;
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return null;
  return formatElapsed((now - started) / 1000);
}

/** How long a finished task ran: what the harness reported, else its first to last event. */
function ranFor(task: BackgroundTask): string | null {
  if (typeof task.durationMs === 'number') return formatDuration(task.durationMs);
  if (!task.startedAt) return null;
  const ms = Date.parse(task.updatedAt) - Date.parse(task.startedAt);
  return Number.isFinite(ms) && ms >= 0 ? formatDuration(ms) : null;
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[10px] font-medium text-muted-foreground/70">
        {label}
      </div>
      {children}
    </div>
  );
}

function StatusBadge({ status, active }: { status: BackgroundTaskStatus; active: boolean }) {
  if (active) {
    return (
      <span className="flex shrink-0 items-center gap-1 text-[10px] text-amber-600 dark:text-amber-500">
        <Loader2 className="size-3 animate-spin" />
        {status === 'pending' ? 'queued' : status === 'paused' ? 'paused' : 'running'}
      </span>
    );
  }
  const map = {
    completed: { Icon: CheckCircle2, cls: 'text-emerald-600 dark:text-emerald-500', label: 'done' },
    failed: { Icon: XCircle, cls: 'text-red-600 dark:text-red-500', label: 'failed' },
    killed: { Icon: CircleSlash, cls: 'text-muted-foreground', label: 'killed' },
    stopped: { Icon: CircleSlash, cls: 'text-muted-foreground', label: 'stopped' },
  } as const;
  const e = map[status as keyof typeof map] ?? map.completed;
  return (
    <span className={cn('flex shrink-0 items-center gap-1 text-[10px]', e.cls)}>
      <e.Icon className="size-3" />
      {e.label}
    </span>
  );
}

export function TaskTypeIcon({ taskType, className }: { taskType?: string; className?: string }) {
  if (taskType === 'local_bash' || taskType === 'process') {
    return <Terminal className={className} />;
  }
  if (isSubagentTaskType(taskType)) {
    return <Bot className={className} />;
  }
  return <Boxes className={className} />;
}

function metaLine(t: BackgroundTask): string {
  const parts: string[] = [];
  if (t.taskType === 'local_bash' || t.taskType === 'process') parts.push('process');
  else if (t.taskType) parts.push(t.taskType.replace(/_/g, ' '));
  if (typeof t.totalTokens === 'number') parts.push(`${formatTokens(t.totalTokens)} tok`);
  if (typeof t.durationMs === 'number') parts.push(formatDuration(t.durationMs));
  return parts.join(' · ');
}

function clock(iso: string): string {
  const t = iso.split('T')[1] ?? '';
  return t.slice(0, 8) || iso;
}

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatDuration(ms: number): string {
  return formatSpanSeconds(ms / 1000) ?? '0s';
}

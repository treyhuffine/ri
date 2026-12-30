import { useLifecycleGuard } from '@/components/tasks/lifecycle-guard';
import type { DeadlineTask, TaskFilter, TaskRecord } from '@/db/types';
import { bodyConflict } from '@/lib/api/body-conflict';
import { apiErrorCode, apiErrorDetails, apiErrorText } from '@/lib/api/client';
import type { TaskListDTO } from '@/lib/api/dto/entity-list';
import { tasksApi } from '@/lib/api/tasks';
import { documentSaves } from '@/lib/client/document-saves';
import { nextOccurrenceNote } from '@/lib/tasks/recurrence';
import { entityKeys } from '@/lib/query/entity-keys';
import {
	optimisticPatch,
	optimisticRemove,
	optimisticTransition,
	rollbackOptimistic,
	settleEntity,
	type OptimisticSnapshot,
} from '@/lib/query/optimistic-entity';
import { applyDeadlinePatch, type DeadlinePatch } from '@/lib/deck/deadline-badge';
import { targetState, type TransitionCommand } from '@/lib/tasks/lifecycle';
import { PRIORITY_RANK_FILTER, placeAtRank } from '@/lib/tasks/priority-rank';
import { trpc, trpcClient } from '@/lib/trpc/client';
import type { RouterInputs } from '@/lib/trpc/router';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { toast } from 'sonner';

/** A stable idempotency key per user action (safe re-fire on lost response). */
function newIdempotencyKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** `refetchInterval` keeps a surface someone watches (the board) current with
 * changes made elsewhere, like an agent moving a task mid-turn. */
export function useTasks(filter?: TaskFilter, opts: { refetchInterval?: number } = {}) {
  return useQuery({
    ...trpc.tasks.list.queryOptions(filter),
    refetchInterval: opts.refetchInterval,
  });
}

export function useTask(id: string | null) {
  return useQuery({
    ...trpc.tasks.get.queryOptions({ id: id ?? '' }),
    enabled: !!id,
  });
}

/**
 * Attention badges (Blocked / Stalled / Review / Working) for a set of tasks.
 * Meant for Current Work and visible In-progress rows. Polls lightly so a live
 * agent's state (new output to review, a stall) surfaces without a reload.
 */
/** Task counts by canonical status (for lane count badges), optionally scoped
 * to an area. Kept fresh as tasks move between lanes. */
export function useTaskCounts(areaId?: string | null, source?: string | null, assigneeMemberId?: string | null) {
  return useQuery({
    ...trpc.tasks.counts.queryOptions({ areaId: areaId ?? null, ...(source ? { source } : {}), ...(assigneeMemberId ? { assigneeMemberId } : {}) }),
    staleTime: 5_000,
  });
}

export function useTaskAttention(ids: string[]) {
  const sortedIds = [...new Set(ids)].sort();
  return useQuery({
    ...trpc.tasks.attention.queryOptions({ ids: sortedIds }),
    // Large boards keep all badges. The server bounds each read to 200 IDs,
    // and the imperative helper splits larger sets without changing this key.
    queryFn: () => tasksApi.attention(sortedIds),
    enabled: ids.length > 0,
    refetchInterval: 20_000,
    staleTime: 10_000,
  });
}

/**
 * Real hard deadlines — overdue plus everything due within `withinDays` days
 * (default 7). Computed deterministically server-side with no model call, so
 * this is the trust floor that stays findable even when Deck generation is
 * unavailable. Polls lightly so a task that crosses into "due" surfaces without
 * a reload.
 */
export function useDeadlines(withinDays?: number, opts: { enabled?: boolean } = {}) {
  return useQuery({
    ...trpc.tasks.deadlines.queryOptions({ withinDays }),
    enabled: opts.enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

/** The task is in front of the person now. Reading it again later, or in a tab behind, isn't a view. */
export function useTaskViewed(id: string | null, showing: boolean) {
  useEffect(() => {
    if (id && showing) trpcClient.tasks.viewed.mutate({ id }).catch(() => { /* Only an ordering of Recents. */ });
  }, [id, showing]);
}

export function useCreateTask() {
  const qc = useQueryClient();
  return useMutation(trpc.tasks.create.mutationOptions({
    meta: { carriesInput: true },
    // Creates stay non-optimistic for the list (which filtered lists a new row
    // belongs to is decided server-side), but we seed the detail cache so
    // opening the freshly-created item is instant.
    onSuccess: (record) => qc.setQueryData(entityKeys.tasks.detail(record.id), record),
    onSettled: () => settleEntity(qc, 'tasks'),
  }));
}

export function useUpdateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: trpc.tasks.update.mutationKey(),
    meta: { carriesInput: true },
    mutationFn: ({ id, expectedSourceMemberId, expectedBodyRevision, ...input }: RouterInputs['tasks']['update']['patch'] & { id: string; expectedSourceMemberId?: string; expectedBodyRevision?: number }) =>
      tasksApi.update(id, input, { expectedSourceMemberId, expectedBodyRevision }),
    onMutate: async ({ id, expectedSourceMemberId: _author, expectedBodyRevision: _revision, ...input }) => ({
      snapshot: await optimisticPatch(qc, 'tasks', id, input),
    }),
    onError: (err, _vars, ctx) => {
      rollbackOptimistic(qc, ctx?.snapshot);
      // Another window saved first. The save merges with it and goes again (live-bodies.ts).
      if (bodyConflict(err)) return;
      toast.error('Could not save changes', { id: 'save-changes-failed' });
    },
    onSettled: (_record, _err, { id }) => settleEntity(qc, 'tasks', id),
  });
}

/**
 * Move a task's deadline or snooze it from the deadlines list. That list is
 * its own query (`tasks.deadlines`), outside the entity caches the update
 * patches, so it moves here at once. The update's settle refetches it, which
 * also undoes this if the write fails.
 */
export function useUpdateDeadlineTask() {
  const qc = useQueryClient();
  const update = useUpdateTask();
  return async (task: Pick<DeadlineTask, 'id'>, patch: DeadlinePatch) => {
    const deadlines = { queryKey: trpc.tasks.deadlines.pathKey() };
    await qc.cancelQueries(deadlines);
    qc.setQueriesData<DeadlineTask[]>(deadlines, (rows) => rows && applyDeadlinePatch(rows, task.id, patch));
    update.mutate({ id: task.id, ...patch });
  };
}

export function useDeleteTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: trpc.tasks.delete.mutationKey(),
    mutationFn: async (id: string) => {
      await documentSaves.flush(`tasks:${id}`);
      return tasksApi.delete(id);
    },
    onMutate: async (id) => ({ snapshot: await optimisticRemove(qc, 'tasks', id) }),
    onError: (_err, _id, ctx) => {
      rollbackOptimistic(qc, ctx?.snapshot);
      toast.error('Could not delete task');
    },
    onSettled: () => settleEntity(qc, 'tasks'),
  });
}

export function useCompleteTask() {
  const qc = useQueryClient();
  const guard = useLifecycleGuard();
  return useMutation({
    mutationKey: trpc.tasks.complete.mutationKey(),
    mutationFn: ({ id, note }: { id: string; note?: string }) => {
      // Pass the revision the client last saw so two rapid completes (e.g. a
      // recurring Todo->Todo double-click) can't both apply — the second sees a
      // stale count and conflicts instead of recording a duplicate occurrence.
      const cached = findCachedTask(qc, id) as { statusChangedCount?: number } | undefined;
      return tasksApi.complete(id, {
        note,
        idempotencyKey: newIdempotencyKey(),
        expectedStatusChangedCount: cached?.statusChangedCount,
      });
    },
    onMutate: async ({ id }) => {
      // Recurring tasks are NOT "done" on completion — the server records the
      // occurrence, advances recurrence, and returns the task to Todo, none of
      // which we can predict client-side. Skip the optimistic flip and let
      // settle reconcile (null snapshot = nothing to roll back). Non-recurring
      // tasks flip to Done and leave their current lane immediately.
      const cached = findCachedTask(qc, id);
      if (cached?.recurrence) return { snapshot: undefined };
      return {
        snapshot: await optimisticTransition(qc, id, 'done', { completedAt: new Date().toISOString() }),
      };
    },
    // A repeating task stays in Todo, so without a word the click would look
    // like it did nothing. Say when it comes back.
    onSuccess: (result) => {
      if (!result.recurring || !result.nextRecurrenceAt) return;
      toast.success(`Done. ${nextOccurrenceNote(result.nextRecurrenceAt)}`);
    },
    onError: (err, vars, ctx) => {
      rollbackOptimistic(qc, ctx?.snapshot);
      // Open children and/or a running workstream need confirmation. Hand off to
      // the guard's resolve loop, which composes both confirmations and re-issues
      // with all acknowledgements — a dead-end toast otherwise.
      const code = apiErrorCode(err);
      const details = apiErrorDetails<{ requiresChoice?: boolean; requiresChildAck?: boolean }>(err);
      if ((code === 'active_execution' && details?.requiresChoice) || (code === 'conflict' && details?.requiresChildAck)) {
        void guard.resolve({ taskId: vars.id, command: 'complete' });
        return;
      }
      toast.error(apiErrorText(err));
    },
    onSettled: () => settleEntity(qc, 'tasks'),
  });
}

/**
 * Apply a semantic lifecycle transition (Start, Move to Todo/Consider, Return,
 * Reopen, Archive, Restore). Optimistically moves the row out of the lane it
 * left; settle places it in the destination lane. A stale-revision or
 * precondition failure rolls back and surfaces the server's actionable message.
 */
export function useTransitionTask() {
  const qc = useQueryClient();
  const guard = useLifecycleGuard();
  return useMutation({
    mutationKey: trpc.tasks.transition.mutationKey(),
    mutationFn: ({ id, command, expectedStatusChangedCount }: { id: string; command: TransitionCommand; expectedStatusChangedCount?: number }) =>
      tasksApi.transition(id, command, { idempotencyKey: newIdempotencyKey(), expectedStatusChangedCount }),
    onMutate: async ({ id, command }) => {
      const to = targetState(command);
      const extra = command === 'reopen' ? { completedAt: null } : {};
      return { snapshot: await optimisticTransition(qc, id, to, extra) };
    },
    onError: (err, vars, ctx) => {
      rollbackOptimistic(qc, ctx?.snapshot);
      // Archiving / returning over a running workstream or open children needs
      // confirmation — hand off to the composing resolve loop. (Move to Consider
      // is a hard reject, so it falls through to a toast.)
      const code = apiErrorCode(err);
      const details = apiErrorDetails<{ requiresChoice?: boolean; requiresChildAck?: boolean }>(err);
      const guardable = vars.command === 'archive' || vars.command === 'return_to_todo';
      if (guardable && ((code === 'active_execution' && details?.requiresChoice) || (code === 'conflict' && details?.requiresChildAck))) {
        void guard.resolve({ taskId: vars.id, command: vars.command as 'archive' | 'return_to_todo' });
        return;
      }
      toast.error(apiErrorText(err));
    },
    onSettled: () => settleEntity(qc, 'tasks'),
  });
}

/**
 * Put a task at a numbered spot in the Priority Order, 1 being the top. The
 * priority list moves at once, placed by the same rule the server applies
 * (`placeAtRank`), then settles against the server's order.
 */
export function useRankTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: trpc.tasks.rank.mutationKey(),
    mutationFn: ({ id, rank }: { id: string; rank: number }) => tasksApi.rank(id, rank),
    onMutate: async ({ id, rank }) => {
      const key = entityKeys.tasks.list(PRIORITY_RANK_FILTER);
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<TaskListDTO[]>(key);
      const placement = previous ? placeAtRank(previous, id, rank) : null;
      if (placement) qc.setQueryData(key, placement.list);
      const snapshot: OptimisticSnapshot = [[key, previous]];
      return { snapshot };
    },
    onError: (_err, _vars, ctx) => {
      rollbackOptimistic(qc, ctx?.snapshot);
      toast.error('Could not change the rank');
    },
    onSettled: () => settleEntity(qc, 'tasks'),
  });
}

function findCachedTask(qc: QueryClient, id: string): TaskRecord | TaskListDTO | undefined {
  const single = qc.getQueryData<TaskRecord>(entityKeys.tasks.detail(id));
  if (single) return single;
  for (const [, data] of qc.getQueriesData<TaskListDTO[]>(trpc.tasks.list.pathFilter())) {
    if (Array.isArray(data)) {
      const hit = data.find((task) => task?.id === id);
      if (hit) return hit;
    }
  }
  return undefined;
}
